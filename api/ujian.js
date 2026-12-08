const { createClient } = require("@supabase/supabase-js");
const bcrypt = require("bcryptjs");
const { verifyToken, getBearerOrHeaderToken } = require("./_authHelper");

const SUPABASE_URL = process.env.SUPABASE_URL;
const SUPABASE_SERVICE_ROLE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY;

function getSupabase() {
  if (!SUPABASE_URL || !SUPABASE_SERVICE_ROLE_KEY) {
    throw new Error("SUPABASE_URL atau SUPABASE_SERVICE_ROLE_KEY belum diatur.");
  }
  return createClient(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, {
    auth: { persistSession: false }
  });
}

function resolveScopeFromToken(payload) {
  const role = String(payload.role || "SEKOLAH").toUpperCase();
  const isPusat = role === "PUSAT" || role === "SUPER_ADMIN";
  return {
    role,
    isPusat,
    isAdmin: role === "ADMIN" || role === "SEKOLAH" || isPusat,
    isSiswa: role === "SISWA",
    npsn: String(payload.npsn || "").trim(),
    sekolah: String(payload.sekolah || "").trim(),
    userId: payload.id,
    username: payload.username
  };
}

module.exports = async (req, res) => {
  // Hapus wildcard CORS; gunakan same-origin standar
  const token = getBearerOrHeaderToken(req);
  const payload = verifyToken(token);

  if (!payload) {
    return res.status(401).json({
      status: "ERROR",
      data: "Sesi tidak valid atau telah berakhir. Silakan login ulang."
    });
  }

  let supabase;
  try {
    supabase = getSupabase();
  } catch (err) {
    return res.status(500).json({ status: "ERROR", data: err.message });
  }

  const scope = resolveScopeFromToken(payload);
  const query = req.query || {};
  const body =
    req.method === "POST"
      ? (typeof req.body === "string" ? JSON.parse(req.body || "{}") : (req.body || {}))
      : {};

  const action = String(query.action || body.action || "").trim();

  try {
    // Daftar akun admin sekolah (khusus admin/pusat; sekolah hanya melihat akun miliknya sendiri kecuali PUSAT)
    if (action === "getAdminUsers") {
      if (!scope.isAdmin) {
        return res.status(403).json({ status: "ERROR", data: "Akses ditolak." });
      }

      let q = supabase
        .from("admin_users")
        .select("id, username, sekolah, npsn, role, is_active, created_at")
        .order("created_at", { ascending: false });

      if (!scope.isPusat) {
        q = q.eq("npsn", scope.npsn);
      }

      const { data, error } = await q;
      if (error) return res.status(500).json({ status: "ERROR", data: error.message });
      return res.status(200).json({ status: "SUCCESS", data: data || [] });
    }

    // Tambah akun sekolah baru dari panel admin
    if (action === "createAdminUser" && req.method === "POST") {
      if (!scope.isAdmin) {
        return res.status(403).json({ status: "ERROR", data: "Akses ditolak." });
      }

      const username = String(body.username || "").trim().toLowerCase();
      const password = String(body.password || "");
      const sekolah = String(body.sekolah || "").trim();
      const npsn = scope.isPusat ? String(body.npsn || "").trim() : scope.npsn;

      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(username) || password.length < 6 || !sekolah || !/^\d{8}$/.test(npsn)) {
        return res.status(400).json({
          status: "ERROR",
          data: "Pastikan email valid, password >= 6 karakter, nama sekolah terisi, dan NPSN 8 digit."
        });
      }

      const passwordHash = await bcrypt.hash(password, 10);
      const { data, error } = await supabase
        .from("admin_users")
        .insert({
          username,
          password_hash: passwordHash,
          sekolah,
          npsn,
          role: "SEKOLAH",
          is_active: true
        })
        .select("id, username, sekolah, npsn, role, is_active, created_at")
        .single();

      if (error) {
        return res.status(409).json({ status: "ERROR", data: "Email atau NPSN sudah terdaftar." });
      }

      return res.status(201).json({ status: "SUCCESS", data });
    }

    // Ambil bank soal sesuai NPSN sekolah dari token (tanpa membocorkan kunci jawaban ke siswa)
    if (action === "getSoal") {
      let q = supabase.from("bank_soal").select(
        scope.isAdmin
          ? "*"
          : "id, nomor, pertanyaan, opsi_a, opsi_b, opsi_c, opsi_d, gambar, mapel, npsn, sekolah"
      );

      if (!scope.isPusat && scope.npsn) {
        q = q.eq("npsn", scope.npsn);
      }

      const { data, error } = await q;
      if (error) return res.status(500).json({ status: "ERROR", data: error.message });
      return res.status(200).json({ status: "SUCCESS", data: data || [] });
    }

    // Ambil daftar siswa sesuai NPSN sekolah dari token
    if (action === "getSiswa") {
      if (!scope.isAdmin) {
        return res.status(403).json({ status: "ERROR", data: "Akses ditolak." });
      }

      let q = supabase.from("siswa").select("id, username, nama, kelas, sekolah, npsn");
      if (!scope.isPusat && scope.npsn) {
        q = q.eq("npsn", scope.npsn);
      }

      const { data, error } = await q;
      if (error) return res.status(500).json({ status: "ERROR", data: error.message });
      return res.status(200).json({ status: "SUCCESS", data: data || [] });
    }

    return res.status(400).json({ status: "ERROR", data: "Aksi tidak valid." });
  } catch (err) {
    return res.status(500).json({ status: "ERROR", data: err.message || "Kesalahan server." });
  }
};