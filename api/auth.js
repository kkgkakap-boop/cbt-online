import { createClient } from '@supabase/supabase-js';
import bcrypt from 'bcryptjs';
import { signToken } from './_authHelper.js';

const supabaseUrl = process.env.SUPABASE_URL;
const supabaseKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
const supabase = supabaseUrl && supabaseKey ? createClient(supabaseUrl, supabaseKey) : null;

const loginAttempts = new Map();
const MAX_ATTEMPTS = 15;
const WINDOW_MS = 10 * 60 * 1000;

function checkRateLimit(ip) {
  const now = Date.now();
  const entry = loginAttempts.get(ip);
  if (!entry || now > entry.resetAt) {
    loginAttempts.set(ip, { count: 1, resetAt: now + WINDOW_MS });
    return true;
  }
  if (entry.count >= MAX_ATTEMPTS) return false;
  entry.count += 1;
  return true;
}

async function verifyAndUpgradePassword(rawPass, storedPass, tableName, idColumn, idValue) {
  if (!storedPass) return false;
  const cleanStored = String(storedPass).trim();
  const isBcrypt = /^\$2[aby]\$\d{2}\$/.test(cleanStored);

  if (isBcrypt) {
    return bcrypt.compare(rawPass, cleanStored);
  }

  // Jika di database diisi teks polos (misal 'admin123'), cocokkan lalu hash otomatis
  if (rawPass === cleanStored && supabase) {
    const newHash = await bcrypt.hash(rawPass, 10);
    await supabase.from(tableName).update({ password: newHash }).eq(idColumn, idValue);
    return true;
  }

  return false;
}

export default async function handler(req, res) {
  const method = (req.method || '').toUpperCase();

  if (method === 'OPTIONS') {
    return res.status(204).end();
  }

  if (method !== 'POST') {
    return res.status(405).json({ status: 'ERROR', data: `Method not allowed (${method || 'UNKNOWN'})` });
  }

  if (!supabase) {
    return res.status(200).json({
      status: 'ERROR',
      data: 'Konfigurasi SUPABASE_URL atau SUPABASE_SERVICE_ROLE_KEY di Vercel belum lengkap.'
    });
  }

  const ip = (req.headers['x-forwarded-for'] || req.socket?.remoteAddress || 'unknown').toString().split(',')[0].trim();
  if (!checkRateLimit(ip)) {
    return res.status(429).json({ status: 'ERROR', data: 'Terlalu banyak percobaan login. Coba lagi beberapa menit.' });
  }

  try {
    const body = typeof req.body === 'string' ? JSON.parse(req.body || '{}') : (req.body || {});
    const { action, username, password } = body;
    const cleanUser = (username || '').toString().trim();
    const rawPass = (password || '').toString();

    if (!cleanUser || !rawPass) {
      return res.status(200).json({ status: 'ERROR', data: 'Username dan password wajib diisi.' });
    }

    if (action === 'login_siswa') {
      const { data: siswa, error } = await supabase
        .from('siswa')
        .select('*')
        .eq('username', cleanUser)
        .maybeSingle();

      if (error) {
        return res.status(200).json({ status: 'ERROR', data: `Gagal membaca data siswa: ${error.message}` });
      }
      if (!siswa) {
        return res.status(200).json({ status: 'ERROR', data: 'Username atau Password Salah!' });
      }

      const storedSiswaPass = siswa.password ?? siswa.password_hash ?? siswa.pass ?? '';
      const validPass = await verifyAndUpgradePassword(rawPass, storedSiswaPass, 'siswa', 'student_id', siswa.student_id);
      if (!validPass) {
        return res.status(200).json({ status: 'ERROR', data: 'Username atau Password Salah!' });
      }

      const staleCutoff = new Date(Date.now() - 15 * 60 * 1000).toISOString();
      await supabase
        .from('active_sessions')
        .update({ status: 'EXPIRED_PING' })
        .eq('student_id', siswa.student_id)
        .eq('status', 'ON_PROGRESS')
        .lt('last_ping', staleCutoff);

      const { data: activeSess } = await supabase
        .from('active_sessions')
        .select('session_token')
        .eq('student_id', siswa.student_id)
        .eq('status', 'ON_PROGRESS')
        .limit(1);

      if (activeSess && activeSess.length > 0) {
        return res.status(200).json({
          status: 'ERROR',
          data: 'Akun masih memiliki sesi ujian aktif. Hubungi operator sekolah untuk reset sesi.'
        });
      }

      const studentPayload = {
        typ: 'student',
        studentId: siswa.student_id,
        nama: siswa.nama,
        kelas: siswa.kelas,
        sekolah: siswa.sekolah,
        gelombang: siswa.gelombang || '1',
        sesi: siswa.sesi || '1'
      };
      const authToken = signToken(studentPayload);

      return res.status(200).json({
        status: 'SUCCESS',
        authToken,
        data: {
          studentId: siswa.student_id,
          nama: siswa.nama,
          kelas: siswa.kelas,
          sekolah: siswa.sekolah,
          gelombang: siswa.gelombang || '1',
          sesi: siswa.sesi || '1'
        }
      });
    }

    if (action === 'login_admin') {
      const { data: admin, error } = await supabase
        .from('admin_users')
        .select('*')
        .eq('username', cleanUser)
        .maybeSingle();

      if (error) {
        return res.status(200).json({ status: 'ERROR', data: `Gagal membaca tabel admin_users: ${error.message}` });
      }
      if (!admin) {
        return res.status(200).json({ status: 'ERROR', data: 'Username atau Password Admin Salah!' });
      }

      const storedAdminPass = admin.password ?? admin.password_hash ?? admin.pass ?? '';
      const adminIdCol = admin.id !== undefined ? 'id' : 'username';
      const adminIdVal = admin.id !== undefined ? admin.id : admin.username;

      const validPass = await verifyAndUpgradePassword(rawPass, storedAdminPass, 'admin_users', adminIdCol, adminIdVal);
      if (!validPass) {
        return res.status(200).json({ status: 'ERROR', data: 'Username atau Password Admin Salah!' });
      }

      const normRole = String(admin.role || 'SEKOLAH').trim().toUpperCase();
      const isPusat = normRole === 'PUSAT';
      const permissions = {
        canUploadSoal: isPusat ? true : Boolean(admin.can_upload_soal),
        canManageSiswa: isPusat ? true : Boolean(admin.can_manage_siswa),
        canResetSiswa: isPusat ? true : Boolean(admin.can_reset_siswa),
        canExportNilai: isPusat ? true : Boolean(admin.can_export_nilai)
      };

      const adminPayload = {
        typ: 'admin',
        adminId: admin.id ?? admin.username,
        username: admin.username,
        namaAdmin: admin.nama_admin || admin.nama || admin.username,
        role: isPusat ? 'PUSAT' : 'SEKOLAH',
        sekolah: admin.sekolah || null,
        permissions
      };
      const authToken = signToken(adminPayload);

      return res.status(200).json({
        status: 'SUCCESS',
        authToken,
        data: {
          username: admin.username,
          namaAdmin: adminPayload.namaAdmin,
          role: adminPayload.role,
          sekolah: adminPayload.sekolah,
          permissions
        }
      });
    }

    return res.status(400).json({ status: 'ERROR', data: 'Aksi tidak dikenal.' });
  } catch (err) {
    console.error('Auth error:', err);
    return res.status(500).json({ status: 'ERROR', data: `Server Error: ${err?.message || 'Unknown error'}` });
  }
}
