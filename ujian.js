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
    idSekolah: payload.id_sekolah ?? null,
    userId: payload.id,
    username: payload.username
  };
}

module.exports = async (req, res) => {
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
    // Daftar akun admin sekolah (PUSAT melihat semua, SEKOLAH melihat miliknya sendiri)
    if (action === "getAdminUsers") {
      if (!scope.isAdmin) {
        return res.status(403).json({ status: "ERROR", data: "Akses ditolak." });
      }

      let q = supabase
        .from("admin_users")
        .select("id, username, nama_admin, role, sekolah, npsn, id_sekolah, can_upload_soal, can_manage_siswa, can_reset_siswa, can_export_nilai")
        .order("id", { ascending: true });

      if (!scope.isPusat && scope.sekolah) {
        q = q.ilike("sekolah", scope.sekolah);
      }

      const { data, error } = await q;
      if (error) return res.status(500).json({ status: "ERROR", data: error.message });
      return res.status(200).json({ status: "SUCCESS", data: data || [] });
    }

    // Tambah akun admin sekolah dari panel admin (menolak duplikasi username, sekolah, atau npsn)
    if (action === "createAdminUser" && req.method === "POST") {
      if (!scope.isAdmin) {
        return res.status(403).json({ status: "ERROR", data: "Akses ditolak." });
      }

      const username = String(body.username || "").trim();
      const password = String(body.password || "");
      const sekolah = String(body.sekolah || "").trim();
      const npsn = String(body.npsn || "").trim();

      if (!/^[a-zA-Z0-9._@-]{3,60}$/.test(username) || password.length < 4 || sekolah.length < 3 || !/^\d{8}$/.test(npsn)) {
        return res.status(400).json({
          status: "ERROR",
          data: "Pastikan username valid (min 3 karakter), password min 4 karakter, nama sekolah terisi, dan NPSN 8 digit."
        });
      }

      const { data: dupUser } = await supabase
        .from("admin_users")
        .select("id")
        .ilike("username", username)
        .maybeSingle();
      if (dupUser) {
        return res.status(409).json({ status: "ERROR", data: "Pendaftaran ditolak: Username sudah terdaftar." });
      }

      const { data: dupSekolah } = await supabase
        .from("admin_users")
        .select("id")
        .ilike("sekolah", sekolah)
        .maybeSingle();
      if (dupSekolah) {
        return res.status(409).json({ status: "ERROR", data: "Pendaftaran ditolak: Nama sekolah sudah terdaftar." });
      }

      const { data: dupNpsn } = await supabase
        .from("admin_users")
        .select("id")
        .eq("npsn", npsn)
        .maybeSingle();
      if (dupNpsn) {
        return res.status(409).json({ status: "ERROR", data: "Pendaftaran ditolak: NPSN sudah terdaftar." });
      }

      const passwordHash = await bcrypt.hash(password, 10);
      const { data, error } = await supabase
        .from("admin_users")
        .insert({
          username,
          password: passwordHash,
          nama_admin: `Operator ${sekolah}`,
          role: "SEKOLAH",
          sekolah,
          npsn,
          can_upload_soal: true,
          can_manage_siswa: true,
          can_reset_siswa: true,
          can_export_nilai: true
        })
        .select("id, username, nama_admin, role, sekolah, npsn, id_sekolah")
        .single();

      if (error) {
        if (error.code === "23505") {
          return res.status(409).json({
            status: "ERROR",
            data: "Pendaftaran ditolak: Username, nama sekolah, atau NPSN sudah digunakan."
          });
        }
        return res.status(500).json({ status: "ERROR", data: error.message });
      }

      return res.status(201).json({ status: "SUCCESS", data });
    }

    // Ambil bank soal sesuai scope token
    if (action === "getSoal") {
      let q = supabase.from("bank_soal").select(
        scope.isAdmin
          ? "*"
          : "id, nomor, pertanyaan, opsi_a, opsi_b, opsi_c, opsi_d, gambar, mapel, sekolah, id_sekolah"
      );

      if (!scope.isPusat && scope.sekolah) {
        q = q.ilike("sekolah", scope.sekolah);
      }

      const { data, error } = await q;
      if (error) return res.status(500).json({ status: "ERROR", data: error.message });
      return res.status(200).json({ status: "SUCCESS", data: data || [] });
    }

    // Ambil daftar siswa sesuai scope token
    if (action === "getSiswa") {
      if (!scope.isAdmin) {
        return res.status(403).json({ status: "ERROR", data: "Akses ditolak." });
      }

      let q = supabase.from("siswa").select("id, username, nama, kelas, sekolah, id_sekolah");
      if (!scope.isPusat && scope.sekolah) {
        q = q.ilike("sekolah", scope.sekolah);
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