import { createClient } from "@supabase/supabase-js";
import bcrypt from "bcryptjs";
import { verifyToken, getBearerOrHeaderToken } from "./_authHelper.js";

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

function randomCode(len = 6) {
  const chars = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  let out = "";
  for (let i = 0; i < len; i++) {
    out += chars.charAt(Math.floor(Math.random() * chars.length));
  }
  return out;
}

function generateAutoPassword() {
  const sixDigits = Math.floor(100000 + Math.random() * 900000);
  return `${sixDigits}*`;
}

function deriveSchoolCode(sekolahName, explicitIdSekolah) {
  const cleanExplicit = String(explicitIdSekolah || "").replace(/[^A-Za-z0-9]/g, "").toUpperCase();
  if (cleanExplicit) return cleanExplicit;

  const raw = String(sekolahName || "").trim().toUpperCase();
  if (!raw) return "01";

  const digits = raw.replace(/\D/g, "");
  let hash = 0;
  for (let i = 0; i < raw.length; i++) {
    hash = (hash * 31 + raw.charCodeAt(i)) % 90 + 10;
  }
  const suffixNum = digits ? digits.padStart(2, "0") : "01";
  return `${hash}${suffixNum}`;
}

function sanitizeClassCode(kelas) {
  const k = String(kelas || "").trim().toUpperCase().replace(/[^A-Z0-9]/g, "");
  return k || "0";
}

function parseDateMs(val) {
  if (!val) return NaN;
  const s = String(val).trim();
  if (/^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}(:\d{2}(\.\d+)?)?$/.test(s)) {
    const isoWib = s.replace(" ", "T") + "+07:00";
    return new Date(isoWib).getTime();
  }
  return new Date(s).getTime();
}

function isWithinTimeWindow(mulaiAt, selesaiAt, nowMs = Date.now()) {
  const startMs = mulaiAt ? parseDateMs(mulaiAt) : -Infinity;
  const endMs = selesaiAt ? parseDateMs(selesaiAt) : Infinity;
  if (Number.isNaN(startMs) || Number.isNaN(endMs)) return false;
  return nowMs >= startMs && nowMs <= endMs;
}

function isSameSchool(rowSekolah, filterSekolah) {
  const a = String(rowSekolah || "").trim().toLowerCase().replace(/\s+/g, " ");
  const b = String(filterSekolah || "").trim().toLowerCase().replace(/\s+/g, " ");
  if (!b) return true;
  if (!a) return false;
  return a === b || a.includes(b) || b.includes(a);
}

function normalizeJenisUjian(val, fallback = "TKA") {
  const s = String(val || "").trim().toUpperCase();
  if (s === "SAS") return "SAS";
  if (s === "TKA") return "TKA";
  return fallback;
}

function canManageBankSoalRow(row, scope) {
  if (!row || !scope || !scope.isAdmin) return false;
  if (scope.isPusat) return true;
  const owner = String(row.sekolah_owner || "").trim();
  if (!owner || owner.toUpperCase() === "PUSAT") return false;
  return isSameSchool(owner, scope.sekolah);
}

function resolveScopeFromPayload(payload) {
  const rawRole = String(payload?.role || "").trim().toUpperCase();
  const role = rawRole === "PUSAT" ? "PUSAT" : (rawRole === "SISWA" ? "SISWA" : "SEKOLAH");
  const sekolah = String(payload?.sekolah || "").trim();
  const npsn = String(payload?.npsn || "").trim();
  const username = String(payload?.username || "user").trim();
  const canUploadSoal = parseBoolean(payload?.can_upload_soal, role === "PUSAT");
  const canManageSiswa = parseBoolean(payload?.can_manage_siswa, true);
  const canResetSiswa = parseBoolean(payload?.can_reset_siswa, true);
  const canExportNilai = parseBoolean(payload?.can_export_nilai, true);

  return {
    isPusat: role === "PUSAT",
    isSiswa: role === "SISWA",
    isAdmin: role === "PUSAT" || role === "SEKOLAH",
    role,
    sekolah,
    npsn,
    username,
    perms: { canUploadSoal, canManageSiswa, canResetSiswa, canExportNilai }
  };
}

function extractQuestionImageUrl(row) {
  if (!row || typeof row !== "object") return "";
  const candidates = [
    row.gambar_url,
    row.image_url,
    row.url_gambar,
    row.gambar,
    row.image,
    row.foto
  ];
  for (const c of candidates) {
    const val = String(c || "").trim();
    if (val) return val;
  }
  return "";
}

async function getAssignedStudentIdsForJadwal(supabase, jadwal, targetSekolah, isPusat) {
  const kodeJadwal = String(jadwal?.kode_jadwal || `JDW-${jadwal?.id || ""}`).trim();
  const gelJadwal = String(jadwal?.gelombang || "").trim();
  const sesiJadwal = String(jadwal?.sesi || "").trim();

  let gq = supabase.from("kelompok_tes").select("id, kelas, sekolah, keterangan");
  if (!isPusat && targetSekolah && targetSekolah !== "PUSAT") {
    gq = gq.eq("sekolah", targetSekolah);
  }
  const { data: groups } = await gq;

  const matchedGroupIds = (groups || [])
    .filter((g) => {
      const parts = String(g.keterangan || "").split("::");
      const kodeGrp = String(parts[0] || "").trim();
      const gelGrp = String(parts[1] || "").trim();
      const klpGrp = String(g.kelas || "").trim();
      if (kodeJadwal && kodeGrp && kodeGrp !== kodeJadwal) return false;
      if (gelJadwal && gelGrp && gelGrp !== gelJadwal) return false;
      if (sesiJadwal && klpGrp && klpGrp !== sesiJadwal) return false;
      return true;
    })
    .map((g) => Number(g.id));

  if (matchedGroupIds.length === 0) return [];

  const { data: members } = await supabase
    .from("kelompok_tes_peserta")
    .select("student_id")
    .in("kelompok_id", matchedGroupIds);

  return [...new Set((members || []).map((m) => String(m.student_id)).filter(Boolean))];
}

