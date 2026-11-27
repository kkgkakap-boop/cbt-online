import { createClient } from '@supabase/supabase-js';
import bcrypt from 'bcryptjs';
import { signToken } from './_authHelper.js';

const supabase = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY);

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

export default async function handler(req, res) {
  if (req.method !== 'POST') {
    return res.status(405).json({ status: 'ERROR', data: 'Method not allowed' });
  }

  const ip = (req.headers['x-forwarded-for'] || req.socket?.remoteAddress || 'unknown').toString().split(',')[0].trim();
  if (!checkRateLimit(ip)) {
    return res.status(429).json({ status: 'ERROR', data: 'Terlalu banyak percobaan login. Coba lagi beberapa menit.' });
  }

  try {
    const { action, username, password } = req.body || {};
    const cleanUser = (username || '').toString().trim();
    const rawPass = (password || '').toString();

    if (!cleanUser || !rawPass) {
      return res.status(200).json({ status: 'ERROR', data: 'Username dan password wajib diisi.' });
    }

    if (action === 'login_siswa') {
      const { data: siswa, error } = await supabase
        .from('siswa')
        .select('student_id, nama, kelas, sekolah, gelombang, sesi, username, password')
        .eq('username', cleanUser)
        .maybeSingle();

      if (error || !siswa || !siswa.password) {
        return res.status(200).json({ status: 'ERROR', data: 'Username atau Password Salah!' });
      }

      const validPass = await bcrypt.compare(rawPass, siswa.password);
      if (!validPass) {
        return res.status(200).json({ status: 'ERROR', data: 'Username atau Password Salah!' });
      }

      // Bersihkan sesi yang sudah tidak ping > 15 menit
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

      if (error || !admin || !admin.password) {
        return res.status(200).json({ status: 'ERROR', data: 'Username atau Password Admin Salah!' });
      }

      const validPass = await bcrypt.compare(rawPass, admin.password);
      if (!validPass) {
        return res.status(200).json({ status: 'ERROR', data: 'Username atau Password Admin Salah!' });
      }

      const isPusat = admin.role === 'PUSAT';
      const permissions = {
        canUploadSoal: isPusat ? true : Boolean(admin.can_upload_soal),
        canManageSiswa: isPusat ? true : Boolean(admin.can_manage_siswa),
        canResetSiswa: isPusat ? true : Boolean(admin.can_reset_siswa),
        canExportNilai: isPusat ? true : Boolean(admin.can_export_nilai)
      };

      const adminPayload = {
        typ: 'admin',
        adminId: admin.id,
        username: admin.username,
        namaAdmin: admin.nama_admin,
        role: admin.role,
        sekolah: admin.sekolah || null,
        permissions
      };
      const authToken = signToken(adminPayload);

      return res.status(200).json({
        status: 'SUCCESS',
        authToken,
        data: {
          username: admin.username,
          namaAdmin: admin.nama_admin,
          role: admin.role,
          sekolah: admin.sekolah || null,
          permissions
        }
      });
    }

    return res.status(400).json({ status: 'ERROR', data: 'Aksi tidak dikenal.' });
  } catch (err) {
    console.error('Auth error:', err);
    return res.status(500).json({ status: 'ERROR', data: 'Terjadi kesalahan pada server.' });
  }
}