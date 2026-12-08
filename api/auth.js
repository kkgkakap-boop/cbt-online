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

async function checkRateLimit(supabase, bucketKey, maxAttempts = 10, windowSeconds = 300) {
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

function isValidEmail(val) {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(val || "").trim());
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

  const allowed = await checkRateLimit(supabase, `${action}:${ip}`, 12, 300);
  if (!allowed) {
    return res.status(429).json({
      status: "ERROR",
      data: "Terlalu banyak percobaan. Silakan tunggu beberapa menit."
    });
  }

  try {
    // 1. Pendaftaran akun mandiri sekolah (username email, password, sekolah, npsn)
    if (action === "register_sekolah") {
      const username = String(body.username || "").trim().toLowerCase();
      const password = String(body.password || "");
      const sekolah = String(body.sekolah || "").trim();
      const npsn = String(body.npsn || "").trim();

      if (!isValidEmail(username)) {
        return res.status(400).json({ status: "ERROR", data: "Username harus berupa alamat email yang valid." });
      }
      if (password.length < 6) {
        return res.status(400).json({ status: "ERROR", data: "Password minimal 6 karakter." });
      }
      if (sekolah.length < 3) {
        return res.status(400).json({ status: "ERROR", data: "Nama sekolah wajib diisi." });
      }
      if (!isValidNpsn(npsn)) {
        return res.status(400).json({ status: "ERROR", data: "NPSN harus terdiri dari 8 digit angka." });
      }

      const { data: existingEmail } = await supabase
        .from("admin_users")
        .select("id")
        .eq("username", username)
        .maybeSingle();

      if (existingEmail) {
        return res.status(409).json({ status: "ERROR", data: "Email / username tersebut sudah terdaftar." });
      }

      const { data: existingNpsn } = await supabase
        .from("admin_users")
        .select("id")
        .eq("npsn", npsn)
        .maybeSingle();

      if (existingNpsn) {
        return res.status(409).json({ status: "ERROR", data: "NPSN tersebut sudah memiliki akun sekolah." });
      }

      const passwordHash = await bcrypt.hash(password, 10);

      const { data: created, error } = await supabase
        .from("admin_users")
        .insert({
          username,
          password_hash: passwordHash,
          sekolah,
          npsn,
          role: "SEKOLAH",
          is_active: true
        })
        .select("id, username, sekolah, npsn, role, created_at")
        .single();

      if (error) {
        return res.status(500).json({ status: "ERROR", data: "Gagal mendaftarkan akun sekolah." });
      }

      return res.status(201).json({
        status: "SUCCESS",
        data: created,
        message: "Akun sekolah berhasil dibuat. Silakan login menggunakan email dan password Anda."
      });
    }

    // 2. Login Admin Sekolah / Pusat
    if (action === "login_admin") {
      const username = String(body.username || "").trim().toLowerCase();
      const password = String(body.password || "");

      if (!username || !password) {
        return res.status(400).json({ status: "ERROR", data: "Username (email) dan password wajib diisi." });
      }

      const { data: admin } = await supabase
        .from("admin_users")
        .select("id, username, password_hash, sekolah, npsn, role, is_active")
        .eq("username", username)
        .maybeSingle();

      if (!admin || admin.is_active === false || !isBcryptHash(admin.password_hash)) {
        return res.status(401).json({ status: "ERROR", data: "Username atau Password Salah!" });
      }

      const match = await bcrypt.compare(password, admin.password_hash);
      if (!match) {
        return res.status(401).json({ status: "ERROR", data: "Username atau Password Salah!" });
      }

      const userPayload = {
        id: admin.id,
        username: admin.username,
        sekolah: admin.sekolah,
        npsn: admin.npsn,
        role: admin.role || "SEKOLAH"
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
      const npsn = String(body.npsn || "").trim();

      if (!username || !password) {
        return res.status(400).json({ status: "ERROR", data: "Username dan password wajib diisi." });
      }

      let query = supabase
        .from("siswa")
        .select("*")
        .eq("username", username);

      if (npsn) {
        query = query.eq("npsn", npsn);
      }

      const { data: siswa } = await query.maybeSingle();
      if (!siswa) {
        return res.status(401).json({ status: "ERROR", data: "Username atau Password Salah!" });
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
        return res.status(401).json({ status: "ERROR", data: "Username atau Password Salah!" });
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
    return res.status(500).json({ status: "ERROR", data: err.message || "Terjadi kesalahan server." });
  }
};