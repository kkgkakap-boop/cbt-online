const { createClient } = require("@supabase/supabase-js");
const bcrypt = require("bcryptjs");
const { signToken } = require("./_authHelper");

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

function getClientIp(req) {
  const xff = req.headers["x-forwarded-for"];
  if (typeof xff === "string" && xff.length > 0) {
    return xff.split(",")[0].trim();
  }
  return req.socket?.remoteAddress || "unknown";
}

async function checkRateLimit(supabase, bucketKey, maxAttempts = 15, windowSeconds = 300) {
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

    if (row.attempts >= maxAttempts) {
      return false;
    }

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
  return /^[a-zA-Z0-9._@-]{3,60}$/.test(String(val || "").trim());
}

function isValidNpsn(val) {
  return /^\d{8}$/.test(String(val || "").trim());
}

module.exports = async (req, res) => {
  if (req.method !== "POST") {
    return res.status(405).json({ status: "ERROR", data: "Method not allowed" });
  }

  let supabase;
  try {
    supabase = getSupabase();
  } catch (err) {
    return res.status(500).json({ status: "ERROR", data: err.message });
  }

  const body = typeof req.body === "string" ? JSON.parse(req.body || "{}") : (req.body || {});
  const action = String(body.action || "").trim();
  const ip = getClientIp(req);

  const allowed = await checkRateLimit(supabase, `${action}:${ip}`, 15, 300);
  if (!allowed) {
    return res.status(429).json({
      status: "ERROR",
      data: "Terlalu banyak percobaan. Silakan tunggu beberapa menit."
    });
  }

  try {
    // Daftar admin sekolah mandiri (username, password, sekolah, npsn)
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

      // Cek apakah username sudah ada (case-insensitive)
      const { data: existingUsername } = await supabase
        .from("admin_users")
        .select("id, username")
        .ilike("username", username)
        .maybeSingle();

      if (existingUsername) {
        return res.status(409).json({
          status: "ERROR",
          data: "Pendaftaran ditolak: Username sudah terdaftar."
        });
      }

      // Cek apakah nama sekolah sudah ada (case-insensitive)
      const { data: existingSekolah } = await supabase
        .from("admin_users")
        .select("id, sekolah")
        .ilike("sekolah", sekolah)
        .maybeSingle();

      if (existingSekolah) {
        return res.status(409).json({
          status: "ERROR",
          data: "Pendaftaran ditolak: Nama sekolah sudah terdaftar."
        });
      }

      // Cek apakah NPSN sudah ada
      const { data: existingNpsn } = await supabase
        .from("admin_users")
        .select("id, npsn")
        .eq("npsn", npsn)
        .maybeSingle();

      if (existingNpsn) {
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
        return res.status(500).json({
          status: "ERROR",
          data: error.message || "Gagal mendaftarkan akun sekolah."
        });
      }

      return res.status(201).json({
        status: "SUCCESS",
        data: created,
        message: "Akun admin sekolah berhasil didaftarkan. Silakan login."
      });
    }

    // Login Admin (termasuk adminpusat & akun sekolah)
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
        // Upgrade password teks lama ke bcrypt secara otomatis
        const newHash = await bcrypt.hash(password, 10);
        await supabase
          .from("admin_users")
          .update({ password: newHash })
          .eq("id", admin.id);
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

    // Login Siswa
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

      let validPassword = false;
      if (isBcryptHash(siswa.password)) {
        validPassword = await bcrypt.compare(password, siswa.password);
      } else if (String(siswa.password || "") === password) {
        validPassword = true;
        const newHash = await bcrypt.hash(password, 10);
        await supabase.from("siswa").update({ password: newHash }).eq("id", siswa.id);
      }

      if (!validPassword) {
        return res.status(401).json({
          status: "ERROR",
          data: "Username atau Password Salah!"
        });
      }

      const studentPayload = {
        id: siswa.id,
        username: siswa.username,
        nama: siswa.nama || siswa.username,
        sekolah: siswa.sekolah || "",
        npsn: siswa.npsn || "",
        role: "SISWA"
      };

      const authToken = signToken(studentPayload, 4 * 3600);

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
};