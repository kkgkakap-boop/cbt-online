import crypto from 'crypto';
import bcrypt from 'bcryptjs';
import { createClient } from '@supabase/supabase-js';
import { verifyToken, getBearerOrHeaderToken } from './_authHelper.js';

const supabase = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY);

function getStudentAuth(req) {
  const token = getBearerOrHeaderToken(req, 'x-student-token');
  const payload = verifyToken(token);
  if (!payload || payload.typ !== 'student') return null;
  return payload;
}

function getAdminAuth(req) {
  const token = getBearerOrHeaderToken(req, 'x-admin-token');
  const payload = verifyToken(token);
  if (!payload || payload.typ !== 'admin') return null;
  return payload;
}

function generateRandomToken(len = 6) {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  const bytes = crypto.randomBytes(len);
  let out = '';
  for (let i = 0; i < len; i++) {
    out += chars[bytes[i] % chars.length];
  }
  return out;
}

async function getVerifiedExamSession(req) {
  const sessionToken = (req.headers['x-session-token'] || '').toString().trim();
  if (!sessionToken) return { error: 'Token sesi ujian tidak ditemukan.', statusCode: 401 };

  const { data: sess, error } = await supabase
    .from('active_sessions')
    .select('*')
    .eq('session_token', sessionToken)
    .eq('status', 'ON_PROGRESS')
    .maybeSingle();

  if (error || !sess) {
    return { error: 'Sesi ujian tidak aktif atau sudah berakhir.', statusCode: 403 };
  }

  const studentAuth = getStudentAuth(req);
  if (studentAuth && studentAuth.studentId !== sess.student_id) {
    return { error: 'Sesi ujian tidak sesuai dengan akun login.', statusCode: 403 };
  }

  const { data: riw } = await supabase
    .from('riwayat_ujian')
    .select('durasi, status, jenis_ujian, sekolah_owner')
    .eq('token', sess.token_ujian)
    .maybeSingle();

  const durasiMenit = Number(riw?.durasi || 60);
  const startTimeMs = new Date(sess.start_time).getTime();
  const endTimeMs = startTimeMs + durasiMenit * 60 * 1000;
  const expired = Date.now() > endTimeMs + 30000;

  return { sess, riw, startTimeMs, endTimeMs, expired };
}

