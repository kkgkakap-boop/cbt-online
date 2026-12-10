import bcrypt from "bcryptjs";
import { createClient } from "@supabase/supabase-js";
import { signToken } from "./_authHelper.js";

const supabase = createClient(
  process.env.SUPABASE_URL,
  process.env.SUPABASE_SERVICE_ROLE_KEY
);

const BCRYPT_REGEX = /^\$2[abxy]\$\d{2}\$[./A-Za-z0-9]{53}$/;

function escapeLike(value) {
  return String(value ?? "")
    .trim()
    .replace(/\\/g, "\\\\")
    .replace(/[%_]/g, "\\$&");
}

function formatKartuPassword(rawPass, seedStr = "") {
  const s = String(rawPass || "").trim();
  const sixDigitsMatch = s.match(/^(\d{6})\*$/);
  if (sixDigitsMatch) {
    return `${sixDigitsMatch[1]}*`;
  }
  const onlyDigits = s.replace(/\D/g, "");
  if (onlyDigits.length >= 6) {
    return `${onlyDigits.slice(0, 6)}*`;
  }
  let hash = 0;
  const source = `${s}|${seedStr}`;
  for (let i = 0; i < source.length; i++) {
    hash = (hash * 31 + source.charCodeAt(i)) % 900000;
  }
  const six = String(100000 + Math.abs(hash)).slice(0, 6);
  return `${six}*`;
}

async function verifyAdminPassword(inputPassword, storedPassword) {
  const plain = String(inputPassword ?? "");
  const stored = String(storedPassword ?? "").trim();

  if (!plain || !stored) {
    return { ok: false, upgrade: false };
  }

  if (BCRYPT_REGEX.test(stored)) {
    const ok = await bcrypt.compare(plain, stored);
    return { ok, upgrade: false };
  }

  const ok = plain === stored;
  return { ok, upgrade: ok };
}

export async function loginAdmin(req, res) {
  try {
    const username = String(req.body?.username ?? "").trim();
    const password = String(req.body?.password ?? "");

    if (!username || !password) {
      return res
        .status(400)
        .json({ status: "ERROR", data: "Username dan Password wajib diisi!" });
    }

    const { data: rows, error: findErr } = await supabase
      .from("admin_users")
      .select("*")
      .ilike("username", escapeLike(username))
      .limit(2);

    if (findErr) {
      return res.status(500).json({ status: "ERROR", data: findErr.message });
    }

    if (!rows || rows.length === 0) {
      return res
        .status(401)
        .json({ status: "ERROR", data: "Username atau Password Salah!" });
    }

    const admin =
      rows.find((r) => String(r.username ?? "").trim().toLowerCase() === username.toLowerCase()) ||
      rows[0];

    const check = await verifyAdminPassword(password, admin.password);
    if (!check.ok) {
      return res
        .status(401)
        .json({ status: "ERROR", data: "Username atau Password Salah!" });
    }

    if (check.upgrade) {
      const newHash = await bcrypt.hash(password, 10);
      await supabase
        .from("admin_users")
        .update({ password: newHash })
        .eq("id", admin.id);
    }

    const authToken = signToken({
      id: admin.id,
      role: String(admin.role || "SEKOLAH").toUpperCase(),
      username: admin.username,
      nama_admin: admin.nama_admin || admin.username,
      sekolah: admin.sekolah || "",
      npsn: admin.npsn || "",
      can_upload_soal: admin.can_upload_soal,
      can_manage_siswa: admin.can_manage_siswa,
      can_reset_siswa: admin.can_reset_siswa,
      can_export_nilai: admin.can_export_nilai
    });

    const { password: _removed, ...safeAdmin } = admin;
    return res.status(200).json({
      status: "SUCCESS",
      role: "admin",
      authToken,
      data: safeAdmin
    });
  } catch (err) {
    console.error("Error loginAdmin:", err);
    return res
      .status(500)
      .json({ status: "ERROR", data: "Terjadi kesalahan pada server." });
  }
}

