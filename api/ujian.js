import { createClient } from "@supabase/supabase-js";

const supabaseUrl = process.env.SUPABASE_URL || process.env.NEXT_PUBLIC_SUPABASE_URL;
const supabaseKey =
  process.env.SUPABASE_SERVICE_ROLE_KEY ||
  process.env.SUPABASE_ANON_KEY ||
  process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;

const supabase = createClient(supabaseUrl, supabaseKey);

function decodeAdminToken(req) {
  const token = req.headers["x-admin-token"] || req.headers["X-Admin-Token"] || "";
  if (!token) return null;
  try {
    const parts = String(token).split(".");
    if (parts.length < 2) return null;
    const payload = JSON.parse(Buffer.from(parts[1], "base64url").toString("utf8"));
    if (payload.exp && Date.now() > Number(payload.exp)) return null;
    if (!payload.username || !payload.role) return null;
    return payload;
  } catch {
    return null;
  }
}

function parseBoolean(val, fallback = false) {
  if (typeof val === "boolean") return val;
  if (val === undefined || val === null || val === "") return fallback;
  const s = String(val).trim().toLowerCase();
  return ["true", "1", "ya", "yes", "aktif"].includes(s);
}

function randomCode(len = 6) {
  const chars = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  let out = "";
  for (let i = 0; i < len; i++) {
    out += chars.charAt(Math.floor(Math.random() * chars.length));
  }
  return out;
}

function isWithinTimeWindow(mulaiAt, selesaiAt, nowMs = Date.now()) {
  const startMs = mulaiAt ? new Date(mulaiAt).getTime() : -Infinity;
  const endMs = selesaiAt ? new Date(selesaiAt).getTime() : Infinity;
  if (Number.isNaN(startMs) || Number.isNaN(endMs)) return false;
  return nowMs >= startMs && nowMs <= endMs;
}

async function syncExpiredSchedules() {
  const nowIso = new Date().toISOString();
  await supabase
    .from("jadwal_ujian_pusat")
    .update({ aktif_pusat: false })
    .eq("aktif_pusat", true)
    .lt("selesai_at", nowIso);

  await supabase
    .from("sesi_ujian")
    .update({ status: "NONAKTIF" })
    .eq("status", "AKTIF")
    .lt("selesai_at", nowIso);
}