export default async function handler(req, res) {
  const action = (req.query.action || '').toString().trim();

  try {
    // =========================================================
    // BAGIAN 1: ENDPOINT SISWA
    // =========================================================
    if (action === 'getActiveMapel') {
      const studentAuth = getStudentAuth(req);
      if (!studentAuth) return res.status(401).json({ error: 'Unauthorized' });

      const { data: hasil } = await supabase
        .from('hasil_ujian')
        .select('mapel')
        .eq('student_id', studentAuth.studentId);

      const selesaiSet = new Set(
        (hasil || []).map((h) => (h.mapel || '').toString().trim().toUpperCase())
      );

      // Cari token di mana siswa ini dicentang pada peserta_ujian
      const { data: daftarPeserta } = await supabase
        .from('peserta_ujian')
        .select('token')
        .eq('student_id', studentAuth.studentId);

      const tokenTerdaftar = (daftarPeserta || []).map((p) => p.token);
      if (tokenTerdaftar.length === 0) {
        return res.status(200).json([]);
      }

      const { data: riwayat } = await supabase
        .from('riwayat_ujian')
        .select('mapel')
        .in('token', tokenTerdaftar)
        .eq('kelas', studentAuth.kelas)
        .eq('status', 'AKTIF');

      const seen = new Set();
      const aktif = [];
      for (const r of riwayat || []) {
        const clean = (r.mapel || '').toString().trim();
        const key = clean.toUpperCase();
        if (clean && !selesaiSet.has(key) && !seen.has(key)) {
          seen.add(key);
          aktif.push(clean);
        }
      }
      return res.status(200).json(aktif);
    }

    if (action === 'checkToken' && req.method === 'POST') {
      const studentAuth = getStudentAuth(req);
      if (!studentAuth) {
        return res.status(401).json({ status: 'ERROR', data: 'Sesi login tidak valid. Silakan login ulang.' });
      }

      const { mapel, token } = req.body || {};
      const cleanToken = (token || '').toString().trim().toUpperCase();
      const cleanMapel = (mapel || '').toString().trim();
      if (!cleanToken || !cleanMapel) {
        return res.status(200).json({ status: 'ERROR', data: 'Mata pelajaran dan token wajib diisi.' });
      }

      // Cek apakah siswa sudah menyelesaikan mapel ini
      const { data: existingHasil } = await supabase
        .from('hasil_ujian')
        .select('id, mapel')
        .eq('student_id', studentAuth.studentId);

      const sudahSelesai = (existingHasil || []).some(
        (h) => (h.mapel || '').toString().trim().toUpperCase() === cleanMapel.toUpperCase()
      );
      if (sudahSelesai) {
        return res.status(200).json({ status: 'ERROR', data: 'Anda sudah menyelesaikan mata pelajaran ini.' });
      }

      // Validasi token, kelas, mapel, dan status AKTIF
      const { data: rw } = await supabase
        .from('riwayat_ujian')
        .select('*')
        .eq('token', cleanToken)
        .eq('kelas', studentAuth.kelas)
        .eq('status', 'AKTIF')
        .maybeSingle();

      if (!rw || (rw.mapel || '').toString().trim().toUpperCase() !== cleanMapel.toUpperCase()) {
        return res.status(200).json({ status: 'ERROR', data: 'Token tidak valid atau tidak sesuai dengan kelas/mapel.' });
      }

      // Wajib terdaftar pada tabel peserta_ujian (dicentang oleh operator sekolah)
      const { data: cekPeserta } = await supabase
        .from('peserta_ujian')
        .select('id')
        .eq('token', cleanToken)
        .eq('student_id', studentAuth.studentId)
        .maybeSingle();

      if (!cekPeserta) {
        return res.status(200).json({
          status: 'ERROR',
          data: 'Anda belum dijadwalkan / dicentang pada sesi ujian ini. Hubungi operator sekolah.'
        });
      }

      // Pakai ulang sesi ON_PROGRESS jika ada agar timer tidak di-reset
      const { data: existingSess } = await supabase
        .from('active_sessions')
        .select('session_token, start_time, token_ujian')
        .eq('student_id', studentAuth.studentId)
        .eq('status', 'ON_PROGRESS')
        .order('start_time', { ascending: false })
        .limit(1);

      if (existingSess && existingSess.length > 0) {
        const cur = existingSess[0];
        if (cur.token_ujian === cleanToken) {
          return res.status(200).json({
            status: 'SUCCESS',
            data: {
              sessionToken: cur.session_token,
              studentId: studentAuth.studentId,
              nama: studentAuth.nama,
              kelas: studentAuth.kelas,
              mapel: cleanMapel,
              token: cleanToken,
              durasi: rw.durasi
            }
          });
        }
        return res.status(200).json({ status: 'ERROR', data: 'Masih ada sesi ujian aktif pada token lain.' });
      }

      const { data: newSess, error: insErr } = await supabase
        .from('active_sessions')
        .insert([{
          student_id: studentAuth.studentId,
          kelas: studentAuth.kelas,
          mapel: cleanMapel,
          token_ujian: cleanToken,
          status: 'ON_PROGRESS',
          last_ping: new Date().toISOString()
        }])
        .select('session_token')
        .single();

      if (insErr || !newSess) {
        return res.status(200).json({ status: 'ERROR', data: 'Gagal membuat sesi ujian.' });
      }

      return res.status(200).json({
        status: 'SUCCESS',
        data: {
          sessionToken: newSess.session_token,
          studentId: studentAuth.studentId,
          nama: studentAuth.nama,
          kelas: studentAuth.kelas,
          mapel: cleanMapel,
          token: cleanToken,
          durasi: rw.durasi
        }
      });
    }

    if (action === 'getSoal') {
      const check = await getVerifiedExamSession(req);
      if (check.error) return res.status(check.statusCode).json({ status: 'ERROR', data: check.error });
      if (check.expired) return res.status(403).json({ status: 'ERROR', data: 'Waktu ujian telah habis.' });

      const { sess, riw } = check;
      const expectedOwner = riw?.jenis_ujian === 'MANDIRI' ? (riw?.sekolah_owner || 'PUSAT') : 'PUSAT';

      const { data: soalList } = await supabase
        .from('soal')
        .select('id, pertanyaan, opsi_a, opsi_b, opsi_c, opsi_d, jenis, skor, mapel, sekolah_owner')
        .eq('kelas', sess.kelas)
        .eq('status', 'AKTIF')
        .order('nomor_urut', { ascending: true });

      const targetMapelUpper = (sess.mapel || '').toString().trim().toUpperCase();
      const filtered = (soalList || [])
        .filter((s) => {
          const mapelMatch = (s.mapel || '').toString().trim().toUpperCase() === targetMapelUpper;
          const owner = (s.sekolah_owner || 'PUSAT').toString().trim();
          return mapelMatch && owner === expectedOwner;
        })
        .map((s) => ({
          id: s.id,
          pertanyaan: s.pertanyaan,
          opsiA: s.opsi_a,
          opsiB: s.opsi_b,
          opsiC: s.opsi_c,
          opsiD: s.opsi_d,
          jenis: s.jenis,
          skor: s.skor
        }));

      return res.status(200).json({
        status: 'SUCCESS',
        data: { soal: filtered, progress: sess.progress || null }
      });
    }

    if (action === 'ping' && req.method === 'POST') {
      const check = await getVerifiedExamSession(req);
      if (check.error) return res.status(check.statusCode).json({ status: 'ERROR', data: check.error });

      const { jawaban, ragu, lastIndex } = req.body || {};
      const payload = { last_ping: new Date().toISOString() };
      if (jawaban && typeof jawaban === 'object') {
        payload.progress = {
          jawaban,
          ragu: ragu && typeof ragu === 'object' ? ragu : {},
          lastIndex: Number.isInteger(lastIndex) && lastIndex >= 0 ? lastIndex : 0
        };
      }

      await supabase
        .from('active_sessions')
        .update(payload)
        .eq('session_token', check.sess.session_token);

      return res.status(200).json({ status: 'OK', expired: check.expired });
    }

    if (action === 'getStartTime') {
      const check = await getVerifiedExamSession(req);
      if (check.error) return res.status(check.statusCode).json({ error: check.error });

      return res.status(200).json({
        startTime: check.startTimeMs,
        endTime: check.endTimeMs,
        serverNow: Date.now()
      });
    }

    // =========================================================
    // BAGIAN 2: ENDPOINT ADMIN (PUSAT & SEKOLAH)
    // =========================================================
    const admin = getAdminAuth(req);
    if (!admin) {
      return res.status(401).json({ error: 'Akses admin ditolak. Silakan login ulang.' });
    }

    const isPusat = admin.role === 'PUSAT';
    const adminSekolah = (admin.sekolah || '').toString().trim();

    if (action === 'getDashboardData') {
      let sQuery = supabase.from('siswa').select('*', { count: 'exact', head: true });
      if (!isPusat) sQuery = sQuery.eq('sekolah', adminSekolah);
      const { count: totalSiswa } = await sQuery;

      let soalQuery = supabase.from('soal').select('*', { count: 'exact', head: true });
      if (!isPusat) soalQuery = soalQuery.or(`sekolah_owner.eq.${adminSekolah},sekolah_owner.eq.PUSAT,sekolah_owner.is.null`);
      const { count: totalSoal } = await soalQuery;

      let riwQuery = supabase.from('riwayat_ujian').select('*', { count: 'exact', head: true }).eq('status', 'AKTIF');
      if (!isPusat) riwQuery = riwQuery.eq('sekolah_owner', adminSekolah);
      const { count: ujianAktif } = await riwQuery;

      // Hitung siswa online (jika admin sekolah, filter berdasarkan siswa sekolahnya)
      let siswaOnline = 0;
      if (isPusat) {
        const { count } = await supabase.from('active_sessions').select('*', { count: 'exact', head: true }).eq('status', 'ON_PROGRESS');
        siswaOnline = count || 0;
      } else {
        const { data: siswaSekolah } = await supabase.from('siswa').select('student_id').eq('sekolah', adminSekolah);
        const ids = (siswaSekolah || []).map((s) => s.student_id);
        if (ids.length > 0) {
          const { count } = await supabase
            .from('active_sessions')
            .select('*', { count: 'exact', head: true })
            .eq('status', 'ON_PROGRESS')
            .in('student_id', ids);
          siswaOnline = count || 0;
        }
      }

      return res.status(200).json({
        totalSiswa: totalSiswa || 0,
        totalSoal: totalSoal || 0,
        ujianAktif: ujianAktif || 0,
        siswaOnline
      });
    }

    if (action === 'getAllSiswa') {
      let query = supabase
        .from('siswa')
        .select('student_id, sekolah, nama, tgl_lahir, kelas, rombel, no_induk, gelombang, sesi, username')
        .order('kelas', { ascending: true })
        .order('nama', { ascending: true });

      if (!isPusat) query = query.eq('sekolah', adminSekolah);
      const { data } = await query;

      // Tandai siswa yang sedang ON_PROGRESS
      const { data: onlineList } = await supabase
        .from('active_sessions')
        .select('student_id')
        .eq('status', 'ON_PROGRESS');
      const onlineSet = new Set((onlineList || []).map((o) => o.student_id));

      return res.status(200).json((data || []).map((s) => ({
        studentId: s.student_id,
        sekolah: s.sekolah,
        nama: s.nama,
        tglLahir: s.tgl_lahir,
        kelas: s.kelas,
        rombel: s.rombel,
        noInduk: s.no_induk,
        gelombang: s.gelombang || '1',
        sesi: s.sesi || '1',
        username: s.username,
        isOnline: onlineSet.has(s.student_id)
      })));
    }

    // Update Gelombang / Sesi per siswa (oleh Admin Sekolah atau Admin Pusat)
    if (action === 'updateSiswaSesi' && req.method === 'POST') {
      if (!admin.permissions?.canManageSiswa && !isPusat) {
        return res.status(403).json({ error: 'Anda tidak memiliki izin mengelola siswa.' });
      }
      const { studentId, gelombang, sesi } = req.body || {};
      if (!studentId) return res.status(400).json({ error: 'studentId wajib diisi.' });

      if (!isPusat) {
        const { data: s } = await supabase.from('siswa').select('sekolah').eq('student_id', studentId).maybeSingle();
        if (!s || s.sekolah !== adminSekolah) {
          return res.status(403).json({ error: 'Tidak berhak mengubah siswa sekolah lain.' });
        }
      }

      await supabase
        .from('siswa')
        .update({
          gelombang: (gelombang || '1').toString().trim(),
          sesi: (sesi || '1').toString().trim()
        })
        .eq('student_id', studentId);

      return res.status(200).json({ status: 'SUCCESS' });
    }

    if (action === 'getReferensi') {
      const { data } = await supabase.from('referensi').select('*');
      const kelas = [...new Set((data || []).filter((r) => r.jenis === 'kelas').map((r) => r.nilai))].sort();
      const mapel = [...new Set((data || []).filter((r) => r.jenis === 'mapel').map((r) => r.nilai))].sort();
      return res.status(200).json({ kelas, mapel });
    }

    // AKTIVASI UJIAN + CENTANG PESERTA PER SESI + TOKEN OTOMATIS
    if (action === 'aktivasiSesiUjian' && req.method === 'POST') {
      const { kelas, mapel, durasi, gelombang, sesi, jenisUjian, selectedStudentIds, sekolahTarget } = req.body || {};

      const cleanKelas = (kelas || '').toString().trim();
      const cleanMapel = (mapel || '').toString().trim();
      const cleanGel = (gelombang || '1').toString().trim();
      const cleanSesi = (sesi || '1').toString().trim();
      const durasiNum = Number(durasi || 60);

      if (!cleanKelas || !cleanMapel || !Array.isArray(selectedStudentIds) || selectedStudentIds.length === 0) {
        return res.status(400).json({ error: 'Pilih kelas, mata pelajaran, dan centang minimal 1 peserta.' });
      }

      // Tentukan pemilik ujian & jenis ujian
      let owner = adminSekolah;
      let tipe = jenisUjian === 'MANDIRI' ? 'MANDIRI' : 'TKA';

      if (isPusat) {
        owner = (sekolahTarget || 'PUSAT').toString().trim();
      } else {
        if (!adminSekolah) {
          return res.status(400).json({ error: 'Akun admin sekolah belum terhubung ke nama sekolah.' });
        }
        // Verifikasi semua student_id yang dicentang benar-benar berasal dari sekolah admin tersebut
        const { data: validSiswa } = await supabase
          .from('siswa')
          .select('student_id')
          .eq('sekolah', adminSekolah)
          .in('student_id', selectedStudentIds);

        if (!validSiswa || validSiswa.length !== selectedStudentIds.length) {
          return res.status(403).json({ error: 'Terdapat peserta di luar sekolah Anda.' });
        }
      }

      // Buat token unik di sisi server
      let tokenBaru = generateRandomToken(6);
      for (let attempt = 0; attempt < 5; attempt++) {
        const { data: cek } = await supabase.from('riwayat_ujian').select('token').eq('token', tokenBaru).maybeSingle();
        if (!cek) break;
        tokenBaru = generateRandomToken(6);
      }

      const { error: insRiwErr } = await supabase.from('riwayat_ujian').insert([{
        token: tokenBaru,
        kelas: cleanKelas,
        mapel: cleanMapel,
        durasi: durasiNum,
        status: 'AKTIF',
        sekolah_owner: owner,
        jenis_ujian: tipe,
        target_gelombang: cleanGel,
        target_sesi: cleanSesi
      }]);

      if (insRiwErr) {
        console.error('Insert riwayat_ujian error:', insRiwErr);
        return res.status(500).json({ error: 'Gagal menyimpan jadwal ujian.' });
      }

      // Simpan daftar peserta yang dicentang ke peserta_ujian
      const rowsPeserta = selectedStudentIds.map((sid) => ({
        token: tokenBaru,
        student_id: sid
      }));

      const { error: insPesertaErr } = await supabase.from('peserta_ujian').insert(rowsPeserta);
      if (insPesertaErr) {
        await supabase.from('riwayat_ujian').delete().eq('token', tokenBaru);
        return res.status(500).json({ error: 'Gagal menyimpan daftar peserta terpilih.' });
      }

      return res.status(200).json({
        status: 'SUCCESS',
        token: tokenBaru,
        jumlahPeserta: selectedStudentIds.length
      });
    }

    if (action === 'getRiwayatUjian') {
      let query = supabase
        .from('riwayat_ujian')
        .select('*, peserta_ujian(count)')
        .order('waktu', { ascending: false });

      if (!isPusat) {
        query = query.eq('sekolah_owner', adminSekolah);
      }

      const { data } = await query;
      const formatted = (data || []).map((r) => ({
        token: r.token,
        waktu: r.waktu,
        kelas: r.kelas,
        mapel: r.mapel,
        durasi: r.durasi,
        status: r.status,
        sekolahOwner: r.sekolah_owner || 'PUSAT',
        jenisUjian: r.jenis_ujian || 'TKA',
        gelombang: r.target_gelombang || '1',
        sesi: r.target_sesi || '1',
        jumlahPeserta: Array.isArray(r.peserta_ujian) && r.peserta_ujian[0] ? r.peserta_ujian[0].count : 0
      }));
      return res.status(200).json(formatted);
    }

    // Lihat daftar siswa yang terdaftar dalam satu token tertentu
    if (action === 'getPesertaByToken') {
      const token = (req.query.token || '').toString().trim().toUpperCase();
      if (!token) return res.status(400).json({ error: 'Token wajib diisi.' });

      const { data: rw } = await supabase
        .from('riwayat_ujian')
        .select('sekolah_owner')
        .eq('token', token)
        .maybeSingle();

      if (!rw) return res.status(404).json({ error: 'Token tidak ditemukan.' });
      if (!isPusat && rw.sekolah_owner !== adminSekolah) {
        return res.status(403).json({ error: 'Tidak berhak melihat token sekolah lain.' });
      }

      const { data: rows } = await supabase
        .from('peserta_ujian')
        .select('student_id, siswa(nama, kelas, rombel, sekolah, gelombang, sesi)')
        .eq('token', token);

      const list = (rows || []).map((r) => ({
        studentId: r.student_id,
        nama: r.siswa?.nama || '-',
        kelas: r.siswa?.kelas || '-',
        rombel: r.siswa?.rombel || '-',
        sekolah: r.siswa?.sekolah || '-',
        gelombang: r.siswa?.gelombang || '1',
        sesi: r.siswa?.sesi || '1'
      }));
      return res.status(200).json(list);
    }

    if (action === 'setUjianStatus' && req.method === 'POST') {
      const { token, status } = req.body || {};
      if (!['AKTIF', 'NONAKTIF'].includes(status)) {
        return res.status(400).json({ error: 'Status tidak valid.' });
      }

      const { data: rw } = await supabase.from('riwayat_ujian').select('sekolah_owner').eq('token', token).maybeSingle();
      if (!rw) return res.status(404).json({ error: 'Ujian tidak ditemukan.' });
      if (!isPusat && rw.sekolah_owner !== adminSekolah) {
        return res.status(403).json({ error: 'Tidak berhak mengubah ujian sekolah lain.' });
      }

      await supabase.from('riwayat_ujian').update({ status }).eq('token', token);
      return res.status(200).json('SUCCESS');
    }

    if (action === 'hapusUjian' && req.method === 'POST') {
      const { token } = req.body || {};
      const { data: rw } = await supabase.from('riwayat_ujian').select('sekolah_owner').eq('token', token).maybeSingle();
      if (!rw) return res.status(404).json({ error: 'Ujian tidak ditemukan.' });
      if (!isPusat && rw.sekolah_owner !== adminSekolah) {
        return res.status(403).json({ error: 'Tidak berhak menghapus ujian sekolah lain.' });
      }

      await supabase.from('riwayat_ujian').delete().eq('token', token);
      return res.status(200).json('SUCCESS');
    }

    if (action === 'resetSesiSiswa' && req.method === 'POST') {
      if (!isPusat && !admin.permissions?.canResetSiswa) {
        return res.status(403).json({ error: 'Anda tidak memiliki hak akses reset sesi siswa.' });
      }

      const { studentId } = req.body || {};
      if (!studentId) return res.status(400).json({ error: 'studentId wajib ada.' });

      if (!isPusat) {
        const { data: s } = await supabase.from('siswa').select('sekolah').eq('student_id', studentId).maybeSingle();
        if (!s || s.sekolah !== adminSekolah) {
          return res.status(403).json({ error: 'Tidak berhak mereset siswa sekolah lain.' });
        }
      }

      await supabase
        .from('active_sessions')
        .update({ status: 'RESET_BY_ADMIN' })
        .eq('student_id', studentId)
        .eq('status', 'ON_PROGRESS');

      return res.status(200).json({ status: 'SUCCESS' });
    }

    if (action === 'getRekapHasil') {
      let query = supabase.from('hasil_ujian').select('*').order('waktu', { ascending: false });
      if (!isPusat) query = query.eq('sekolah', adminSekolah);
      const { data } = await query;
      return res.status(200).json((data || []).map((h) => ({
        idDb: h.id,
        waktu: h.waktu,
        studentId: h.student_id,
        sekolah: h.sekolah,
        nama: h.nama,
        kelas: h.kelas,
        mapel: h.mapel,
        pg: h.pg_score,
        uraian: h.uraian_score,
        total: h.total_score
      })));
    }

    // =========================================================
    // BAGIAN 3: KHUSUS ADMIN PUSAT (KELOLA AKUN ADMIN SEKOLAH)
    // =========================================================
    if (action === 'getAdminUsers') {
      if (!isPusat) return res.status(403).json({ error: 'Hanya Admin Pusat yang dapat mengakses menu ini.' });
      const { data } = await supabase
        .from('admin_users')
        .select('id, username, nama_admin, role, sekolah, can_upload_soal, can_manage_siswa, can_reset_siswa, can_export_nilai')
        .order('id', { ascending: true });
      return res.status(200).json(data || []);
    }

    if (action === 'saveAdminUser' && req.method === 'POST') {
      if (!isPusat) return res.status(403).json({ error: 'Hanya Admin Pusat yang dapat mengelola akun admin.' });

      const {
        id,
        username,
        password,
        namaAdmin,
        role,
        sekolah,
        canUploadSoal,
        canManageSiswa,
        canResetSiswa,
        canExportNilai
      } = req.body || {};

      const cleanUser = (username || '').toString().trim();
      const cleanRole = role === 'PUSAT' ? 'PUSAT' : 'SEKOLAH';
      const cleanSekolah = cleanRole === 'PUSAT' ? null : (sekolah || '').toString().trim();

      if (!cleanUser || (cleanRole === 'SEKOLAH' && !cleanSekolah)) {
        return res.status(400).json({ error: 'Username dan Nama Sekolah wajib diisi untuk Admin Sekolah.' });
      }

      const payload = {
        username: cleanUser,
        nama_admin: (namaAdmin || cleanUser).toString().trim(),
        role: cleanRole,
        sekolah: cleanSekolah,
        can_upload_soal: Boolean(canUploadSoal),
        can_manage_siswa: Boolean(canManageSiswa),
        can_reset_siswa: Boolean(canResetSiswa),
        can_export_nilai: Boolean(canExportNilai)
      };

      if (password && password.toString().trim().length >= 4) {
        payload.password = await bcrypt.hash(password.toString().trim(), 10);
      } else if (!id) {
        return res.status(400).json({ error: 'Password minimal 4 karakter wajib diisi untuk akun baru.' });
      }

      if (id) {
        const { error } = await supabase.from('admin_users').update(payload).eq('id', id);
        if (error) return res.status(400).json({ error: error.message });
      } else {
        const { error } = await supabase.from('admin_users').insert([payload]);
        if (error) return res.status(400).json({ error: 'Username sudah terpakai atau gagal disimpan.' });
      }

      return res.status(200).json({ status: 'SUCCESS' });
    }

    if (action === 'deleteAdminUser' && req.method === 'POST') {
      if (!isPusat) return res.status(403).json({ error: 'Hanya Admin Pusat.' });
      const { id } = req.body || {};
      if (!id || Number(id) === Number(admin.adminId)) {
        return res.status(400).json({ error: 'Tidak dapat menghapus akun sendiri.' });
      }
      await supabase.from('admin_users').delete().eq('id', id);
      return res.status(200).json({ status: 'SUCCESS' });
    }

    return res.status(400).json({ error: 'Invalid action' });
  } catch (err) {
    console.error('Ujian API error:', err);
    return res.status(500).json({ error: 'Server Error' });
  }
}