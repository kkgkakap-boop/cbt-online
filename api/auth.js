import { createClient } from "@supabase/supabase-js";
import bcrypt from "bcryptjs";
import { signToken } from "./_authHelper.js";

const supabaseUrl = process.env.SUPABASE_URL || process.env.NEXT_PUBLIC_SUPABASE_URL;
const supabaseKey =
  process.env.SUPABASE_SERVICE_ROLE_KEY ||
  process.env.SUPABASE_ANON_KEY ||
  process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;

const supabase = supabaseUrl && supabaseKey
  ? createClient(supabaseUrl, supabaseKey, { auth: { persistSession: false } })
  : null;

function parseBody(req) {
  if (!req || req.body === undefined || req.body === null) return {};
  if (typeof req.body === "string") {
    const trimmed = req.body.trim();
    return trimmed ? JSON.parse(trimmed) : {};
  }
  if (Buffer.isBuffer(req.body)) {
    const trimmed = req.body.toString("utf8").trim();
    return trimmed ? JSON.parse(trimmed) : {};
  }
  return typeof req.body === "object" ? req.body : {};
}

function getClientIp(req) {
  const xff = req.headers?.["x-forwarded-for"];
  if (typeof xff === "string" && xff.length > 0) {
    return xff.split(",")[0].trim();
  }
  return req.socket?.remoteAddress || "unknown";
}

async function checkRateLimit(bucketKey, maxAttempts = 20, windowSeconds = 300) {
  if (!supabase) return true;
  const now = Date.now();
  const windowMs = windowSeconds * 1000;
  try {
    const { data: row } = await supabase
      .from("rate_limits")
      .select("key, attempts, window_start")
      .eq("key", bucketKey)
      .maybeSingle();

    if (!row) {
      await supabase.from("rate_limits").upsert({
        key: bucketKey,
        attempts: 1,
        window_start: new Date(now).toISOString()
      });
      return true;
    }

    const startMs = new Date(row.window_start).getTime();
    if (now - startMs > windowMs) {
      await supabase.from("rate_limits").upsert({
        key: bucketKey,
        attempts: 1,
        window_start: new Date(now).toISOString()
      });
      return true;
    }

    if (row.attempts >= maxAttempts) return false;

    await supabase
      .from("rate_limits")
      .update({ attempts: row.attempts + 1 })
      .eq("key", bucketKey);
    return true;
  } catch {
    return true;
  }
}

function isBcryptHash(str) {
  return typeof str === "string" && /^\$2[aby]\$\d{2}\$.{53}$/.test(str);
}

function isValidUsername(val) {
  return /^[a-zA-Z0-9._@-]{3,80}$/.test(String(val || "").trim());
}

function isValidNpsn(val) {
  return /^\d{8}$/.test(String(val || "").trim());
}