export default async function handler(req, res) {
  if (!supabaseUrl || !supabaseKey) {
    return res.status(500).json({ status: "ERROR", error: "Konfigurasi Supabase belum lengkap." });
  }

  const admin = decodeAdminToken(req);
  if (!admin) {
    return res.status(401).json({ status: "ERROR", error: "Sesi admin tidak valid atau kadaluarsa." });
  }

  const isPusat = admin.role === "PUSAT";
  const perms = admin.permissions || {};
  const action = req.query.action || (req.body && req.body.action) || "";

  await syncExpiredSchedules();

  try {
    // 1. DASHBOARD
    if (action === "getDashboardData") {
      let siswaQuery = supabase.from("siswa").select("id, is_online, sekolah");
      let hasilQuery = supabase.from("hasil_ujian").select("id, sekolah");
      if (!isPusat) {
        siswaQuery = siswaQuery.eq("sekolah", admin.sekolah || "");
        hasilQuery = hasilQuery.eq("sekolah", admin.sekolah || "");
      }

      const [siswaRes, jadwalRes, soalRes] = await Promise.all([
        siswaQuery,
        supabase.from("jadwal_ujian_pusat").select("id, aktif_pusat, mulai_at, selesai_at"),
        supabase.from("bank_soal").select("id, sekolah_owner")
      ]);

      const siswaList = siswaRes.data || [];
      const nowMs = Date.now();
      const jadwalAktif = (jadwalRes.data || []).filter(
        (j) => j.aktif_pusat && isWithinTimeWindow(j.mulai_at, j.selesai_at, nowMs)
      ).length;

      const soalList = isPusat
        ? soalRes.data || []
        : (soalRes.data || []).filter((s) => s.sekolah_owner === "PUSAT" || s.sekolah_owner === admin.sekolah);

      return res.status(200).json({
        totalSiswa: siswaList.length,
        siswaOnline: siswaList.filter((s) => Boolean(s.is_online)).length,
        ujianAktif: jadwalAktif,
        totalSoal: soalList.length
      });
    }

    // 2. DATA SISWA
    if (action === "getAllSiswa") {
      let q = supabase
        .from("siswa")
        .select("student_id, nama, jenis_kelamin, tanggal_lahir, kelas, rombel, gelombang, sesi, ruang, sekolah, username, is_online")
        .order("nama", { ascending: true });

      if (!isPusat) {
        q = q.eq("sekolah", admin.sekolah || "");
      }

      const { data, error } = await q;
      if (error) return res.status(500).json({ status: "ERROR", error: error.message });

      const mapped = (data || []).map((s) => ({
        studentId: s.student_id,
        nama: s.nama,
        jenisKelamin: s.jenis_kelamin || "-",
        tglLahir: s.tanggal_lahir || "-",
        kelas: s.kelas,
        rombel: s.rombel || "-",
        gelombang: s.gelombang || "1",
        sesi: s.sesi || "1",
        ruang: s.ruang || "Ruang 1",
        sekolah: s.sekolah,
        username: s.username,
        isOnline: Boolean(s.is_online)
      }));

      return res.status(200).json(mapped);
    }

    if (action === "saveSiswaBatch") {
      if (!isPusat && perms.canManageSiswa === false) {
        return res.status(403).json({ status: "ERROR", error: "Tidak memiliki hak kelola peserta didik." });
      }

      const body = req.body || {};
      const list = Array.isArray(body.students) ? body.students : body.student ? [body.student] : [];
      if (list.length === 0) {
        return res.status(400).json({ status: "ERROR", error: "Data siswa kosong." });
      }

      let insertedCount = 0;
      let updatedCount = 0;
      const errors = [];

      for (let i = 0; i < list.length; i++) {
        const row = list[i] || {};
        const nama = String(row.nama || row.nama_lengkap || "").trim();
        const kelas = String(row.kelas || "").trim();
        const username = String(row.username || "").trim();
        const password = String(row.password || "siswa123").trim() || "siswa123";
        const jenisKelamin = String(row.jenis_kelamin || row.jk || "-").trim() || "-";
        const tanggalLahir = String(row.tanggal_lahir || row.tgl_lahir || "-").trim() || "-";
        const rombel = String(row.rombel || "-").trim() || "-";
        const gelombang = String(row.gelombang || "1").trim() || "1";
        const sesi = String(row.sesi || "1").trim() || "1";
        const ruang = String(row.ruang || "Ruang 1").trim() || "Ruang 1";
        const sekolah = isPusat
          ? String(row.sekolah || body.defaultSekolah || "").trim()
          : String(admin.sekolah || "").trim();

        if (!nama || !kelas || !username || !sekolah) {
          errors.push(`Baris ${i + 1}: nama, kelas, username, dan sekolah wajib diisi.`);
          continue;
        }

        const { data: existing } = await supabase
          .from("siswa")
          .select("id, student_id")
          .eq("username", username)
          .maybeSingle();

        if (existing) {
          const { error: updErr } = await supabase
            .from("siswa")
            .update({
              nama,
              jenis_kelamin: jenisKelamin,
              tanggal_lahir: tanggalLahir,
              kelas,
              rombel,
              gelombang,
              sesi,
              ruang,
              sekolah,
              password
            })
            .eq("id", existing.id);

          if (updErr) errors.push(`Baris ${i + 1}: ${updErr.message}`);
          else updatedCount++;
        } else {
          const studentId = String(row.student_id || row.id || `SW-${randomCode(6)}`);
          const { error: insErr } = await supabase.from("siswa").insert({
            student_id: studentId,
            nama,
            jenis_kelamin: jenisKelamin,
            tanggal_lahir: tanggalLahir,
            kelas,
            rombel,
            gelombang,
            sesi,
            ruang,
            sekolah,
            username,
            password,
            is_online: false
          });

          if (insErr) errors.push(`Baris ${i + 1}: ${insErr.message}`);
          else insertedCount++;
        }
      }

      return res.status(200).json({
        status: "SUCCESS",
        insertedCount,
        updatedCount,
        errors
      });
    }

    if (action === "updateSiswaSesi") {
      const { studentId, gelombang, sesi, ruang } = req.body || {};
      if (!studentId) {
        return res.status(400).json({ status: "ERROR", error: "studentId wajib diisi." });
      }

      const updateFields = {};
      if (gelombang !== undefined) updateFields.gelombang = String(gelombang);
      if (sesi !== undefined) updateFields.sesi = String(sesi);
      if (ruang !== undefined) updateFields.ruang = String(ruang || "Ruang 1").trim() || "Ruang 1";

      let q = supabase.from("siswa").update(updateFields).eq("student_id", studentId);
      if (!isPusat) q = q.eq("sekolah", admin.sekolah || "");

      const { error } = await q;
      if (error) return res.status(500).json({ status: "ERROR", error: error.message });
      return res.status(200).json({ status: "SUCCESS" });
    }

    if (action === "resetSesiSiswa") {
      if (!isPusat && perms.canResetSiswa === false) {
        return res.status(403).json({ status: "ERROR", error: "Tidak memiliki hak reset sesi." });
      }
      const { studentId } = req.body || {};
      if (!studentId) return res.status(400).json({ status: "ERROR", error: "studentId wajib diisi." });

      let q = supabase.from("siswa").update({ is_online: false }).eq("student_id", studentId);
      if (!isPusat) q = q.eq("sekolah", admin.sekolah || "");

      const { error } = await q;
      if (error) return res.status(500).json({ status: "ERROR", error: error.message });
      return res.status(200).json({ status: "SUCCESS" });
    }

    // 3. BANK SOAL (IMPORT CSV & DAFTAR / PAKET SOAL)
    if (action === "getDaftarSoal") {
      let q = supabase.from("bank_soal").select("*").order("kelas", { ascending: true }).order("nomor_urut", { ascending: true });
      if (!isPusat) {
        q = q.or(`sekolah_owner.eq.PUSAT,sekolah_owner.eq.${admin.sekolah || ""}`);
      }
      const { data, error } = await q;
      if (error) return res.status(500).json({ status: "ERROR", error: error.message });
      return res.status(200).json(data || []);
    }

    if (action === "uploadSoalBatch") {
      if (!isPusat && perms.canUploadSoal === false) {
        return res.status(403).json({ status: "ERROR", error: "Akun tidak memiliki izin upload soal." });
      }

      const body = req.body || {};
      const rows = Array.isArray(body.soalList) ? body.soalList : [];
      if (rows.length === 0) {
        return res.status(400).json({ status: "ERROR", error: "Daftar soal kosong." });
      }

      const ownerDefault = isPusat ? String(body.sekolahOwner || "PUSAT").trim() : String(admin.sekolah || "");
      const records = [];

      rows.forEach((r, idx) => {
        const pertanyaan = String(r.pertanyaan || r.soal || "").trim();
        if (!pertanyaan) return;
        const kelas = String(r.kelas || body.defaultKelas || "").trim();
        const mapel = String(r.mapel || body.defaultMapel || "").trim();
        if (!kelas || !mapel) return;

        records.push({
          nomor_urut: Number(r.nomor_urut || r.no || idx + 1) || idx + 1,
          kelas,
          mapel,
          paket_soal: String(r.paket_soal || r.paket || body.defaultPaket || "PAKET_UTAMA").trim() || "PAKET_UTAMA",
          jenis: String(r.jenis || "PG").trim().toUpperCase(),
          pertanyaan,
          opsi_a: String(r.opsi_a || r.a || "").trim(),
          opsi_b: String(r.opsi_b || r.b || "").trim(),
          opsi_c: String(r.opsi_c || r.c || "").trim(),
          opsi_d: String(r.opsi_d || r.d || "").trim(),
          kunci_jawaban: String(r.kunci_jawaban || r.kunci || "").trim(),
          skor: Number(r.skor || 1) || 1,
          sekolah_owner: ownerDefault,
          status: "AKTIF"
        });
      });

      if (records.length === 0) {
        return res.status(400).json({ status: "ERROR", error: "Tidak ada baris soal valid (pastikan kelas, mapel, dan pertanyaan terisi)." });
      }

      const { error } = await supabase.from("bank_soal").insert(records);
      if (error) return res.status(500).json({ status: "ERROR", error: error.message });

      return res.status(200).json({ status: "SUCCESS", jumlah: records.length });
    }

    if (action === "hapusSoal") {
      if (!isPusat && perms.canUploadSoal === false) {
        return res.status(403).json({ status: "ERROR", error: "Tidak memiliki hak menghapus soal." });
      }
      const { id } = req.body || {};
      if (!id) return res.status(400).json({ status: "ERROR", error: "ID soal wajib diisi." });

      let q = supabase.from("bank_soal").delete().eq("id", id);
      if (!isPusat) q = q.eq("sekolah_owner", admin.sekolah || "");

      const { error } = await q;
      if (error) return res.status(500).json({ status: "ERROR", error: error.message });
      return res.status(200).json({ status: "SUCCESS" });
    }

    // 4. KELOLA JADWAL PUSAT & AKTIVASI TOKEN SEKOLAH
    if (action === "getJadwalPusat") {
      const { data: jadwalList, error } = await supabase
        .from("jadwal_ujian_pusat")
        .select("*")
        .order("mulai_at", { ascending: false });

      if (error) return res.status(500).json({ status: "ERROR", error: error.message });

      const { data: soalBank } = await supabase
        .from("bank_soal")
        .select("kelas, mapel, paket_soal, skor, status");

      const { data: sesiSekolah } = await supabase
        .from("sesi_ujian")
        .select("id, jadwal_id, token, sekolah_target, status, mulai_at, selesai_at");

      const nowMs = Date.now();
      const enriched = (jadwalList || []).map((j) => {
        const matchingSoal = (soalBank || []).filter(
          (s) =>
            String(s.kelas) === String(j.kelas) &&
            String(s.mapel) === String(j.mapel) &&
            String(s.paket_soal || "PAKET_UTAMA") === String(j.paket_soal || "PAKET_UTAMA") &&
            s.status === "AKTIF"
        );
        const dalamJam = isWithinTimeWindow(j.mulai_at, j.selesai_at, nowMs);
        const sedangBerjalan = Boolean(j.aktif_pusat) && dalamJam;

        const sesiTerkait = (sesiSekolah || []).filter((su) => Number(su.jadwal_id) === Number(j.id));
        const sesiSekolahIni = isPusat
          ? sesiTerkait
          : sesiTerkait.filter((su) => su.sekolah_target === admin.sekolah || su.sekolah_target === "PUSAT");

        return {
          ...j,
          jumlahSoal: matchingSoal.length,
          totalSkor: matchingSoal.reduce((acc, item) => acc + Number(item.skor || 0), 0),
          dalamJam,
          sedangBerjalan,
          tokenSekolahAktif: sedangBerjalan
            ? sesiSekolahIni.filter((su) => su.status === "AKTIF").map((su) => ({
                token: su.token,
                sekolahTarget: su.sekolah_target
              }))
            : []
        };
      });

      // Admin sekolah hanya melihat jadwal yang sudah diaktifkan oleh Admin Pusat
      const finalList = isPusat ? enriched : enriched.filter((j) => Boolean(j.aktif_pusat));
      return res.status(200).json(finalList);
    }

    if (action === "simpanJadwalPusat") {
      if (!isPusat) {
        return res.status(403).json({ status: "ERROR", error: "Hanya Admin Pusat yang dapat mengatur jadwal & paket soal ujian." });
      }

      const b = req.body || {};
      const judulSesi = String(b.judulSesi || "").trim();
      const jenisUjian = String(b.jenisUjian || "TKA").trim();
      const kelas = String(b.kelas || "").trim();
      const mapel = String(b.mapel || "").trim();
      const paketSoal = String(b.paketSoal || "PAKET_UTAMA").trim() || "PAKET_UTAMA";
      const gelombang = String(b.gelombang || "1").trim() || "1";
      const sesi = String(b.sesi || "1").trim() || "1";
      const durasi = Number(b.durasi || 60) || 60;
      const mulaiAt = b.mulaiAt ? new Date(b.mulaiAt).toISOString() : null;
      const selesaiAt = b.selesaiAt ? new Date(b.selesaiAt).toISOString() : null;
      const aktifPusat = Boolean(b.aktifPusat);

      if (!judulSesi || !kelas || !mapel || !mulaiAt || !selesaiAt) {
        return res.status(400).json({ status: "ERROR", error: "Judul sesi, kelas, mapel, jam mulai, dan jam selesai wajib diisi." });
      }
      if (new Date(selesaiAt).getTime() <= new Date(mulaiAt).getTime()) {
        return res.status(400).json({ status: "ERROR", error: "Jam selesai harus lebih besar dari jam mulai." });
      }

      const kodeJadwal = `JDW-${randomCode(6)}`;
      const { data: created, error } = await supabase
        .from("jadwal_ujian_pusat")
        .insert({
          kode_jadwal: kodeJadwal,
          judul_sesi: judulSesi,
          jenis_ujian: jenisUjian,
          kelas,
          mapel,
          paket_soal: paketSoal,
          gelombang,
          sesi,
          durasi,
          mulai_at: mulaiAt,
          selesai_at: selesaiAt,
          aktif_pusat: aktifPusat,
          created_by: admin.username
        })
        .select()
        .single();

      if (error) return res.status(500).json({ status: "ERROR", error: error.message });

      return res.status(200).json({ status: "SUCCESS", data: created });
    }

    if (action === "setStatusJadwalPusat") {
      if (!isPusat) {
        return res.status(403).json({ status: "ERROR", error: "Hanya Admin Pusat yang dapat mengaktifkan atau menonaktifkan jadwal." });
      }
      const { id, aktifPusat } = req.body || {};
      if (!id) return res.status(400).json({ status: "ERROR", error: "ID jadwal wajib diisi." });

      const nextAktif = Boolean(aktifPusat);
      const { error } = await supabase
        .from("jadwal_ujian_pusat")
        .update({ aktif_pusat: nextAktif })
        .eq("id", id);

      if (error) return res.status(500).json({ status: "ERROR", error: error.message });

      // Jika dinonaktifkan oleh pusat, otomatis nonaktifkan semua token terkait
      if (!nextAktif) {
        await supabase.from("sesi_ujian").update({ status: "NONAKTIF" }).eq("jadwal_id", id);
      }

      return res.status(200).json({ status: "SUCCESS" });
    }

    if (action === "hapusJadwalPusat") {
      if (!isPusat) {
        return res.status(403).json({ status: "ERROR", error: "Hanya Admin Pusat yang dapat menghapus jadwal." });
      }
      const { id } = req.body || {};
      if (!id) return res.status(400).json({ status: "ERROR", error: "ID jadwal wajib diisi." });

      await supabase.from("sesi_ujian").delete().eq("jadwal_id", id);
      const { error } = await supabase.from("jadwal_ujian_pusat").delete().eq("id", id);
      if (error) return res.status(500).json({ status: "ERROR", error: error.message });

      return res.status(200).json({ status: "SUCCESS" });
    }

    // Admin Sekolah mencentang jadwal yang sudah aktif di Pusat untuk menerbitkan/mengaktifkan token
    if (action === "aktifkanTokenDariJadwal") {
      const { jadwalId, selectedStudentIds, sekolahTarget } = req.body || {};
      if (!jadwalId) return res.status(400).json({ status: "ERROR", error: "jadwalId wajib diisi." });

      const { data: jadwal, error: jErr } = await supabase
        .from("jadwal_ujian_pusat")
        .select("*")
        .eq("id", jadwalId)
        .maybeSingle();

      if (jErr || !jadwal) {
        return res.status(404).json({ status: "ERROR", error: "Jadwal ujian tidak ditemukan." });
      }

      const nowMs = Date.now();
      if (!jadwal.aktif_pusat) {
        return res.status(400).json({ status: "ERROR", error: "Jadwal ini belum diaktifkan oleh Admin Pusat. Token tidak dapat dimunculkan." });
      }
      if (!isWithinTimeWindow(jadwal.mulai_at, jadwal.selesai_at, nowMs)) {
        return res.status(400).json({ status: "ERROR", error: "Di luar rentang jam aktif ujian. Token tidak aktif." });
      }

      const targetSekolah = isPusat ? String(sekolahTarget || "PUSAT").trim() || "PUSAT" : String(admin.sekolah || "").trim();
      const studentIds = Array.isArray(selectedStudentIds) ? selectedStudentIds.filter(Boolean) : [];

      if (studentIds.length === 0) {
        return res.status(400).json({ status: "ERROR", error: "Centang minimal 1 peserta ujian." });
      }

      const tokenKode = randomCode(6);
      const { data: sesiRow, error: sErr } = await supabase
        .from("sesi_ujian")
        .insert({
          jadwal_id: jadwal.id,
          token: tokenKode,
          jenis_ujian: jadwal.jenis_ujian,
          kelas: jadwal.kelas,
          mapel: jadwal.mapel,
          paket_soal: jadwal.paket_soal,
          gelombang: jadwal.gelombang,
          sesi: jadwal.sesi,
          durasi: jadwal.durasi,
          mulai_at: jadwal.mulai_at,
          selesai_at: jadwal.selesai_at,
          sekolah_target: targetSekolah,
          diaktifkan_oleh: admin.username,
          status: "AKTIF"
        })
        .select()
        .single();

      if (sErr) return res.status(500).json({ status: "ERROR", error: sErr.message });

      const pesertaRows = studentIds.map((sid) => ({
        sesi_ujian_id: sesiRow.id,
        token: tokenKode,
        student_id: String(sid)
      }));

      const { error: pErr } = await supabase.from("sesi_ujian_peserta").insert(pesertaRows);
      if (pErr) return res.status(500).json({ status: "ERROR", error: pErr.message });

      return res.status(200).json({
        status: "SUCCESS",
        token: tokenKode,
        jumlahPeserta: pesertaRows.length,
        jadwal
      });
    }

    if (action === "getRiwayatUjian") {
      const { data: sesiList, error } = await supabase
        .from("sesi_ujian")
        .select("*")
        .order("created_at", { ascending: false });

      if (error) return res.status(500).json({ status: "ERROR", error: error.message });

      const { data: jadwalList } = await supabase.from("jadwal_ujian_pusat").select("id, aktif_pusat, mulai_at, selesai_at");
      const jadwalMap = new Map((jadwalList || []).map((j) => [Number(j.id), j]));

      const { data: pesertaLinks } = await supabase.from("sesi_ujian_peserta").select("token, student_id");
      const countByToken = new Map();
      (pesertaLinks || []).forEach((pl) => {
        countByToken.set(pl.token, (countByToken.get(pl.token) || 0) + 1);
      });

      const nowMs = Date.now();
      const filtered = (sesiList || []).filter((su) => {
        if (!isPusat && su.sekolah_target !== admin.sekolah && su.sekolah_target !== "PUSAT") {
          return false;
        }
        const parent = jadwalMap.get(Number(su.jadwal_id));
        if (parent && (!parent.aktif_pusat || !isWithinTimeWindow(parent.mulai_at, parent.selesai_at, nowMs))) {
          return false;
        }
        return isWithinTimeWindow(su.mulai_at, su.selesai_at, nowMs) && su.status === "AKTIF";
      });

      const out = filtered.map((su) => ({
        token: su.token,
        jenisUjian: su.jenis_ujian,
        kelas: su.kelas,
        mapel: su.mapel,
        paketSoal: su.paket_soal || "PAKET_UTAMA",
        gelombang: su.gelombang,
        sesi: su.sesi,
        durasi: su.durasi,
        sekolahTarget: su.sekolah_target,
        jumlahPeserta: countByToken.get(su.token) || 0,
        status: su.status
      }));

      return res.status(200).json(out);
    }

    if (action === "getPesertaByToken") {
      const token = String(req.query.token || "").trim();
      if (!token) return res.status(400).json({ status: "ERROR", error: "Token wajib diisi." });

      const { data: links } = await supabase.from("sesi_ujian_peserta").select("student_id").eq("token", token);
      const ids = (links || []).map((l) => l.student_id);
      if (ids.length === 0) return res.status(200).json([]);

      let q = supabase
        .from("siswa")
        .select("student_id, nama, jenis_kelamin, kelas, sekolah, gelombang, sesi, ruang")
        .in("student_id", ids);

      if (!isPusat) q = q.eq("sekolah", admin.sekolah || "");

      const { data: siswaRows } = await q;
      const mapped = (siswaRows || []).map((s) => ({
        studentId: s.student_id,
        nama: s.nama,
        jenisKelamin: s.jenis_kelamin || "-",
        kelas: s.kelas,
        sekolah: s.sekolah,
        gelombang: s.gelombang || "1",
        sesi: s.sesi || "1",
        ruang: s.ruang || "Ruang 1"
      }));

      return res.status(200).json(mapped);
    }

    if (action === "setUjianStatus") {
      const { token, status } = req.body || {};
      if (!token || !status) return res.status(400).json({ status: "ERROR", error: "Token dan status wajib diisi." });

      let q = supabase.from("sesi_ujian").update({ status: String(status) }).eq("token", token);
      if (!isPusat) q = q.eq("sekolah_target", admin.sekolah || "");

      const { error } = await q;
      if (error) return res.status(500).json({ status: "ERROR", error: error.message });
      return res.status(200).json({ status: "SUCCESS" });
    }

    if (action === "hapusUjian") {
      const { token } = req.body || {};
      if (!token) return res.status(400).json({ status: "ERROR", error: "Token wajib diisi." });

      await supabase.from("sesi_ujian_peserta").delete().eq("token", token);
      let q = supabase.from("sesi_ujian").delete().eq("token", token);
      if (!isPusat) q = q.eq("sekolah_target", admin.sekolah || "");

      const { error } = await q;
      if (error) return res.status(500).json({ status: "ERROR", error: error.message });
      return res.status(200).json({ status: "SUCCESS" });
    }

    // 5. REKAP HASIL UJIAN
    if (action === "getRekapHasil") {
      let q = supabase.from("hasil_ujian").select("*").order("waktu_selesai", { ascending: false });
      if (!isPusat) q = q.eq("sekolah", admin.sekolah || "");

      const { data, error } = await q;
      if (error) return res.status(500).json({ status: "ERROR", error: error.message });

      const mapped = (data || []).map((h) => ({
        waktu: h.waktu_selesai ? new Date(h.waktu_selesai).toLocaleString("id-ID") : "-",
        sekolah: h.sekolah,
        nama: h.nama,
        kelas: h.kelas,
        mapel: h.mapel,
        pg: h.pg ?? 0,
        uraian: h.uraian ?? 0,
        total: h.total ?? 0
      }));

      return res.status(200).json(mapped);
    }

    // 6. MANAJEMEN ADMIN SEKOLAH (KHUSUS ADMIN PUSAT - IMPORT / EXPORT CSV)
    if (action === "getAdminUsers") {
      if (!isPusat) return res.status(403).json({ status: "ERROR", error: "Akses khusus Admin Pusat." });
      const { data, error } = await supabase
        .from("admin_users")
        .select("id, username, nama_admin, role, sekolah, can_upload_soal, can_manage_siswa, can_reset_siswa, can_export_nilai")
        .order("id", { ascending: true });

      if (error) return res.status(500).json({ status: "ERROR", error: error.message });
      return res.status(200).json(data || []);
    }

    if (action === "importAdminUsersBatch") {
      if (!isPusat) return res.status(403).json({ status: "ERROR", error: "Akses khusus Admin Pusat." });
      const rows = Array.isArray(req.body?.admins) ? req.body.admins : [];
      if (rows.length === 0) return res.status(400).json({ status: "ERROR", error: "Data CSV akun admin kosong." });

      let inserted = 0;
      let updated = 0;
      const errors = [];

      for (let i = 0; i < rows.length; i++) {
        const r = rows[i] || {};
        const username = String(r.username || "").trim();
        const role = String(r.role || "SEKOLAH").trim().toUpperCase() === "PUSAT" ? "PUSAT" : "SEKOLAH";
        const sekolah = role === "PUSAT" ? "" : String(r.sekolah || "").trim();
        const namaAdmin = String(r.nama_admin || r.nama || username).trim();
        const password = String(r.password || "").trim();

        if (!username) {
          errors.push(`Baris ${i + 1}: username wajib diisi.`);
          continue;
        }
        if (role === "SEKOLAH" && !sekolah) {
          errors.push(`Baris ${i + 1}: sekolah wajib diisi untuk role SEKOLAH.`);
          continue;
        }

        const permsPayload = {
          nama_admin: namaAdmin,
          role,
          sekolah,
          can_upload_soal: parseBoolean(r.can_upload_soal, false),
          can_manage_siswa: parseBoolean(r.can_manage_siswa, true),
          can_reset_siswa: parseBoolean(r.can_reset_siswa, true),
          can_export_nilai: parseBoolean(r.can_export_nilai, true)
        };

        const { data: existing } = await supabase
          .from("admin_users")
          .select("id")
          .eq("username", username)
          .maybeSingle();

        if (existing) {
          const updateObj = { ...permsPayload };
          if (password) updateObj.password = password;
          const { error: uErr } = await supabase.from("admin_users").update(updateObj).eq("id", existing.id);
          if (uErr) errors.push(`Baris ${i + 1}: ${uErr.message}`);
          else updated++;
        } else {
          const { error: iErr } = await supabase.from("admin_users").insert({
            username,
            password: password || "admin123",
            ...permsPayload
          });
          if (iErr) errors.push(`Baris ${i + 1}: ${iErr.message}`);
          else inserted++;
        }
      }

      return res.status(200).json({ status: "SUCCESS", inserted, updated, errors });
    }

    if (action === "deleteAdminUser") {
      if (!isPusat) return res.status(403).json({ status: "ERROR", error: "Akses khusus Admin Pusat." });
      const { id } = req.body || {};
      if (!id) return res.status(400).json({ status: "ERROR", error: "ID admin wajib diisi." });

      const { error } = await supabase.from("admin_users").delete().eq("id", id);
      if (error) return res.status(500).json({ status: "ERROR", error: error.message });
      return res.status(200).json({ status: "SUCCESS" });
    }

    return res.status(400).json({ status: "ERROR", error: "Action tidak dikenali." });
  } catch (err) {
    return res.status(500).json({ status: "ERROR", error: err.message || "Terjadi kesalahan server." });
  }
}