export async function registerSekolah(req, res) {
  try {
    const username = String(req.body?.username ?? "").trim();
    const password = String(req.body?.password ?? "");
    const sekolah = String(req.body?.sekolah ?? "").trim();
    const npsn = String(req.body?.npsn ?? "").replace(/\D/g, "").trim();

    if (!username || !password || !sekolah || npsn.length !== 8) {
      return res.status(400).json({
        status: "ERROR",
        data: "Username, Password (min 4 karakter), Nama Sekolah, dan NPSN 8 digit wajib diisi."
      });
    }

    const { data: existUser } = await supabase
      .from("admin_users")
      .select("id")
      .ilike("username", escapeLike(username))
      .limit(1);

    if (existUser && existUser.length > 0) {
      return res.status(400).json({ status: "ERROR", data: "Username sudah terdaftar." });
    }

    const passwordHash = await bcrypt.hash(password, 10);
    const { error: insErr } = await supabase.from("admin_users").insert({
      username,
      password: passwordHash,
      nama_admin: `Operator ${sekolah}`,
      role: "SEKOLAH",
      sekolah,
      npsn,
      can_upload_soal: false,
      can_manage_siswa: true,
      can_reset_siswa: true,
      can_export_nilai: true
    });

    if (insErr) {
      return res.status(500).json({ status: "ERROR", data: insErr.message });
    }

    return res.status(200).json({
      status: "SUCCESS",
      message: "Akun admin sekolah berhasil didaftarkan. Silakan login."
    });
  } catch (err) {
    return res.status(500).json({ status: "ERROR", data: err.message || "Gagal mendaftar." });
  }
}

export async function loginSiswa(req, res) {
  try {
    const username = String(req.body?.username ?? "").trim();
    const password = String(req.body?.password ?? "").trim();

    if (!username || !password) {
      return res
        .status(400)
        .json({ status: "ERROR", data: "Username dan Password wajib diisi!" });
    }

    const { data: rows, error: findErr } = await supabase
      .from("siswa")
      .select("*")
      .ilike("username", escapeLike(username))
      .limit(2);

    if (findErr) {
      return res.status(500).json({ status: "ERROR", data: findErr.message });
    }

    const siswa =
      rows?.find((r) => String(r.username ?? "").trim().toLowerCase() === username.toLowerCase()) ||
      rows?.[0];

    if (!siswa) {
      return res
        .status(401)
        .json({ status: "ERROR", data: "Username atau Password Salah!" });
    }

    // Bandingkan plain text langsung (tanpa hash) sekaligus cocokkan format kartu peserta jika terlanjur ter-hash
    const storedPass = String(siswa.password ?? "").trim();
    const kartuPass = formatKartuPassword(storedPass, siswa.username || siswa.student_id);
    const isMatch = storedPass !== "" && (password === storedPass || password === kartuPass);

    if (!isMatch) {
      return res
        .status(401)
        .json({ status: "ERROR", data: "Username atau Password Salah!" });
    }

    const authToken = signToken({
      role: "SISWA",
      studentId: siswa.student_id || String(siswa.id || ""),
      username: siswa.username,
      nama: siswa.nama || "",
      kelas: siswa.kelas || "",
      sekolah: siswa.sekolah || ""
    });

    const { password: _removed, ...safeSiswa } = siswa;
    return res.status(200).json({
      status: "SUCCESS",
      role: "siswa",
      authToken,
      data: safeSiswa
    });
  } catch (err) {
    console.error("Error loginSiswa:", err);
    return res
      .status(500)
      .json({ status: "ERROR", data: "Terjadi kesalahan pada server." });
  }
}

export default async function handler(req, res) {
  if (req.method === "OPTIONS") {
    return res.status(200).end();
  }
  if (req.method !== "POST") {
    return res.status(405).json({ status: "ERROR", data: "Method not allowed" });
  }

  const action = String(req.body?.action || req.query?.action || "").trim();
  if (action === "login_admin") return loginAdmin(req, res);
  if (action === "register_sekolah") return registerSekolah(req, res);
  if (action === "login_siswa") return loginSiswa(req, res);

  return res.status(400).json({ status: "ERROR", data: "Action auth tidak dikenali." });
}