export default async function handler(req, res) {
  if (req.method === "OPTIONS") {
    return res.status(200).end();
  }
  if (req.method !== "POST") {
    return res.status(405).json({ status: "ERROR", data: "Method not allowed" });
  }
  if (!supabase) {
    return res.status(500).json({ status: "ERROR", data: "Konfigurasi Supabase belum lengkap." });
  }

  let body;
  try {
    body = parseBody(req);
  } catch {
    return res.status(400).json({ status: "ERROR", data: "Format JSON request tidak valid." });
  }

  const action = String(body.action || "").trim();
  const ip = getClientIp(req);

  const allowed = await checkRateLimit(`${action}:${ip}`, 20, 300);
  if (!allowed) {
    return res.status(429).json({
      status: "ERROR",
      data: "Terlalu banyak percobaan. Silakan tunggu beberapa menit."
    });
  }

  try {
    // 1. Daftar Admin Sekolah Mandiri (username, password, sekolah, npsn)
    if (action === "register_sekolah") {
      const username = String(body.username || "").trim();
      const password = String(body.password || "");
      const sekolah = String(body.sekolah || "").trim();
      const npsn = String(body.npsn || "").trim();

      if (!isValidUsername(username)) {
        return res.status(400).json({
          status: "ERROR",
          data: "Username minimal 3 karakter (huruf, angka, titik, garis bawah, atau @)."
        });
      }
      if (password.length < 4) {
        return res.status(400).json({
          status: "ERROR",
          data: "Password minimal 4 karakter."
        });
      }
      if (sekolah.length < 3) {
        return res.status(400).json({
          status: "ERROR",
          data: "Nama sekolah wajib diisi."
        });
      }
      if (!isValidNpsn(npsn)) {
        return res.status(400).json({
          status: "ERROR",
          data: "NPSN harus terdiri dari 8 digit angka."
        });
      }

      const { data: dupUser } = await supabase
        .from("admin_users")
        .select("id")
        .ilike("username", username)
        .maybeSingle();

      if (dupUser) {
        return res.status(409).json({
          status: "ERROR",
          data: "Pendaftaran ditolak: Username sudah terdaftar."
        });
      }

      const { data: dupSekolah } = await supabase
        .from("admin_users")
        .select("id")
        .ilike("sekolah", sekolah)
        .maybeSingle();

      if (dupSekolah) {
        return res.status(409).json({
          status: "ERROR",
          data: "Pendaftaran ditolak: Nama sekolah sudah terdaftar."
        });
      }

      const { data: dupNpsn } = await supabase
        .from("admin_users")
        .select("id")
        .eq("npsn", npsn)
        .maybeSingle();

      if (dupNpsn) {
        return res.status(409).json({
          status: "ERROR",
          data: "Pendaftaran ditolak: NPSN sudah terdaftar."
        });
      }

      const passwordHash = await bcrypt.hash(password, 10);

      const { data: created, error } = await supabase
        .from("admin_users")
        .insert({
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
        return res.status(500).json({
          status: "ERROR",
          data: error.message || "Gagal mendaftarkan akun admin sekolah."
        });
      }

      return res.status(201).json({
        status: "SUCCESS",
        data: created,
        message: "Akun admin sekolah berhasil didaftarkan. Silakan login."
      });
    }

    // 2. Login Admin (mendukung adminpusat & admin sekolah)
    if (action === "login_admin") {
      const username = String(body.username || "").trim();
      const password = String(body.password || "");

      if (!username || !password) {
        return res.status(400).json({
          status: "ERROR",
          data: "Username dan password wajib diisi."
        });
      }

      const { data: admin } = await supabase
        .from("admin_users")
        .select("*")
        .ilike("username", username)
        .maybeSingle();

      if (!admin) {
        return res.status(401).json({
          status: "ERROR",
          data: "Username atau Password Salah!"
        });
      }

      const storedPass = String(admin.password || "");
      let isMatch = false;

      if (isBcryptHash(storedPass)) {
        isMatch = await bcrypt.compare(password, storedPass);
      } else if (storedPass === password) {
        isMatch = true;
        const newHash = await bcrypt.hash(password, 10);
        await supabase.from("admin_users").update({ password: newHash }).eq("id", admin.id);
      }

      if (!isMatch) {
        return res.status(401).json({
          status: "ERROR",
          data: "Username atau Password Salah!"
        });
      }

      const role = String(admin.role || "SEKOLAH").toUpperCase();
      const userPayload = {
        id: admin.id,
        username: admin.username,
        nama_admin: admin.nama_admin || admin.username,
        role,
        sekolah: admin.sekolah || (role === "PUSAT" ? "Administrator Pusat" : ""),
        npsn: admin.npsn || "",
        id_sekolah: admin.id_sekolah ?? null,
        can_upload_soal: Boolean(admin.can_upload_soal),
        can_manage_siswa: Boolean(admin.can_manage_siswa),
        can_reset_siswa: Boolean(admin.can_reset_siswa),
        can_export_nilai: Boolean(admin.can_export_nilai)
      };

      const authToken = signToken(userPayload, 8 * 3600);

      return res.status(200).json({
        status: "SUCCESS",
        data: userPayload,
        authToken
      });
    }

    // 3. Login Siswa
    if (action === "login_siswa") {
      const username = String(body.username || "").trim();
      const password = String(body.password || "");

      if (!username || !password) {
        return res.status(400).json({
          status: "ERROR",
          data: "Username dan password wajib diisi."
        });
      }

      const { data: siswa } = await supabase
        .from("siswa")
        .select("*")
        .eq("username", username)
        .maybeSingle();

      if (!siswa) {
        return res.status(401).json({
          status: "ERROR",
          data: "Username atau Password Salah!"
        });
      }

      const storedPass = String(siswa.password || "");
      let validPassword = false;

      if (isBcryptHash(storedPass)) {
        validPassword = await bcrypt.compare(password, storedPass);
      } else if (storedPass === password) {
        validPassword = true;
      }

      if (!validPassword) {
        return res.status(401).json({
          status: "ERROR",
          data: "Username atau Password Salah!"
        });
      }

      const studentPayload = {
        id: siswa.id,
        studentId: siswa.student_id || String(siswa.id),
        username: siswa.username,
        nama: siswa.nama || siswa.username,
        kelas: siswa.kelas || "",
        sekolah: siswa.sekolah || "",
        npsn: siswa.npsn || "",
        role: "SISWA"
      };

      const authToken = signToken(studentPayload, 8 * 3600);

      return res.status(200).json({
        status: "SUCCESS",
        data: studentPayload,
        authToken
      });
    }

    return res.status(400).json({ status: "ERROR", data: "Aksi tidak dikenali." });
  } catch (err) {
    return res.status(500).json({
      status: "ERROR",
      data: err.message || "Terjadi kesalahan server."
    });
  }
}
