import { createClient } from "@supabase/supabase-js";
import bcrypt from "bcryptjs";
import { signToken } from "./_authHelper.js";

const supabaseUrl = process.env.SUPABASE_URL || process.env.NEXT_PUBLIC_SUPABASE_URL;
const supabaseKey =
  process.env.SUPABASE_SERVICE_ROLE_KEY ||
  process.env.SUPABASE_ANON_KEY ||
  process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;

const supabase = supabaseUrl && supabaseKey ? createClient(supabaseUrl, supabaseKey) : null;

function parseBoolean(val, fallback = false) {
  if (typeof val === "boolean") return val;
  if (val === undefined || val === null || val === "") return fallback;
  const s = String(val).trim().toLowerCase();
  return ["true", "1", "ya", "yes", "aktif"].includes(s);
}

export default async function handler(req, res) {
  if (req.method === "OPTIONS") {
    return res.status(200).end();
  }

  if (req.method !== "POST") {
    return res.status(405).json({ status: "ERROR", error: "Method tidak diizinkan." });
  }

  if (!supabaseUrl || !supabaseKey || !supabase) {
    return res.status(500).json({ status: "ERROR", error: "Konfigurasi Supabase belum lengkap." });
  }

  const body = req.body || {};
  const action = String(body.action || "").trim();

  try {
    if (action === "loginAdmin") {
      const username = String(body.username || "").trim();
      const password = String(body.password || "").trim();

      if (!username || !password) {
        return res.status(400).json({ status: "ERROR", error: "Username dan password wajib diisi." });
      }

      const { data: admin, error } = await supabase
        .from("admin_users")
        .select("*")
        .ilike("username", username)
        .limit(1)
        .maybeSingle();

      if (error || !admin) {
        return res.status(200).json({ status: "ERROR", error: "Username admin tidak ditemukan." });
      }

      const storedPass = String(admin.password || "");
      let valid = false;
      if (/^\$2[aby]\$\d{2}\$/.test(storedPass)) {
        valid = await bcrypt.compare(password, storedPass);
      } else {
        valid = password === storedPass;
      }

      if (!valid) {
        return res.status(200).json({ status: "ERROR", error: "Password admin salah." });
      }

      const rawRole = String(admin.role || "SEKOLAH").trim().toUpperCase();
      const role = rawRole === "PUSAT" ? "PUSAT" : (rawRole === "KABUPATEN" ? "KABUPATEN" : "SEKOLAH");
      const kabupaten = String(admin.kabupaten || "Kabupaten Sampang").trim();
      const kecamatan = String(admin.kecamatan || "").trim();
      const sekolah = String(admin.sekolah || (role === "PUSAT" ? "Administrator Pusat" : (role === "KABUPATEN" ? kabupaten : ""))).trim();
      const npsn = String(admin.npsn || "").trim();

      const sessionToken = signToken({
        id: admin.id,
        username: admin.username,
        namaAdmin: admin.nama_admin || admin.username,
        role,
        kabupaten,
        kecamatan,
        sekolah,
        npsn,
        can_upload_soal: parseBoolean(admin.can_upload_soal, role === "PUSAT"),
        can_manage_siswa: parseBoolean(admin.can_manage_siswa, role !== "KABUPATEN"),
        can_reset_siswa: parseBoolean(admin.can_reset_siswa, role !== "KABUPATEN"),
        can_export_nilai: parseBoolean(admin.can_export_nilai, true)
      });

      return res.status(200).json({
        status: "SUCCESS",
        sessionToken,
        user: {
          id: admin.id,
          username: admin.username,
          namaAdmin: admin.nama_admin || admin.username,
          role,
          kabupaten,
          kecamatan,
          sekolah,
          npsn,
          canUploadSoal: parseBoolean(admin.can_upload_soal, role === "PUSAT"),
          canManageSiswa: parseBoolean(admin.can_manage_siswa, role !== "KABUPATEN"),
          canResetSiswa: parseBoolean(admin.can_reset_siswa, role !== "KABUPATEN"),
          canExportNilai: parseBoolean(admin.can_export_nilai, true)
        }
      });
    }

    if (action === "loginSiswa") {
      const username = String(body.username || "").trim();
      const password = String(body.password || "").trim();

      if (!username || !password) {
        return res.status(400).json({ status: "ERROR", error: "Username dan password peserta wajib diisi." });
      }

      const { data: siswa, error } = await supabase
        .from("siswa")
        .select("*")
        .ilike("username", username)
        .limit(1)
        .maybeSingle();

      if (error || !siswa) {
        return res.status(200).json({ status: "ERROR", error: "Username peserta tidak ditemukan." });
      }

      if (String(siswa.password || "") !== password) {
        return res.status(200).json({ status: "ERROR", error: "Password peserta salah." });
      }

      const sessionToken = signToken({
        role: "SISWA",
        studentId: siswa.student_id || String(siswa.id),
        username: siswa.username,
        nama: siswa.nama,
        kelas: siswa.kelas,
        kabupaten: siswa.kabupaten || "Kabupaten Sampang",
        kecamatan: siswa.kecamatan || "",
        sekolah: siswa.sekolah
      });

      return res.status(200).json({
        status: "SUCCESS",
        sessionToken,
        user: {
          studentId: siswa.student_id || String(siswa.id),
          username: siswa.username,
          nama: siswa.nama,
          jenisKelamin: siswa.jenis_kelamin || "-",
          tglLahir: siswa.tanggal_lahir || "-",
          kelas: siswa.kelas,
          rombel: siswa.rombel || "-",
          gelombang: siswa.gelombang || "1",
          sesi: siswa.sesi || "1",
          ruang: siswa.ruang || "Ruang 1",
          kabupaten: siswa.kabupaten || "Kabupaten Sampang",
          kecamatan: siswa.kecamatan || "",
          sekolah: siswa.sekolah
        }
      });
    }

    return res.status(400).json({ status: "ERROR", error: "Action autentikasi tidak dikenali." });
  } catch (err) {
    return res.status(500).json({ status: "ERROR", error: err.message || "Terjadi kesalahan server." });
  }
}