async function syncExpiredSchedules() {
  if (!supabase) return;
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

async function getCompletedMapelSiswa({ studentId, username, nama, kelas, sekolah }) {
  if (!supabase) return [];
  const { data: rows, error } = await supabase.from("hasil_ujian").select("*");
  if (error || !Array.isArray(rows)) return [];

  const sidClean = String(studentId || "").trim().toLowerCase();
  const usrClean = String(username || "").trim().toLowerCase();
  const namaClean = String(nama || "").trim().toLowerCase();
  const klsClean = String(kelas || "").trim().toLowerCase();
  const sekClean = String(sekolah || "").trim().toLowerCase();

  const completed = new Set();

  rows.forEach((r) => {
    const rSid = String(r.student_id || "").trim().toLowerCase();
    const rUsr = String(r.username || "").trim().toLowerCase();
    const rNama = String(r.nama || "").trim().toLowerCase();
    const rKls = String(r.kelas || "").trim().toLowerCase();
    const rSek = String(r.sekolah || "").trim().toLowerCase();

    const matchStudent =
      (sidClean && rSid && sidClean === rSid) ||
      (usrClean && rUsr && usrClean === rUsr) ||
      (namaClean && rNama && namaClean === rNama && (!klsClean || !rKls || klsClean === rKls) && (!sekClean || !rSek || isSameSchool(rSek, sekClean)));

    if (matchStudent && r.mapel) {
      completed.add(String(r.mapel).trim().toLowerCase());
    }
  });

  return [...completed];
}

function getStudentStatusInfo(siswaRow, hasilRows) {
  const sid = String(siswaRow.student_id || "").trim().toLowerCase();
  const usr = String(siswaRow.username || "").trim().toLowerCase();
  const nama = String(siswaRow.nama || "").trim().toLowerCase();
  const kls = String(siswaRow.kelas || "").trim().toLowerCase();
  const sek = String(siswaRow.sekolah || "").trim().toLowerCase();

  const selesaiMapel = [];
  (hasilRows || []).forEach((h) => {
    const hSid = String(h.student_id || "").trim().toLowerCase();
    const hUsr = String(h.username || "").trim().toLowerCase();
    const hNama = String(h.nama || "").trim().toLowerCase();
    const hKls = String(h.kelas || "").trim().toLowerCase();
    const hSek = String(h.sekolah || "").trim().toLowerCase();

    const cocok =
      (sid && hSid && sid === hSid) ||
      (usr && hUsr && usr === hUsr) ||
      (nama && hNama && nama === hNama && (!kls || !hKls || kls === hKls) && (!sek || !hSek || isSameSchool(hSek, sek)));

    if (cocok && h.mapel && !selesaiMapel.includes(h.mapel)) {
      selesaiMapel.push(h.mapel);
    }
  });

  if (Boolean(siswaRow.is_online)) {
    return {
      statusKerja: "SEDANG MENGERJAKAN",
      selesaiMapel,
      keteranganStatus: selesaiMapel.length > 0
        ? `Sedang mengerjakan (Selesai: ${selesaiMapel.join(", ")})`
        : "Sedang mengerjakan ujian"
    };
  }

  if (selesaiMapel.length > 0) {
    return {
      statusKerja: "SELESAI MENGERJAKAN",
      selesaiMapel,
      keteranganStatus: `Selesai mengerjakan: ${selesaiMapel.join(", ")}`
    };
  }

  return {
    statusKerja: "IDLE",
    selesaiMapel: [],
    keteranganStatus: "Belum mulai / Idle"
  };
}

export default async function handler(req, res) {
  if (req.method === "OPTIONS") {
    return res.status(200).end();
  }

  if (!supabaseUrl || !supabaseKey || !supabase) {
    return res.status(500).json({ status: "ERROR", error: "Konfigurasi Supabase belum lengkap." });
  }

  const token = getBearerOrHeaderToken(req);
  const tokenPayload = verifyToken(token);
  if (!tokenPayload) {
    return res.status(401).json({ status: "ERROR", error: "Sesi tidak valid atau telah berakhir. Silakan login ulang." });
  }

  const scope = resolveScopeFromPayload(tokenPayload);
  const { isPusat, sekolah: adminSekolah, username: adminUser, perms } = scope;
  const action = req.query.action || (req.body && req.body.action) || "";

  const skipSyncActions = new Set(["getAllSiswa", "getKelompokTes", "getDaftarSoal", "getMapelBankSoal", "getRekapHasil", "getAdminUsers"]);
  if (!skipSyncActions.has(action)) {
    await syncExpiredSchedules();
  }

  try {
    if (action === "getMapelBankSoal") {
      if (!scope.isAdmin) return res.status(403).json({ status: "ERROR", error: "Akses khusus Admin." });
      if (!isPusat) {
        return res.status(403).json({ status: "ERROR", error: "Akses khusus Admin Pusat." });
      }
      const kelasParam = String(req.query.kelas || "").trim();

      const { data: allSoal, error } = await supabase
        .from("bank_soal")
        .select("kelas, mapel, status")
        .eq("status", "AKTIF");

      if (error) {
        return res.status(500).json({ status: "ERROR", error: error.message });
      }

      const rows = Array.isArray(allSoal) ? allSoal : [];
      const byKelas = kelasParam
        ? rows.filter((r) => String(r.kelas || "").trim() === kelasParam)
        : rows;

      const mapelKelas = [...new Set(byKelas.map((r) => String(r.mapel || "").trim()).filter(Boolean))]
        .sort((a, b) => a.localeCompare(b, "id"));

      const mapelSemua = [...new Set(rows.map((r) => String(r.mapel || "").trim()).filter(Boolean))]
        .sort((a, b) => a.localeCompare(b, "id"));

      return res.status(200).json({
        status: "SUCCESS",
        kelas: kelasParam,
        mapel: mapelKelas.length > 0 ? mapelKelas : mapelSemua,
        mapelByKelas: mapelKelas,
        mapelAll: mapelSemua
      });
    }

    if (action === "getActiveMapel") {
      const kelasSiswa = String(req.query.kelas || "").trim().toLowerCase();
      const sekolahSiswa = String(req.query.sekolah || "").trim().toLowerCase();
      const studentId = String(req.query.studentId || "").trim();
      const username = String(req.query.username || "").trim();
      const nama = String(req.query.nama || "").trim();
      const nowMs = Date.now();

      const completedLower = await getCompletedMapelSiswa({
        studentId,
        username,
        nama,
        kelas: kelasSiswa,
        sekolah: sekolahSiswa
      });
      const completedSet = new Set(completedLower);

      const { data: sesiRows } = await supabase.from("sesi_ujian").select("*");
      const { data: jadwalRows } = await supabase.from("jadwal_ujian_pusat").select("*");
      const jadwalMap = new Map((jadwalRows || []).map((j) => [Number(j.id), j]));

      let resolvedSid = studentId;
      if (!resolvedSid && username) {
        const { data: sRow } = await supabase.from("siswa").select("student_id").eq("username", username).maybeSingle();
        if (sRow?.student_id) resolvedSid = String(sRow.student_id).trim();
      }

      const { data: sesiPesertaRows } = resolvedSid
        ? await supabase.from("sesi_ujian_peserta").select("token").eq("student_id", resolvedSid)
        : { data: [] };
      const allowedTokenSet = new Set((sesiPesertaRows || []).map((r) => String(r.token || "").trim().toUpperCase()));

      const mapelSet = new Set();

      (sesiRows || []).forEach((su) => {
        if (String(su.status || "").toUpperCase() !== "AKTIF") return;
        const tokUpper = String(su.token || "").trim().toUpperCase();
        if (!allowedTokenSet.has(tokUpper)) return;

        const parent = jadwalMap.get(Number(su.jadwal_id));
        if (!parent || !parent.aktif_pusat || !isWithinTimeWindow(parent.mulai_at, parent.selesai_at, nowMs)) {
          return;
        }
        if (!isWithinTimeWindow(su.mulai_at, su.selesai_at, nowMs)) return;

        const cocokKelas = !kelasSiswa || String(su.kelas || "").trim().toLowerCase() === kelasSiswa;
        const targetSek = String(su.sekolah_target || "").trim().toLowerCase();
        const cocokSekolah =
          !sekolahSiswa ||
          !targetSek ||
          targetSek === "pusat" ||
          targetSek === sekolahSiswa ||
          targetSek.includes(sekolahSiswa) ||
          sekolahSiswa.includes(targetSek);

        const mapelClean = String(su.mapel || "").trim();
        if (cocokKelas && cocokSekolah && mapelClean && !completedSet.has(mapelClean.toLowerCase())) {
          mapelSet.add(mapelClean);
        }
      });

      return res.status(200).json([...mapelSet]);
    }

    if (action === "checkToken") {
      const body = req.body || {};
      const tokenInput = String(body.token || "").trim().toUpperCase();
      const mapelInput = String(body.mapel || "").trim();
      const kelasInput = String(body.kelas || "").trim();
      const sekolahInput = String(body.sekolah || "").trim();
      const usernameInput = String(body.username || "").trim();
      const studentIdInput = String(body.studentId || "").trim();
      const nowMs = Date.now();

      if (!tokenInput || !mapelInput) {
        return res.status(400).json({ status: "ERROR", data: "Token dan mata pelajaran wajib diisi." });
      }

      const { data: sesiMatch, error: sErr } = await supabase
        .from("sesi_ujian")
        .select("*")
        .ilike("token", tokenInput)
        .eq("status", "AKTIF")
        .order("id", { ascending: false })
        .limit(1)
        .maybeSingle();

      if (sErr || !sesiMatch) {
        return res.status(200).json({ status: "ERROR", data: "Token tidak valid atau belum diaktifkan." });
      }

      if (String(sesiMatch.mapel || "").trim().toLowerCase() !== mapelInput.toLowerCase()) {
        return res.status(200).json({ status: "ERROR", data: `Token ini untuk mata pelajaran ${sesiMatch.mapel}, bukan ${mapelInput}.` });
      }

      if (!isWithinTimeWindow(sesiMatch.mulai_at, sesiMatch.selesai_at, nowMs)) {
        return res.status(200).json({ status: "ERROR", data: "Di luar rentang waktu aktif ujian." });
      }

      if (sesiMatch.jadwal_id) {
        const { data: parentJadwal } = await supabase
          .from("jadwal_ujian_pusat")
          .select("aktif_pusat, mulai_at, selesai_at")
          .eq("id", sesiMatch.jadwal_id)
          .maybeSingle();

        if (!parentJadwal || !parentJadwal.aktif_pusat || !isWithinTimeWindow(parentJadwal.mulai_at, parentJadwal.selesai_at, nowMs)) {
          return res.status(200).json({ status: "ERROR", data: "Jadwal pusat untuk token ini sedang tidak aktif atau sudah habis." });
        }
      }

      let siswaRow = null;
      if (usernameInput) {
        const { data } = await supabase.from("siswa").select("*").eq("username", usernameInput).maybeSingle();
        siswaRow = data;
      } else if (studentIdInput) {
        const { data } = await supabase.from("siswa").select("*").eq("student_id", studentIdInput).maybeSingle();
        siswaRow = data;
      }

      const finalStudentId = siswaRow?.student_id || studentIdInput || "";
      const finalNama = siswaRow?.nama || usernameInput || "Peserta";
      const finalKelas = siswaRow?.kelas || kelasInput || sesiMatch.kelas || "";
      const finalSekolah = siswaRow?.sekolah || sekolahInput || sesiMatch.sekolah_target || "";

      const completedMapel = await getCompletedMapelSiswa({
        studentId: finalStudentId,
        username: siswaRow?.username || usernameInput,
        nama: finalNama,
        kelas: finalKelas,
        sekolah: finalSekolah
      });
      if (completedMapel.includes(mapelInput.toLowerCase())) {
        return res.status(200).json({
          status: "ERROR",
          data: `Mata pelajaran ${mapelInput} sudah selesai dikerjakan dan tidak dapat dibuka kembali.`
        });
      }

      if (siswaRow && Boolean(siswaRow.is_online)) {
        return res.status(200).json({
          status: "ERROR",
          code: "ALREADY_ONLINE",
          data: "Akun sedang aktif mengerjakan di perangkat lain. Jika terjadi error/terputus, minta Admin mereset sesi terlebih dahulu."
        });
      }

      if (!finalStudentId) {
        return res.status(200).json({ status: "ERROR", data: "Identitas peserta tidak ditemukan." });
      }

      const { data: pesertaList } = await supabase
        .from("sesi_ujian_peserta")
        .select("student_id")
        .eq("token", sesiMatch.token);

      const terdaftar = Array.isArray(pesertaList) &&
        pesertaList.some((p) => String(p.student_id) === String(finalStudentId));

      if (!terdaftar) {
        return res.status(200).json({
          status: "ERROR",
          data: "Status Anda masih Non Active atau belum di-assign pada Kelompok Tes untuk sesi/token ini."
        });
      }

      const updateSiswaPayload = { is_online: true };
      if (body.jenisKelamin) updateSiswaPayload.jenis_kelamin = String(body.jenisKelamin).trim();
      if (body.tanggalLahir) updateSiswaPayload.tanggal_lahir = String(body.tanggalLahir).trim();
      if (finalStudentId) {
        await supabase.from("siswa").update(updateSiswaPayload).eq("student_id", finalStudentId);
      }

      return res.status(200).json({
        status: "SUCCESS",
        data: {
          token: sesiMatch.token,
          studentId: finalStudentId,
          username: siswaRow?.username || usernameInput || "",
          nama: finalNama,
          kelas: finalKelas,
          sekolah: finalSekolah,
          jenisUjian: sesiMatch.jenis_ujian || "TKA",
          mapel: sesiMatch.mapel,
          paketSoal: sesiMatch.paket_soal || "PAKET_UTAMA",
          gelombang: sesiMatch.gelombang || "1",
          sesi: sesiMatch.sesi || "1",
          durasi: sesiMatch.durasi || 60,
          mulaiAt: sesiMatch.mulai_at,
          selesaiAt: sesiMatch.selesai_at
        }
      });
    }

    if (action === "getSoalUjian") {
      const kelasRaw = String(req.query.kelas || "").trim();
      const mapelParam = String(req.query.mapel || "").trim();
      const paketParam = String(req.query.paketSoal || "").trim();
      const kelasAngka = kelasRaw.replace(/[^0-9]/g, "");

      let q = supabase
        .from("bank_soal")
        .select("*")
        .order("nomor_urut", { ascending: true });

      if (mapelParam) q = q.ilike("mapel", mapelParam);

      let { data, error } = await q;
      if (error) return res.status(500).json({ status: "ERROR", error: error.message });

      let rows = (data || []).filter((row) => {
        const st = String(row.status || "AKTIF").trim().toUpperCase();
        return st === "" || st === "AKTIF";
      });

      if (kelasRaw) {
        const byKelas = rows.filter((row) => {
          const rk = String(row.kelas || "").trim();
          const rkAngka = rk.replace(/[^0-9]/g, "");
          return rk.toLowerCase() === kelasRaw.toLowerCase() || (kelasAngka && rkAngka === kelasAngka);
        });
        if (byKelas.length > 0) rows = byKelas;
      }

      if (paketParam) {
        const byPaket = rows.filter(
          (row) => String(row.paket_soal || paketParam).trim().toLowerCase() === paketParam.toLowerCase()
        );
        if (byPaket.length > 0) rows = byPaket;
      }

      rows.sort((a, b) => {
        const na = Number(a.nomor_urut ?? a.nomor ?? 999999);
        const nb = Number(b.nomor_urut ?? b.nomor ?? 999999);
        if (na !== nb) return na - nb;
        return String(a.id || "").localeCompare(String(b.id || ""), undefined, { numeric: true });
      });

      const normalized = rows.map((row, i) => ({
        ...row,
        nomor_urut: Number(row.nomor_urut ?? row.nomor ?? (i + 1)) || (i + 1),
        gambar_url: extractQuestionImageUrl(row)
      }));

      return res.status(200).json(normalized);
    }

    if (action === "getProgresUjian") {
      const studentId = String(req.query.studentId || "").trim();
      const username = String(req.query.username || "").trim();
      const mapel = String(req.query.mapel || "").trim();
      const paketSoal = String(req.query.paketSoal || "PAKET_UTAMA").trim() || "PAKET_UTAMA";
      const userKey = (studentId || username).toLowerCase();

      if (!userKey || !mapel) {
        return res.status(200).json({ status: "EMPTY", data: null });
      }

      const sessionKey = `${userKey}__${mapel.toLowerCase()}__${paketSoal.toLowerCase()}`;
      const { data: prog } = await supabase
        .from("progres_ujian_siswa")
        .select("*")
        .eq("session_key", sessionKey)
        .maybeSingle();

      return res.status(200).json({ status: prog ? "SUCCESS" : "EMPTY", data: prog || null });
    }

    if (action === "simpanProgresUjian") {
      const b = req.body || {};
      const studentId = String(b.studentId || "").trim();
      const username = String(b.username || "").trim();
      const mapel = String(b.mapel || "").trim();
      const paketSoal = String(b.paketSoal || "PAKET_UTAMA").trim() || "PAKET_UTAMA";
      const userKey = (studentId || username).toLowerCase();

      if (!userKey || !mapel) {
        return res.status(200).json({ status: "SKIPPED" });
      }

      const sessionKey = `${userKey}__${mapel.toLowerCase()}__${paketSoal.toLowerCase()}`;
      const payload = {
        session_key: sessionKey,
        student_id: studentId || null,
        username: username || null,
        nama: String(b.nama || username || "Peserta").trim(),
        kelas: String(b.kelas || "").trim(),
        sekolah: String(b.sekolah || "-").trim(),
        mapel,
        paket_soal: paketSoal,
        token: String(b.token || "").trim() || null,
        jawaban: b.jawaban && typeof b.jawaban === "object" ? b.jawaban : {},
        ragu: Array.isArray(b.ragu) ? b.ragu : [],
        current_index: Math.max(0, Number(b.currentIndex || 0)),
        sisa_detik: Math.max(0, Number(b.sisaDetik || 0)),
        durasi_menit: Math.max(1, Number(b.durasi || 60)),
        updated_at: new Date().toISOString()
      };

      const { error } = await supabase
        .from("progres_ujian_siswa")
        .upsert(payload, { onConflict: "session_key" });

      if (error) return res.status(500).json({ status: "ERROR", error: error.message });
      return res.status(200).json({ status: "SUCCESS" });
    }

    if (action === "simpanHasilUjian") {
      const b = req.body || {};
      const jawaban = b.jawaban && typeof b.jawaban === "object" ? b.jawaban : {};
      const kelas = String(b.kelas || "").trim();
      const mapel = String(b.mapel || "").trim();
      const paketSoal = String(b.paketSoal || "").trim();

      let soalQuery = supabase.from("bank_soal").select("id, jenis, kunci_jawaban, skor");
      if (kelas) soalQuery = soalQuery.eq("kelas", kelas);
      if (mapel) soalQuery = soalQuery.ilike("mapel", mapel);
      if (paketSoal) soalQuery = soalQuery.eq("paket_soal", paketSoal);

      let { data: bankRows } = await soalQuery;
      if ((!bankRows || bankRows.length === 0) && kelas && mapel) {
        const fallbackBank = await supabase
          .from("bank_soal")
          .select("id, jenis, kunci_jawaban, skor")
          .eq("kelas", kelas)
          .ilike("mapel", mapel);
        bankRows = fallbackBank.data || [];
      }

      let pgScore = 0;
      let uraianScore = 0;

      (bankRows || []).forEach((s) => {
        const jenis = String(s.jenis || "PG").toUpperCase();
        const kunciRaw = String(s.kunci_jawaban || "").trim();
        const bobot = Number(s.skor || 1) || 1;
        const ans = jawaban[s.id];

        if (jenis === "PG" && kunciRaw && ans !== undefined && ans !== null) {
          if (String(ans).trim().toUpperCase() === kunciRaw.toUpperCase()) {
            pgScore += bobot;
          }
        } else if (jenis.includes("KATEGORI") || jenis.includes("MATRIKS") || jenis.includes("BENAR_SALAH")) {
          const kodeHuruf = ["A", "B", "C", "D", "E"];
          const expectedMap = {};
          const parts = kunciRaw.split(/[,;|]+/).map(x => x.trim()).filter(Boolean);
          parts.forEach((part, idx) => {
            if (part.includes(":")) {
              const [k, v] = part.split(":");
              if (k && v) expectedMap[k.trim().toUpperCase()] = v.trim().toUpperCase();
            } else if (kodeHuruf[idx]) {
              expectedMap[kodeHuruf[idx]] = part.toUpperCase();
            }
          });
          const keys = Object.keys(expectedMap);
          if (keys.length > 0 && ans && typeof ans === "object" && !Array.isArray(ans)) {
            const allMatch = keys.every(
              (k) => String(ans[k] || "").trim().toUpperCase() === expectedMap[k]
            );
            if (allMatch) {
              pgScore += bobot;
            }
          }
        } else if ((jenis.includes("KOMPLEKS") || jenis.includes("CHECKBOX") || jenis.includes("PGK")) && kunciRaw && Array.isArray(ans)) {
          const expected = kunciRaw.split(/[,;|]+/).map(x => x.trim().toUpperCase()).filter(Boolean).sort();
          const actual = [...new Set(ans.map(x => String(x).trim().toUpperCase()))].sort();
          if (expected.length > 0 && expected.length === actual.length && expected.every((v, idx) => v === actual[idx])) {
            pgScore += bobot;
          }
        }
      });

      const totalScore = pgScore + uraianScore;
      const studentId = String(b.studentId || "").trim();
      const username = String(b.username || "").trim();
      const nama = String(b.nama || username || "Peserta").trim();
      const sekolah = String(b.sekolah || "").trim() || "-";

      if (studentId) {
        await supabase.from("siswa").update({ is_online: false }).eq("student_id", studentId);
      } else if (username) {
        await supabase.from("siswa").update({ is_online: false }).eq("username", username);
      }

      const insertPayload = {
        student_id: studentId || null,
        username: username || null,
        sekolah,
        nama,
        kelas: kelas || "-",
        mapel: mapel || "-",
        pg: pgScore,
        uraian: uraianScore,
        total: totalScore,
        waktu_selesai: new Date().toISOString()
      };

      const { error: insErr } = await supabase.from("hasil_ujian").insert(insertPayload);
      if (insErr) {
        return res.status(500).json({ status: "ERROR", error: insErr.message });
      }

      const userKeyDone = (studentId || username).toLowerCase();
      if (userKeyDone && mapel) {
        const doneSessionKey = `${userKeyDone}__${mapel.toLowerCase()}__${(paketSoal || "PAKET_UTAMA").toLowerCase()}`;
        await supabase.from("progres_ujian_siswa").delete().eq("session_key", doneSessionKey);
      }

      return res.status(200).json({
        status: "SUCCESS",
        pg: pgScore,
        uraian: uraianScore,
        total: totalScore,
        data: insertPayload
      });
    }

    if (action === "getDashboardData") {
      if (!scope.isAdmin) return res.status(403).json({ status: "ERROR", error: "Akses khusus Admin." });
      const [siswaRes, jadwalRes, soalRes] = await Promise.all([
        supabase.from("siswa").select("*"),
        supabase.from("jadwal_ujian_pusat").select("id, aktif_pusat, mulai_at, selesai_at"),
        supabase.from("bank_soal").select("id, sekolah_owner")
      ]);

      const siswaList = (siswaRes.data || []).filter((s) => isPusat || isSameSchool(s.sekolah, adminSekolah));
      const nowMs = Date.now();
      const jadwalAktif = (jadwalRes.data || []).filter(
        (j) => j.aktif_pusat && isWithinTimeWindow(j.mulai_at, j.selesai_at, nowMs)
      ).length;

      const soalList = isPusat
        ? soalRes.data || []
        : (soalRes.data || []).filter((s) => s.sekolah_owner === "PUSAT" || isSameSchool(s.sekolah_owner, adminSekolah));

      return res.status(200).json({
        totalSiswa: siswaList.length,
        siswaOnline: siswaList.filter((s) => Boolean(s.is_online)).length,
        ujianAktif: jadwalAktif,
        totalSoal: soalList.length
      });
    }

    if (action === "getAllSiswa") {
      if (!scope.isAdmin) return res.status(403).json({ status: "ERROR", error: "Akses khusus Admin." });
      const [{ data, error }, { data: hasilRows }] = await Promise.all([
        supabase.from("siswa").select("*"),
        supabase.from("hasil_ujian").select("student_id, username, nama, kelas, sekolah, mapel, waktu_selesai")
      ]);

      if (error) {
        return res.status(500).json({ status: "ERROR", error: error.message });
      }

      const filteredRows = (data || [])
        .filter((s) => isPusat || isSameSchool(s.sekolah, adminSekolah))
        .sort((a, b) => {
          const ka = String(a.kelas || "").localeCompare(String(b.kelas || ""), "id", { numeric: true });
          if (ka !== 0) return ka;
          return String(a.nama || a.username || "").localeCompare(String(b.nama || b.username || ""), "id");
        });

      const mapped = filteredRows.map((s) => {
        const stInfo = getStudentStatusInfo(s, hasilRows || []);
        return {
          studentId: s.student_id || String(s.id),
          nama: s.nama || "-",
          jenisKelamin: s.jenis_kelamin || "-",
          tglLahir: s.tanggal_lahir || "-",
          kelas: s.kelas || "-",
          rombel: s.rombel || "-",
          gelombang: s.gelombang || "1",
          sesi: s.sesi || "1",
          ruang: s.ruang || "Ruang 1",
          sekolah: s.sekolah || "-",
          username: s.username || "-",
          password: s.password || "-",
          isOnline: Boolean(s.is_online),
          statusKerja: stInfo.statusKerja,
          selesaiMapel: stInfo.selesaiMapel,
          keteranganStatus: stInfo.keteranganStatus
        };
      });

      return res.status(200).json(mapped);
    }

    if (action === "saveSiswaBatch") {
      if (!scope.isAdmin) return res.status(403).json({ status: "ERROR", error: "Akses khusus Admin." });
      if (!isPusat && !perms.canManageSiswa) {
        return res.status(403).json({ status: "ERROR", error: "Tidak memiliki hak kelola peserta didik." });
      }

      const body = req.body || {};
      const list = Array.isArray(body.students) ? body.students : [];
      if (list.length === 0) {
        return res.status(400).json({ status: "ERROR", error: "File CSV siswa kosong atau header tidak terbaca." });
      }

      const { data: adminRows } = await supabase.from("admin_users").select("sekolah, id_sekolah");
      const schoolIdMap = new Map();
      (adminRows || []).forEach((a) => {
        if (a.sekolah && a.id_sekolah) {
          schoolIdMap.set(String(a.sekolah).trim().toUpperCase(), String(a.id_sekolah).trim());
        }
      });

      const { data: existingSiswa } = await supabase
        .from("siswa")
        .select("id, student_id, nama, kelas, sekolah, username");

      const existingByKey = new Map();
      const seqCounterBySchoolClass = new Map();

      (existingSiswa || []).forEach((s) => {
        const sekKey = String(s.sekolah || "").trim().toUpperCase();
        const klsKey = sanitizeClassCode(s.kelas);
        const namaKey = String(s.nama || "").trim().toUpperCase();
        existingByKey.set(`${sekKey}|${klsKey}|${namaKey}`, s);

        const scKey = `${sekKey}|${klsKey}`;
        seqCounterBySchoolClass.set(scKey, (seqCounterBySchoolClass.get(scKey) || 0) + 1);
      });

      const tahun = String(new Date().getFullYear());
      let insertedCount = 0;
      let updatedCount = 0;
      const errors = [];

      for (let i = 0; i < list.length; i++) {
        const row = list[i] || {};
        const nama = String(row.nama || row.nama_lengkap || row.nama_siswa || row.peserta || "").trim();
        const kelasRaw = String(row.kelas || row.kls || row.tingkat || "").trim();

        if (!nama || !kelasRaw) {
          errors.push(`Baris ${i + 1}: nama atau kelas kosong.`);
          continue;
        }

        const jenisKelamin = String(row.jenis_kelamin || row.jk || row.gender || "-").trim() || "-";
        const tanggalLahir = String(row.tanggal_lahir || row.tgl_lahir || row.ttl || "-").trim() || "-";
        const rombel = String(row.rombel || row.sub_kelas || "-").trim() || "-";

        const sekolah = !isPusat && adminSekolah
          ? adminSekolah
          : String(row.sekolah || row.nama_sekolah || body.defaultSekolah || adminSekolah || "SEKOLAH_UMUM").trim();

        const sekUpper = sekolah.toUpperCase();
        const klsCode = sanitizeClassCode(kelasRaw);
        const lookupKey = `${sekUpper}|${klsCode}|${nama.toUpperCase()}`;
        const existing = existingByKey.get(lookupKey);

        if (existing) {
          const { error: updErr } = await supabase
            .from("siswa")
            .update({
              nama,
              jenis_kelamin: jenisKelamin,
              tanggal_lahir: tanggalLahir,
              kelas: kelasRaw,
              rombel,
              sekolah
            })
            .eq("id", existing.id);

          if (updErr) errors.push(`Baris ${i + 1}: ${updErr.message}`);
          else updatedCount++;
        } else {
          const scKey = `${sekUpper}|${klsCode}`;
          const nextSeq = (seqCounterBySchoolClass.get(scKey) || 0) + 1;
          seqCounterBySchoolClass.set(scKey, nextSeq);

          const explicitIdSek = row.id_sekolah || schoolIdMap.get(sekUpper) || "";
          const idSekolahCode = deriveSchoolCode(sekolah, explicitIdSek);
          const urutStr = String(nextSeq).padStart(3, "0");

          const autoUsername = `D${tahun}${idSekolahCode}${klsCode}${urutStr}`;
          const autoPassword = generateAutoPassword();
          const studentId = `SW-${randomCode(6)}`;

          const { error: insErr } = await supabase.from("siswa").insert({
            student_id: studentId,
            nama,
            jenis_kelamin: jenisKelamin,
            tanggal_lahir: tanggalLahir,
            kelas: kelasRaw,
            rombel,
            gelombang: "1",
            sesi: "1",
            ruang: "Ruang 1",
            sekolah,
            username: autoUsername,
            password: autoPassword
          });

          if (insErr) {
            errors.push(`Baris ${i + 1} (${nama}): ${insErr.message}`);
          } else {
            insertedCount++;
            existingByKey.set(lookupKey, { id: 0, student_id: studentId, username: autoUsername });
          }
        }
      }

      return res.status(200).json({
        status: "SUCCESS",
        insertedCount,
        updatedCount,
        errors
      });
    }

    if (action === "bulkUpdateKelolaSiswa") {
      if (!scope.isAdmin) return res.status(403).json({ status: "ERROR", error: "Akses khusus Admin." });
      if (!isPusat && !perms.canManageSiswa) {
        return res.status(403).json({ status: "ERROR", error: "Tidak memiliki hak kelola siswa." });
      }

      const { studentIds, gelombang, sesi, ruang } = req.body || {};
      const ids = Array.isArray(studentIds) ? studentIds.filter(Boolean) : [];
      if (ids.length === 0) {
        return res.status(400).json({ status: "ERROR", error: "Centang minimal 1 siswa." });
      }

      const updateFields = {};
      if (gelombang !== undefined && gelombang !== "") updateFields.gelombang = String(gelombang).trim();
      if (sesi !== undefined && sesi !== "") updateFields.sesi = String(sesi).trim();
      if (ruang !== undefined && ruang !== "") updateFields.ruang = String(ruang).trim();

      if (Object.keys(updateFields).length === 0) {
        return res.status(400).json({ status: "ERROR", error: "Pilih minimal satu pengaturan (Gelombang / Sesi / Ruang)." });
      }

      let q = supabase.from("siswa").update(updateFields).in("student_id", ids);
      if (!isPusat && adminSekolah) q = q.eq("sekolah", adminSekolah);

      const { error } = await q;
      if (error) return res.status(500).json({ status: "ERROR", error: error.message });

      return res.status(200).json({ status: "SUCCESS", updated: ids.length });
    }

    if (action === "resetSesiSiswa") {
      if (!scope.isAdmin) return res.status(403).json({ status: "ERROR", error: "Akses khusus Admin." });
      if (!isPusat && !perms.canResetSiswa) {
        return res.status(403).json({ status: "ERROR", error: "Tidak memiliki hak reset sesi." });
      }
      const { studentId } = req.body || {};
      if (!studentId) return res.status(400).json({ status: "ERROR", error: "studentId wajib diisi." });

      let q = supabase.from("siswa").update({ is_online: false }).eq("student_id", studentId);
      if (!isPusat && adminSekolah) q = q.eq("sekolah", adminSekolah);

      const { error } = await q;
      if (error) return res.status(500).json({ status: "ERROR", error: error.message });
      return res.status(200).json({ status: "SUCCESS" });
    }

    if (action === "hapusSiswa") {
      if (!scope.isAdmin) return res.status(403).json({ status: "ERROR", error: "Akses khusus Admin." });
      if (!isPusat && !perms.canManageSiswa) {
        return res.status(403).json({ status: "ERROR", error: "Tidak memiliki hak hapus siswa." });
      }
      const { studentId } = req.body || {};
      if (!studentId) return res.status(400).json({ status: "ERROR", error: "studentId wajib diisi." });

      await supabase.from("kelompok_tes_peserta").delete().eq("student_id", studentId);
      await supabase.from("sesi_ujian_peserta").delete().eq("student_id", studentId);

      let q = supabase.from("siswa").delete().eq("student_id", studentId);
      if (!isPusat && adminSekolah) q = q.eq("sekolah", adminSekolah);

      const { error } = await q;
      if (error) return res.status(500).json({ status: "ERROR", error: error.message });
      return res.status(200).json({ status: "SUCCESS" });
    }

    if (action === "getKelompokTes") {
      if (!scope.isAdmin) return res.status(403).json({ status: "ERROR", error: "Akses khusus Admin." });
      let q = supabase.from("kelompok_tes").select("*").order("created_at", { ascending: false });
      if (!isPusat && adminSekolah) {
        q = q.eq("sekolah", adminSekolah);
      }
      const { data: groups, error } = await q;
      if (error) return res.status(500).json({ status: "ERROR", error: error.message });

      const { data: links } = await supabase.from("kelompok_tes_peserta").select("kelompok_id, student_id");
      const mapMembers = new Map();
      (links || []).forEach((l) => {
        const gid = Number(l.kelompok_id);
        if (!mapMembers.has(gid)) mapMembers.set(gid, []);
        mapMembers.get(gid).push(l.student_id);
      });

      const enriched = (groups || []).map((g) => {
        const memberIds = mapMembers.get(Number(g.id)) || [];
        return {
          ...g,
          studentIds: memberIds,
          jumlahPeserta: memberIds.length
        };
      });

      return res.status(200).json(enriched);
    }

    if (action === "simpanKelompokTes") {
      if (!scope.isAdmin) return res.status(403).json({ status: "ERROR", error: "Akses khusus Admin." });
      const { id, namaKelompok, kelas, keterangan, studentIds, sekolahTarget } = req.body || {};
      const namaClean = String(namaKelompok || "").trim();
      const ids = Array.isArray(studentIds) ? [...new Set(studentIds.filter(Boolean))] : [];

      if (!namaClean) {
        return res.status(400).json({ status: "ERROR", error: "Nama kelompok tes wajib diisi." });
      }

      const { data: siswaRows } = await supabase.from("siswa").select("student_id, kelas, sekolah");
      const siswaById = new Map((siswaRows || []).map(s => [String(s.student_id), s]));
      const kelasClean = String(kelas || (ids[0] && siswaById.get(String(ids[0]))?.kelas) || "1").trim();

      const sekolahOwner = !isPusat && adminSekolah
        ? adminSekolah
        : String(sekolahTarget || (ids[0] && siswaById.get(String(ids[0]))?.sekolah) || adminSekolah || "PUSAT").trim();

      let kelompokId = id ? Number(id) : null;

      if (kelompokId) {
        const { error: uErr } = await supabase
          .from("kelompok_tes")
          .update({
            nama_kelompok: namaClean,
            kelas: kelasClean,
            sekolah: sekolahOwner,
            keterangan: String(keterangan || "").trim()
          })
          .eq("id", kelompokId);

        if (uErr) return res.status(500).json({ status: "ERROR", error: uErr.message });
        await supabase.from("kelompok_tes_peserta").delete().eq("kelompok_id", kelompokId);
      } else {
        const { data: created, error: iErr } = await supabase
          .from("kelompok_tes")
          .insert({
            nama_kelompok: namaClean,
            kelas: kelasClean,
            sekolah: sekolahOwner,
            keterangan: String(keterangan || "").trim(),
            created_by: adminUser
          })
          .select()
          .single();

        if (iErr) return res.status(500).json({ status: "ERROR", error: iErr.message });
        kelompokId = created.id;
      }

      if (ids.length > 0) {
        const memberRows = ids.map((sid) => ({
          kelompok_id: kelompokId,
          student_id: String(sid)
        }));
        const { error: mErr } = await supabase.from("kelompok_tes_peserta").insert(memberRows);
        if (mErr) return res.status(500).json({ status: "ERROR", error: mErr.message });
      }

      return res.status(200).json({ status: "SUCCESS", id: kelompokId, jumlahPeserta: ids.length });
    }

    if (action === "hapusKelompokTes") {
      if (!scope.isAdmin) return res.status(403).json({ status: "ERROR", error: "Akses khusus Admin." });
      const { id } = req.body || {};
      if (!id) return res.status(400).json({ status: "ERROR", error: "ID kelompok tes wajib diisi." });

      await supabase.from("kelompok_tes_peserta").delete().eq("kelompok_id", id);
      let q = supabase.from("kelompok_tes").delete().eq("id", id);
      if (!isPusat && adminSekolah) q = q.eq("sekolah", adminSekolah);

      const { error } = await q;
      if (error) return res.status(500).json({ status: "ERROR", error: error.message });
      return res.status(200).json({ status: "SUCCESS" });
    }

    if (action === "getDaftarSoal") {
      if (!scope.isAdmin) return res.status(403).json({ status: "ERROR", error: "Akses khusus Admin." });
      const { data, error } = await supabase
        .from("bank_soal")
        .select("*")
        .order("kelas", { ascending: true })
        .order("nomor_urut", { ascending: true });
      if (error) return res.status(500).json({ status: "ERROR", error: error.message });

      const visibleRows = (data || []).filter((row) => {
        if (isPusat) return true;
        const owner = String(row.sekolah_owner || "").trim();
        if (!owner || owner.toUpperCase() === "PUSAT") return true;
        return isSameSchool(owner, adminSekolah);
      });

      const normalized = visibleRows.map((row) => {
        const owner = String(row.sekolah_owner || "PUSAT").trim() || "PUSAT";
        const isCenterOwner = owner.toUpperCase() === "PUSAT";
        return {
          ...row,
          jenis_ujian: normalizeJenisUjian(row.jenis_ujian, isCenterOwner ? "TKA" : "SAS"),
          sekolah_owner: owner,
          gambar_url: extractQuestionImageUrl(row),
          can_edit: canManageBankSoalRow({ ...row, sekolah_owner: owner }, scope)
        };
      });
      return res.status(200).json(normalized);
    }

    if (action === "uploadSoalBatch") {
      if (!scope.isAdmin) return res.status(403).json({ status: "ERROR", error: "Akses khusus Admin." });
      if (!isPusat && !adminSekolah) {
        return res.status(403).json({ status: "ERROR", error: "Akun admin sekolah belum terhubung dengan nama sekolah." });
      }

      const body = req.body || {};
      const rows = Array.isArray(body.soalList) ? body.soalList : [];
      if (rows.length === 0) {
        return res.status(400).json({ status: "ERROR", error: "Daftar soal kosong." });
      }

      const requestedJenis = normalizeJenisUjian(body.jenisUjian || body.jenis_ujian, isPusat ? "TKA" : "SAS");
      const effectiveJenis = isPusat ? requestedJenis : "SAS";
      const ownerDefault = isPusat
        ? (effectiveJenis === "TKA" ? "PUSAT" : (String(body.sekolahOwner || "PUSAT").trim() || "PUSAT"))
        : String(adminSekolah || "").trim();

      const records = [];

      rows.forEach((r, idx) => {
        const pertanyaan = String(r.pertanyaan || r.soal || "").trim();
        if (!pertanyaan) return;
        const kelas = String(r.kelas || body.defaultKelas || "").trim();
        const mapel = String(r.mapel || body.defaultMapel || "").trim();
        if (!kelas || !mapel) return;

        const gambarUrl = extractQuestionImageUrl(r);
        const rowJenis = isPusat
          ? normalizeJenisUjian(r.jenis_ujian || r.jenisUjian, effectiveJenis)
          : "SAS";
        const rowOwner = isPusat
          ? (rowJenis === "TKA" ? "PUSAT" : (String(r.sekolah_owner || body.sekolahOwner || "PUSAT").trim() || "PUSAT"))
          : ownerDefault;

        records.push({
          nomor_urut: Number(r.nomor_urut || r.no || idx + 1) || idx + 1,
          kelas,
          mapel,
          jenis_ujian: rowJenis,
          paket_soal: String(r.paket_soal || r.paket || body.defaultPaket || "PAKET_UTAMA").trim() || "PAKET_UTAMA",
          jenis: String(r.jenis || "PG").trim().toUpperCase(),
          stimulus: String(r.stimulus || r.wacana || r.bacaan || "").trim() || null,
          kategori_label: String(r.kategori_label || r.kategoriLabel || "Benar|Salah").trim() || "Benar|Salah",
          pertanyaan,
          gambar_url: gambarUrl || null,
          opsi_a: String(r.opsi_a || r.a || "").trim(),
          opsi_b: String(r.opsi_b || r.b || "").trim(),
          opsi_c: String(r.opsi_c || r.c || "").trim(),
          opsi_d: String(r.opsi_d || r.d || "").trim(),
          opsi_e: String(r.opsi_e || r.e || "").trim(),
          kunci_jawaban: String(r.kunci_jawaban || r.kunci || "").trim(),
          skor: Number(r.skor || 1) || 1,
          sekolah_owner: rowOwner,
          status: "AKTIF"
        });
      });

      if (records.length === 0) {
        return res.status(400).json({ status: "ERROR", error: "Tidak ada baris soal valid (pastikan kelas, mapel, dan pertanyaan terisi)." });
      }

      const { error } = await supabase.from("bank_soal").insert(records);
      if (error) return res.status(500).json({ status: "ERROR", error: error.message });

      const insertedMapel = [...new Set(records.map((r) => r.mapel).filter(Boolean))];
      return res.status(200).json({ status: "SUCCESS", jumlah: records.length, mapel: insertedMapel });
    }

    if (action === "duplikasiPaketSoal") {
      if (!scope.isAdmin) return res.status(403).json({ status: "ERROR", error: "Akses khusus Admin." });
      const b = req.body || {};
      const sumberKelas = String(b.kelas || "").trim();
      const sumberMapel = String(b.mapel || "").trim();
      const sumberPaket = String(b.paketAsal || b.paket_soal || "").trim();
      const sumberOwner = String(b.sekolahOwner || b.sekolah_owner || "").trim();
      const paketBaru = String(b.paketBaru || b.paket_baru || `${sumberPaket}_SALINAN`).trim();
      const jenisBaru = isPusat ? normalizeJenisUjian(b.jenisUjian || b.jenis_ujian, "TKA") : "SAS";

      if (!sumberKelas || !sumberMapel || !sumberPaket || !paketBaru) {
        return res.status(400).json({ status: "ERROR", error: "Data paket asal dan nama paket tujuan wajib diisi." });
      }

      const { data: sourceRows, error: qErr } = await supabase
        .from("bank_soal")
        .select("*")
        .eq("kelas", sumberKelas)
        .eq("mapel", sumberMapel)
        .eq("paket_soal", sumberPaket)
        .order("nomor_urut", { ascending: true });

      if (qErr) return res.status(500).json({ status: "ERROR", error: qErr.message });

      const allowedRows = (sourceRows || []).filter((r) => {
        if (sumberOwner && String(r.sekolah_owner || "").trim() !== sumberOwner) return false;
        if (isPusat) return true;
        return canManageBankSoalRow(r, scope);
      });

      if (allowedRows.length === 0) {
        return res.status(403).json({
          status: "ERROR",
          error: "Tidak ada butir soal pada paket tersebut yang dapat diduplikasi dengan hak akses Anda."
        });
      }

      const targetOwner = isPusat
        ? (jenisBaru === "TKA" ? "PUSAT" : (String(b.targetOwner || sumberOwner || "PUSAT").trim() || "PUSAT"))
        : String(adminSekolah || "").trim();

      const cloned = allowedRows.map((r, idx) => ({
        nomor_urut: Number(r.nomor_urut || idx + 1) || idx + 1,
        kelas: r.kelas,
        mapel: r.mapel,
        jenis_ujian: jenisBaru,
        paket_soal: paketBaru,
        jenis: r.jenis || "PG",
        stimulus: r.stimulus || null,
        kategori_label: r.kategori_label || "Benar|Salah",
        pertanyaan: r.pertanyaan,
        gambar_url: extractQuestionImageUrl(r) || null,
        opsi_a: r.opsi_a || "",
        opsi_b: r.opsi_b || "",
        opsi_c: r.opsi_c || "",
        opsi_d: r.opsi_d || "",
        opsi_e: r.opsi_e || "",
        kunci_jawaban: r.kunci_jawaban || "",
        skor: Number(r.skor || 1) || 1,
        sekolah_owner: targetOwner,
        status: "AKTIF"
      }));

      const { error: insErr } = await supabase.from("bank_soal").insert(cloned);
      if (insErr) return res.status(500).json({ status: "ERROR", error: insErr.message });

      return res.status(200).json({ status: "SUCCESS", jumlah: cloned.length, paketBaru });
    }

    if (action === "toggleStatusPaketSoal") {
      if (!scope.isAdmin) return res.status(403).json({ status: "ERROR", error: "Akses khusus Admin." });
      const b = req.body || {};
      const kelas = String(b.kelas || "").trim();
      const mapel = String(b.mapel || "").trim();
      const paket = String(b.paket_soal || b.paket || "").trim();
      const ownerFilter = String(b.sekolah_owner || b.sekolahOwner || "").trim();
      const nextStatus = String(b.status || "ARSIP").trim().toUpperCase() === "AKTIF" ? "AKTIF" : "ARSIP";

      if (!kelas || !mapel || !paket) {
        return res.status(400).json({ status: "ERROR", error: "Kelas, mapel, dan nama paket wajib diisi." });
      }

      const { data: rows, error: selErr } = await supabase
        .from("bank_soal")
        .select("id, sekolah_owner")
        .eq("kelas", kelas)
        .eq("mapel", mapel)
        .eq("paket_soal", paket);

      if (selErr) return res.status(500).json({ status: "ERROR", error: selErr.message });

      const targetIds = (rows || [])
        .filter((r) => (!ownerFilter || String(r.sekolah_owner || "").trim() === ownerFilter) && canManageBankSoalRow(r, scope))
        .map((r) => r.id);

      if (targetIds.length === 0) {
        return res.status(403).json({ status: "ERROR", error: "Akses ditolak: paket bukan milik Anda atau tidak ditemukan." });
      }

      const { error: updErr } = await supabase
        .from("bank_soal")
        .update({ status: nextStatus })
        .in("id", targetIds);

      if (updErr) return res.status(500).json({ status: "ERROR", error: updErr.message });
      return res.status(200).json({ status: "SUCCESS", updatedCount: targetIds.length, status: nextStatus });
    }

    if (action === "simpanJadwalPusat") {
      if (!scope.isAdmin) return res.status(403).json({ status: "ERROR", error: "Akses khusus Admin." });
      if (!isPusat) {
        return res.status(403).json({ status: "ERROR", error: "Hanya Admin Pusat yang dapat membuat/mengatur jadwal ujian." });
      }

      const b = req.body || {};
      const kodeJadwal = String(b.kodeJadwal || b.kode_jadwal || "").trim() || `TKA-${randomCode(5)}`;
      const jenisUjian = String(b.jenisUjian || b.jenis_ujian || "TKA").trim() || "TKA";
      const kelas = String(b.kelas || "").trim();
      const mapel = String(b.mapel || "").trim();
      const paketSoal = String(b.paketSoal || b.paket_soal || "PAKET_UTAMA").trim() || "PAKET_UTAMA";
      const gelombang = String(b.gelombang || "1").trim() || "1";
      const sesi = String(b.sesi || "1").trim() || "1";
      const durasi = Number(b.durasi || 60) || 60;
      const aktifPusat = parseBoolean(b.aktifPusat ?? b.aktif_pusat, true);

      const mulaiMs = parseDateMs(b.mulaiAt || b.mulai_at);
      const selesaiMs = parseDateMs(b.selesaiAt || b.selesai_at);

      if (!mapel) {
        return res.status(400).json({ status: "ERROR", error: "Mata pelajaran wajib dipilih." });
      }
      if (Number.isNaN(mulaiMs) || Number.isNaN(selesaiMs) || selesaiMs <= mulaiMs) {
        return res.status(400).json({ status: "ERROR", error: "Waktu mulai dan waktu selesai ujian tidak valid." });
      }

      const mulaiIso = new Date(mulaiMs).toISOString();
      const selesaiIso = new Date(selesaiMs).toISOString();

      const { data: created, error } = await supabase
        .from("jadwal_ujian_pusat")
        .insert({
          kode_jadwal: kodeJadwal,
          judul_sesi: String(b.judulSesi || b.judul_sesi || `${jenisUjian} ${mapel} - Sesi ${sesi}`).trim(),
          jenis_ujian: jenisUjian,
          kelas: kelas || "6",
          mapel,
          paket_soal: paketSoal,
          gelombang,
          sesi,
          durasi,
          mulai_at: mulaiIso,
          selesai_at: selesaiIso,
          aktif_pusat: aktifPusat
        })
        .select()
        .single();

      if (error) {
        return res.status(500).json({ status: "ERROR", error: error.message });
      }

      return res.status(200).json({ status: "SUCCESS", data: created });
    }

    if (action === "toggleJadwalPusat") {
      if (!scope.isAdmin) return res.status(403).json({ status: "ERROR", error: "Akses khusus Admin." });
      if (!isPusat) {
        return res.status(403).json({ status: "ERROR", error: "Hanya Admin Pusat yang dapat mengubah status jadwal." });
      }
      const { id, aktifPusat } = req.body || {};
      if (!id) return res.status(400).json({ status: "ERROR", error: "ID jadwal wajib diisi." });

      const nextActive = parseBoolean(aktifPusat, false);
      const { error } = await supabase
        .from("jadwal_ujian_pusat")
        .update({ aktif_pusat: nextActive })
        .eq("id", id);

      if (error) return res.status(500).json({ status: "ERROR", error: error.message });

      if (!nextActive) {
        await supabase.from("sesi_ujian").update({ status: "NONAKTIF" }).eq("jadwal_id", id);
      }

      return res.status(200).json({ status: "SUCCESS", aktifPusat: nextActive });
    }

    if (action === "hapusJadwalPusat") {
      if (!scope.isAdmin) return res.status(403).json({ status: "ERROR", error: "Akses khusus Admin." });
      if (!isPusat) {
        return res.status(403).json({ status: "ERROR", error: "Hanya Admin Pusat yang dapat menghapus jadwal." });
      }
      const { id } = req.body || {};
      if (!id) return res.status(400).json({ status: "ERROR", error: "ID jadwal wajib diisi." });

      const { data: sesiRows } = await supabase.from("sesi_ujian").select("token").eq("jadwal_id", id);
      const tokens = (sesiRows || []).map((s) => s.token).filter(Boolean);
      if (tokens.length > 0) {
        await supabase.from("sesi_ujian_peserta").delete().in("token", tokens);
        await supabase.from("sesi_ujian").delete().eq("jadwal_id", id);
      }

      const { error } = await supabase.from("jadwal_ujian_pusat").delete().eq("id", id);
      if (error) return res.status(500).json({ status: "ERROR", error: error.message });

      return res.status(200).json({ status: "SUCCESS" });
    }

    if (action === "getJadwalPusat") {
      if (!scope.isAdmin) return res.status(403).json({ status: "ERROR", error: "Akses khusus Admin." });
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
        const startMs = parseDateMs(j.mulai_at);
        const endMs = parseDateMs(j.selesai_at);
        const dalamJam = !Number.isNaN(startMs) && !Number.isNaN(endMs) && nowMs >= startMs && nowMs <= endMs;
        const sedangBerjalan = Boolean(j.aktif_pusat) && dalamJam;

        const sesiTerkait = (sesiSekolah || []).filter((su) => Number(su.jadwal_id) === Number(j.id));
        const sesiSekolahIni = isPusat
          ? sesiTerkait
          : sesiTerkait.filter((su) => su.sekolah_target === adminSekolah || su.sekolah_target === "PUSAT");

        return {
          ...j,
          mulaiMs: startMs,
          selesaiMs: endMs,
          jumlahSoal: matchingSoal.length,
          totalSkor: matchingSoal.reduce((acc, item) => acc + Number(item.skor || 0), 0),
          paketKosong: matchingSoal.length === 0,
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

      const finalList = isPusat
        ? enriched
        : enriched.filter((j) => Boolean(j.aktif_pusat) && j.dalamJam);
      return res.status(200).json(finalList);
    }

    if (action === "aktifkanTokenDariJadwal") {
      if (!scope.isAdmin) return res.status(403).json({ status: "ERROR", error: "Akses khusus Admin." });
      const { jadwalId, kelompokId, sekolahTarget } = req.body || {};
      if (!jadwalId) return res.status(400).json({ status: "ERROR", error: "Pilih jadwal ujian aktif terlebih dahulu." });

      const { data: jadwal, error: jErr } = await supabase
        .from("jadwal_ujian_pusat")
        .select("*")
        .eq("id", jadwalId)
        .maybeSingle();

      if (jErr || !jadwal) {
        return res.status(404).json({ status: "ERROR", error: "Jadwal ujian tidak ditemukan atau sudah dihapus Admin Pusat." });
      }

      const nowMs = Date.now();
      if (!jadwal.aktif_pusat) {
        return res.status(400).json({ status: "ERROR", error: "Jadwal ini belum diaktifkan atau sudah dinonaktifkan oleh Admin Pusat." });
      }
      if (!isWithinTimeWindow(jadwal.mulai_at, jadwal.selesai_at, nowMs)) {
        return res.status(400).json({ status: "ERROR", error: "Di luar rentang jam aktif ujian. Token tidak aktif." });
      }

      const targetSekolah = isPusat
        ? String(sekolahTarget || "PUSAT").trim() || "PUSAT"
        : String(adminSekolah || "").trim();

      let studentIds = [];
      if (kelompokId) {
        const { data: members } = await supabase
          .from("kelompok_tes_peserta")
          .select("student_id")
          .eq("kelompok_id", kelompokId);
        studentIds = (members || []).map((m) => String(m.student_id)).filter(Boolean);
      } else {
        studentIds = await getAssignedStudentIdsForJadwal(supabase, jadwal, targetSekolah, isPusat);
      }

      if (studentIds.length === 0) {
        return res.status(400).json({
          status: "ERROR",
          error: "Belum ada peserta berstatus Active pada Kelompok Tes untuk jadwal/gelombang/sesi ini. Silakan Assign peserta di menu Kelompok Tes terlebih dahulu."
        });
      }

      const { data: existingActiveSesi } = await supabase
        .from("sesi_ujian")
        .select("*")
        .eq("jadwal_id", jadwal.id)
        .eq("sekolah_target", targetSekolah)
        .eq("status", "AKTIF")
        .order("id", { ascending: false })
        .limit(1)
        .maybeSingle();

      if (existingActiveSesi) {
        const { data: existingPeserta } = await supabase
          .from("sesi_ujian_peserta")
          .select("student_id")
          .eq("token", existingActiveSesi.token);

        const existingSet = new Set((existingPeserta || []).map((p) => String(p.student_id)));
        const missingIds = studentIds.filter((sid) => !existingSet.has(String(sid)));

        if (missingIds.length > 0) {
          await supabase.from("sesi_ujian_peserta").insert(
            missingIds.map((sid) => ({
              sesi_ujian_id: existingActiveSesi.id,
              token: existingActiveSesi.token,
              student_id: String(sid)
            }))
          );
        }

        const totalPeserta = new Set([...existingSet, ...studentIds]).size;

        return res.status(200).json({
          status: "SUCCESS",
          alreadyActive: true,
          token: existingActiveSesi.token,
          jumlahPeserta: totalPeserta,
          jadwal
        });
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
          diaktifkan_oleh: adminUser,
          status: "AKTIF"
        })
        .select()
        .single();

      if (sErr) return res.status(500).json({ status: "ERROR", error: sErr.message });

      const uniqueStudentIds = [...new Set(studentIds.map(String))];
      const pesertaRows = uniqueStudentIds.map((sid) => ({
        sesi_ujian_id: sesiRow.id,
        token: tokenKode,
        student_id: sid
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
      if (!scope.isAdmin) return res.status(403).json({ status: "ERROR", error: "Akses khusus Admin." });
      const [{ data: sesiList, error }, { data: jadwalList }] = await Promise.all([
        supabase.from("sesi_ujian").select("*").order("created_at", { ascending: false }),
        supabase.from("jadwal_ujian_pusat").select("id, aktif_pusat, mulai_at, selesai_at")
      ]);

      if (error) return res.status(500).json({ status: "ERROR", error: error.message });

      const jadwalMap = new Map((jadwalList || []).map((j) => [Number(j.id), j]));

      const { data: pesertaLinks } = await supabase.from("sesi_ujian_peserta").select("token, student_id");
      const countByToken = new Map();
      (pesertaLinks || []).forEach((pl) => {
        countByToken.set(pl.token, (countByToken.get(pl.token) || 0) + 1);
      });

      const nowMs = Date.now();
      const filtered = (sesiList || []).filter((su) => {
        if (!isPusat && adminSekolah && su.sekolah_target !== adminSekolah && su.sekolah_target !== "PUSAT") {
          return false;
        }
        if (su.jadwal_id) {
          const parent = jadwalMap.get(Number(su.jadwal_id));
          if (!parent || !parent.aktif_pusat || !isWithinTimeWindow(parent.mulai_at, parent.selesai_at, nowMs)) {
            return false;
          }
        }
        return isWithinTimeWindow(su.mulai_at, su.selesai_at, nowMs) && su.status === "AKTIF";
      });

      const out = filtered.map((su) => ({
        id: su.id,
        jadwalId: su.jadwal_id,
        token: su.token,
        jenisUjian: su.jenis_ujian,
        kelas: su.kelas,
        mapel: su.mapel,
        paketSoal: su.paket_soal || "PAKET_UTAMA",
        gelombang: su.gelombang,
        sesi: su.sesi,
        durasi: su.durasi,
        mulaiAt: su.mulai_at,
        selesaiAt: su.selesai_at,
        sekolahTarget: su.sekolah_target,
        jumlahPeserta: countByToken.get(su.token) || 0,
        status: su.status
      }));

      return res.status(200).json(out);
    }

    if (action === "hapusUjian") {
      if (!scope.isAdmin) return res.status(403).json({ status: "ERROR", error: "Akses khusus Admin." });
      const { token } = req.body || {};
      if (!token) return res.status(400).json({ status: "ERROR", error: "Token wajib diisi." });

      await supabase.from("sesi_ujian_peserta").delete().eq("token", token);
      let q = supabase.from("sesi_ujian").delete().eq("token", token);
      if (!isPusat && adminSekolah) q = q.eq("sekolah_target", adminSekolah);

      const { error } = await q;
      if (error) return res.status(500).json({ status: "ERROR", error: error.message });
      return res.status(200).json({ status: "SUCCESS" });
    }

    if (action === "getRekapHasil") {
      if (!scope.isAdmin) return res.status(403).json({ status: "ERROR", error: "Akses khusus Admin." });
      const { data, error } = await supabase.from("hasil_ujian").select("*").order("waktu_selesai", { ascending: false });
      if (error) return res.status(500).json({ status: "ERROR", error: error.message });

      const filtered = (data || []).filter((h) => isPusat || isSameSchool(h.sekolah, adminSekolah));

      const mapped = filtered.map((h) => ({
        id: h.id,
        waktu: h.waktu_selesai ? new Date(h.waktu_selesai).toLocaleString("id-ID", { timeZone: "Asia/Jakarta" }) : "-",
        sekolah: h.sekolah || "-",
        nama: h.nama || "-",
        kelas: h.kelas || "-",
        mapel: h.mapel || "-",
        pg: h.pg ?? 0,
        uraian: h.uraian ?? 0,
        total: h.total ?? 0
      }));

      return res.status(200).json(mapped);
    }

    if (action === "getAdminUsers") {
      if (!scope.isAdmin) return res.status(403).json({ status: "ERROR", error: "Akses khusus Admin." });
      if (!isPusat) return res.status(403).json({ status: "ERROR", error: "Akses khusus Admin Pusat." });
      const { data, error } = await supabase.from("admin_users").select("*").order("id", { ascending: true });
      if (error) return res.status(500).json({ status: "ERROR", error: error.message });
      return res.status(200).json(data || []);
    }


    if (action === "importAdminUsersBatch") {
      if (!scope.isAdmin || !isPusat) {
        return res.status(403).json({ status: "ERROR", error: "Akses khusus Admin Pusat." });
      }
      const rows = Array.isArray(req.body?.admins) ? req.body.admins : [];
      if (rows.length === 0) {
        return res.status(400).json({ status: "ERROR", error: "Data CSV akun admin kosong." });
      }

      const { data: existingRows } = await supabase.from("admin_users").select("id, username, sekolah, npsn");
      const byUsername = new Map();
      const bySekolah = new Map();
      const byNpsn = new Map();

      (existingRows || []).forEach((r) => {
        if (r.username) byUsername.set(String(r.username).trim().toLowerCase(), r);
        if (r.sekolah) bySekolah.set(String(r.sekolah).trim().toLowerCase(), r);
        if (r.npsn) byNpsn.set(String(r.npsn).trim(), r);
      });

      let insertedCount = 0;
      let updatedCount = 0;
      const errors = [];

      for (let i = 0; i < rows.length; i++) {
        const r = rows[i] || {};
        const username = String(r.username || "").trim();
        const passwordRaw = String(r.password || "").trim();
        const namaAdmin = String(r.nama_admin || r.nama || "").trim() || username;
        const roleRaw = String(r.role || "SEKOLAH").trim().toUpperCase();
        const role = roleRaw === "PUSAT" ? "PUSAT" : "SEKOLAH";
        const sekolah = String(r.sekolah || r.nama_sekolah || "").trim();
        const npsn = String(r.npsn || "").replace(/\D/g, "").trim();

        if (!username) {
          errors.push(`Baris ${i + 1}: Username kosong.`);
          continue;
        }
        if (role === "SEKOLAH" && (!sekolah || npsn.length !== 8)) {
          errors.push(`Baris ${i + 1} (${username}): Role SEKOLAH wajib memiliki Nama Sekolah dan NPSN 8 digit.`);
          continue;
        }

        const existing = byUsername.get(username.toLowerCase());
        if (existing) {
          const updPayload = {
            nama_admin: namaAdmin,
            role,
            sekolah: sekolah || existing.sekolah || null,
            npsn: npsn || existing.npsn || null,
            can_upload_soal: role === "PUSAT",
            can_manage_siswa: true,
            can_reset_siswa: true,
            can_export_nilai: true
          };
          if (passwordRaw) {
            updPayload.password = /^\$2[aby]\$\d{2}\$/.test(passwordRaw)
              ? passwordRaw
              : await bcrypt.hash(passwordRaw, 10);
          }
          const { error: uErr } = await supabase.from("admin_users").update(updPayload).eq("id", existing.id);
          if (uErr) errors.push(`Baris ${i + 1} (${username}): ${uErr.message}`);
          else updatedCount++;
        } else {
          if (!passwordRaw || passwordRaw.length < 4) {
            errors.push(`Baris ${i + 1} (${username}): Password minimal 4 karakter.`);
            continue;
          }
          if (role === "SEKOLAH" && bySekolah.has(sekolah.toLowerCase())) {
            errors.push(`Baris ${i + 1} (${username}): Sekolah "${sekolah}" sudah terdaftar pada akun lain.`);
            continue;
          }
          if (role === "SEKOLAH" && byNpsn.has(npsn)) {
            errors.push(`Baris ${i + 1} (${username}): NPSN "${npsn}" sudah terdaftar pada akun lain.`);
            continue;
          }

          const passwordHash = /^\$2[aby]\$\d{2}\$/.test(passwordRaw)
            ? passwordRaw
            : await bcrypt.hash(passwordRaw, 10);

          const { data: created, error: iErr } = await supabase
            .from("admin_users")
            .insert({
              username,
              password: passwordHash,
              nama_admin: namaAdmin,
              role,
              sekolah: sekolah || (role === "PUSAT" ? "Administrator Pusat" : ""),
              npsn: npsn || null,
              can_upload_soal: role === "PUSAT",
              can_manage_siswa: true,
              can_reset_siswa: true,
              can_export_nilai: true
            })
            .select("id, username, sekolah, npsn")
            .single();

          if (iErr) {
            errors.push(`Baris ${i + 1} (${username}): ${iErr.message}`);
          } else {
            insertedCount++;
            byUsername.set(username.toLowerCase(), created);
            if (created.sekolah) bySekolah.set(created.sekolah.toLowerCase(), created);
            if (created.npsn) byNpsn.set(created.npsn, created);
          }
        }
      }

      return res.status(200).json({ status: "SUCCESS", insertedCount, updatedCount, errors });
    }

    if (action === "hapusAdminUsersBatch") {
      if (!scope.isAdmin || !isPusat) {
        return res.status(403).json({ status: "ERROR", error: "Akses khusus Admin Pusat." });
      }
      const ids = Array.isArray(req.body?.ids) ? req.body.ids.map(Number).filter(Boolean) : [];
      if (ids.length === 0) {
        return res.status(400).json({ status: "ERROR", error: "Centang minimal 1 akun admin untuk dihapus." });
      }
      const selfId = Number(tokenPayload?.id || 0);
      const safeIds = ids.filter((id) => id !== selfId);
      if (safeIds.length === 0) {
        return res.status(400).json({ status: "ERROR", error: "Akun admin yang sedang Anda gunakan tidak dapat dihapus." });
      }

      const { error } = await supabase.from("admin_users").delete().in("id", safeIds);
      if (error) return res.status(500).json({ status: "ERROR", error: error.message });
      return res.status(200).json({ status: "SUCCESS", deletedCount: safeIds.length });
    }

    if (action === "hapusSiswaBatch") {
      if (!scope.isAdmin) return res.status(403).json({ status: "ERROR", error: "Akses khusus Admin." });
      if (!isPusat && !perms.canManageSiswa) {
        return res.status(403).json({ status: "ERROR", error: "Tidak memiliki hak hapus siswa." });
      }
      const ids = Array.isArray(req.body?.studentIds) ? req.body.studentIds.map(String).filter(Boolean) : [];
      if (ids.length === 0) {
        return res.status(400).json({ status: "ERROR", error: "Centang minimal 1 peserta untuk dihapus." });
      }

      let targetIds = ids;
      if (!isPusat && adminSekolah) {
        const { data: ownedRows } = await supabase.from("siswa").select("student_id, sekolah").in("student_id", ids);
        targetIds = (ownedRows || [])
          .filter((r) => isSameSchool(r.sekolah, adminSekolah))
          .map((r) => String(r.student_id));
      }

      if (targetIds.length === 0) {
        return res.status(403).json({ status: "ERROR", error: "Tidak ada peserta yang berhak dihapus." });
      }

      await supabase.from("kelompok_tes_peserta").delete().in("student_id", targetIds);
      await supabase.from("sesi_ujian_peserta").delete().in("student_id", targetIds);

      const { error } = await supabase.from("siswa").delete().in("student_id", targetIds);
      if (error) return res.status(500).json({ status: "ERROR", error: error.message });
      return res.status(200).json({ status: "SUCCESS", deletedCount: targetIds.length });
    }

    if (action === "hapusBankSoalBatch") {
      if (!scope.isAdmin) {
        return res.status(403).json({ status: "ERROR", error: "Akses khusus Admin." });
      }
      const ids = Array.isArray(req.body?.ids) ? req.body.ids.map(Number).filter(Boolean) : [];
      const deleteAllFiltered = Boolean(req.body?.deleteAllFiltered);
      const kelas = String(req.body?.kelas || "").trim();
      const mapel = String(req.body?.mapel || "").trim();
      const paket = String(req.body?.paket || "").trim();
      const jenisUjianFilter = String(req.body?.jenisUjian || req.body?.jenis_ujian || "").trim().toUpperCase();
      const ownerFilter = String(req.body?.sekolahOwner || req.body?.sekolah_owner || "").trim();

      if (ids.length > 0) {
        const { data: targetRows, error: fetchErr } = await supabase
          .from("bank_soal")
          .select("id, sekolah_owner")
          .in("id", ids);
        if (fetchErr) return res.status(500).json({ status: "ERROR", error: fetchErr.message });

        const allowedIds = (targetRows || [])
          .filter((r) => canManageBankSoalRow(r, scope))
          .map((r) => r.id);

        if (allowedIds.length === 0) {
          return res.status(403).json({
            status: "ERROR",
            error: "Tidak ada soal yang diizinkan dihapus (soal TKA Pusat atau milik sekolah lain terkunci)."
          });
        }

        const { error } = await supabase.from("bank_soal").delete().in("id", allowedIds);
        if (error) return res.status(500).json({ status: "ERROR", error: error.message });
        return res.status(200).json({
          status: "SUCCESS",
          deletedCount: allowedIds.length,
          skippedCount: ids.length - allowedIds.length
        });
      }

      if (deleteAllFiltered) {
        let q = supabase.from("bank_soal").select("id, kelas, mapel, paket_soal, jenis_ujian, sekolah_owner");
        if (kelas) q = q.eq("kelas", kelas);
        if (mapel) q = q.eq("mapel", mapel);
        if (paket) q = q.eq("paket_soal", paket);
        if (jenisUjianFilter) q = q.eq("jenis_ujian", jenisUjianFilter);
        if (ownerFilter) q = q.eq("sekolah_owner", ownerFilter);

        const { data: candidateRows, error: candErr } = await q;
        if (candErr) return res.status(500).json({ status: "ERROR", error: candErr.message });

        const allowedIds = (candidateRows || [])
          .filter((r) => canManageBankSoalRow(r, scope))
          .map((r) => r.id);

        if (allowedIds.length === 0) {
          return res.status(403).json({
            status: "ERROR",
            error: "Tidak ada soal pada filter tersebut yang dapat Anda hapus."
          });
        }

        const { error } = await supabase.from("bank_soal").delete().in("id", allowedIds);
        if (error) return res.status(500).json({ status: "ERROR", error: error.message });
        return res.status(200).json({ status: "SUCCESS", deletedCount: allowedIds.length });
      }

      return res.status(400).json({ status: "ERROR", error: "Pilih soal yang akan dihapus terlebih dahulu." });
    }

    if (action === "hapusHasilUjianBatch") {
      if (!scope.isAdmin) return res.status(403).json({ status: "ERROR", error: "Akses khusus Admin." });
      const ids = Array.isArray(req.body?.ids) ? req.body.ids.map(Number).filter(Boolean) : [];
      const deleteAllFiltered = Boolean(req.body?.deleteAllFiltered);

      if (ids.length > 0) {
        let q = supabase.from("hasil_ujian").delete().in("id", ids);
        if (!isPusat && adminSekolah) q = q.ilike("sekolah", `%${adminSekolah}%`);
        const { error } = await q;
        if (error) return res.status(500).json({ status: "ERROR", error: error.message });
        return res.status(200).json({ status: "SUCCESS", deletedCount: ids.length });
      }

      if (deleteAllFiltered) {
        let q = supabase.from("hasil_ujian").delete();
        if (!isPusat && adminSekolah) {
          q = q.ilike("sekolah", `%${adminSekolah}%`);
        } else {
          q = q.neq("id", 0);
        }
        const { error } = await q;
        if (error) return res.status(500).json({ status: "ERROR", error: error.message });
        return res.status(200).json({ status: "SUCCESS" });
      }

      return res.status(400).json({ status: "ERROR", error: "Centang minimal 1 data hasil ujian." });
    }

    if (action === "resetStatusPesertaBatch") {
      if (!scope.isAdmin) return res.status(403).json({ status: "ERROR", error: "Akses khusus Admin." });
      const studentIds = Array.isArray(req.body?.studentIds) ? req.body.studentIds.map(String).filter(Boolean) : [];
      const clearHasil = Boolean(req.body?.clearHasil);

      if (studentIds.length === 0) {
        return res.status(400).json({ status: "ERROR", error: "Centang minimal 1 peserta terlebih dahulu." });
      }

      const { data: siswaRows } = await supabase
        .from("siswa")
        .select("student_id, username, nama, sekolah")
        .in("student_id", studentIds);

      const allowedRows = (siswaRows || []).filter((s) => isPusat || isSameSchool(s.sekolah, adminSekolah));
      const allowedIds = allowedRows.map((s) => String(s.student_id));
      const allowedUsernames = allowedRows.map((s) => String(s.username)).filter(Boolean);

      if (allowedIds.length === 0) {
        return res.status(403).json({ status: "ERROR", error: "Tidak ada peserta yang berhak direset." });
      }

      await supabase.from("siswa").update({ is_online: false }).in("student_id", allowedIds);

      if (clearHasil) {
        await supabase.from("hasil_ujian").delete().in("student_id", allowedIds);
        await supabase.from("progres_ujian_siswa").delete().in("student_id", allowedIds);
        if (allowedUsernames.length > 0) {
          await supabase.from("hasil_ujian").delete().in("username", allowedUsernames);
          await supabase.from("progres_ujian_siswa").delete().in("username", allowedUsernames);
        }
      }

      return res.status(200).json({ status: "SUCCESS", count: allowedIds.length });
    }

    return res.status(400).json({ status: "ERROR", error: "Action tidak dikenali." });
  } catch (err) {
    return res.status(500).json({ status: "ERROR", error: err.message || "Terjadi kesalahan server." });
  }
}