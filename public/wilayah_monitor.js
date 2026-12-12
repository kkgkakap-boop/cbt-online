/**
 * wilayah_monitor.js
 * Modul frontend untuk admin.html (diletakkan di folder root/frontend, BUKAN folder api/):
 * - Drill-Down Monitoring Wilayah: Kabupaten -> Kecamatan -> Sekolah -> Peserta
 * - Tampilan Token Aktif & Status Tes per Sekolah
 * - Filter Multi-Ruang (Ruang 1, Ruang 2, Ruang 3) & Reset Sesi per siswa
 * - Manajemen Paket Bank Soal (TKA untuk Pusat, SAS mandiri per Sekolah)
 */
window.WilayahMonitor = (() => {
  const state = {
    kabupatenList: [],
    selectedKab: null,
    selectedKec: null,
    selectedSek: null,
    filterRuang: "ALL",
    filterStatus: "ALL",
    searchText: "",
    paketList: []
  };

  function getAuthHeaders() {
    let token =
      sessionStorage.getItem("cbt_session_token") ||
      localStorage.getItem("cbt_session_token") ||
      "";
    if (!token) {
      try {
        const rawSess = sessionStorage.getItem("admin_session") || localStorage.getItem("admin_session");
        if (rawSess) {
          const parsed = JSON.parse(rawSess);
          token = parsed?.authToken || parsed?.token || "";
        }
      } catch (_) {}
    }
    return {
      "Content-Type": "application/json",
      ...(token ? { Authorization: `Bearer ${token}` } : {})
    };
  }

  function statusBadge(statusTes) {
    const map = {
      "SEDANG BERLANGSUNG": "background:#dcfce7;color:#166534;border:1px solid #86efac;",
      "TOKEN AKTIF (SIAP)": "background:#dbeafe;color:#1e40af;border:1px solid #93c5fd;",
      "SELESAI": "background:#f1f5f9;color:#334155;border:1px solid #cbd5e1;",
      "SEBAGIAN SELESAI": "background:#fef9c3;color:#854d0e;border:1px solid #fde047;",
      "BELUM MULAI": "background:#fee2e2;color:#991b1b;border:1px solid #fca5a5;"
    };
    const st = map[statusTes] || map["BELUM MULAI"];
    return `<span style="padding:3px 9px;border-radius:999px;font-size:11px;font-weight:700;${st}">${statusTes}</span>`;
  }

  async function loadMonitoringWilayah(containerId = "wilayahDrilldownContainer") {
    const el = document.getElementById(containerId);
    if (!el) return;
    el.innerHTML = `<div style="padding:18px;color:#64748b;">Memuat data monitoring wilayah & status token...</div>`;

    try {
      const res = await fetch("/api/ujian_2?action=getMonitoringWilayah", { headers: getAuthHeaders() });
      const json = await res.json();
      if (json.status !== "SUCCESS") {
        el.innerHTML = `<div style="padding:16px;color:#b91c1c;">Gagal memuat: ${json.error || "Error"}</div>`;
        return;
      }

      state.kabupatenList = json.kabupatenList || [];

      if (json.role === "SEKOLAH" && state.kabupatenList[0]?.kecamatanList?.[0]?.sekolahList?.[0]) {
        state.selectedKab = state.kabupatenList[0].kabupaten;
        state.selectedKec = state.kabupatenList[0].kecamatanList[0].kecamatan;
        state.selectedSek = state.kabupatenList[0].kecamatanList[0].sekolahList[0].sekolah;
      } else if (json.role === "KABUPATEN" && state.kabupatenList[0]) {
        state.selectedKab = state.kabupatenList[0].kabupaten;
      }

      render(containerId);
    } catch (err) {
      el.innerHTML = `<div style="padding:16px;color:#b91c1c;">Kesalahan jaringan: ${err.message}</div>`;
    }
  }

  function renderBreadcrumb(containerId) {
    const parts = [
      `<a href="javascript:void(0)" onclick="WilayahMonitor.goLevel('KAB','${containerId}')" style="color:#2563eb;font-weight:600;text-decoration:none;">Semua Kabupaten</a>`
    ];
    if (state.selectedKab) {
      parts.push(`<a href="javascript:void(0)" onclick="WilayahMonitor.goLevel('KEC','${containerId}')" style="color:#2563eb;font-weight:600;text-decoration:none;">${state.selectedKab}</a>`);
    }
    if (state.selectedKec) {
      parts.push(`<a href="javascript:void(0)" onclick="WilayahMonitor.goLevel('SEK','${containerId}')" style="color:#2563eb;font-weight:600;text-decoration:none;">Kec. ${state.selectedKec}</a>`);
    }
    if (state.selectedSek) {
      parts.push(`<span style="color:#0f172a;font-weight:700;">${state.selectedSek}</span>`);
    }
    return `<div style="margin-bottom:14px;padding:10px 14px;background:#f8fafc;border:1px solid #e2e8f0;border-radius:8px;font-size:13px;">
      ${parts.join(" &rsaquo; ")}
    </div>`;
  }

  function render(containerId) {
    const el = document.getElementById(containerId);
    if (!el) return;

    const kabObj = state.kabupatenList.find((k) => k.kabupaten === state.selectedKab);
    const kecObj = kabObj?.kecamatanList?.find((c) => c.kecamatan === state.selectedKec);
    const sekObj = kecObj?.sekolahList?.find((s) => s.sekolah === state.selectedSek);

    let html = renderBreadcrumb(containerId);

    // LEVEL 4: DETAIL PESERTA SEKOLAH + FILTER RUANG
    if (sekObj) {
      const ruangKeys = Object.keys(sekObj.ruangBreakdown || {}).sort();
      const filteredPeserta = (sekObj.peserta || []).filter((p) => {
        if (state.filterRuang !== "ALL" && p.ruang !== state.filterRuang) return false;
        if (state.filterStatus !== "ALL" && p.statusKerja !== state.filterStatus) return false;
        if (state.searchText) {
          const q = state.searchText.toLowerCase();
          if (!p.nama.toLowerCase().includes(q) && !p.username.toLowerCase().includes(q)) return false;
        }
        return true;
      });

      const tokenBadges = sekObj.tokenAktif.length > 0
        ? sekObj.tokenAktif.map((t) => `<span style="background:#1e3a8a;color:#fff;padding:4px 10px;border-radius:6px;font-family:monospace;font-size:12px;margin-right:6px;">${t.token} (${t.mapel} - Sesi ${t.sesi})</span>`).join("")
        : `<span style="color:#991b1b;font-weight:600;">Belum ada token aktif</span>`;

      html += `
        <div style="background:#fff;border:1px solid #e2e8f0;border-radius:10px;padding:16px;margin-bottom:14px;">
          <div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:10px;">
            <div>
              <h3 style="margin:0 0 4px 0;font-size:17px;">${sekObj.sekolah}</h3>
              <div style="font-size:12px;color:#64748b;">Kec. ${sekObj.kecamatan} • ${sekObj.kabupaten} • NPSN: ${sekObj.npsn}</div>
            </div>
            <div>${statusBadge(sekObj.statusTes)}</div>
          </div>
          <div style="margin-top:10px;padding-top:10px;border-top:1px dashed #e2e8f0;font-size:13px;">
            <strong>Token Aktif:</strong> ${tokenBadges}
          </div>
          <div style="display:flex;gap:8px;flex-wrap:wrap;margin-top:10px;">
            ${ruangKeys.map((r) => {
              const rb = sekObj.ruangBreakdown[r];
              return `<div style="background:#f1f5f9;padding:6px 12px;border-radius:8px;font-size:12px;">
                <strong>${r}:</strong> ${rb.mengerjakan} Aktif / ${rb.selesai} Selesai / ${rb.total} Total
              </div>`;
            }).join("")}
          </div>
        </div>

        <div style="display:flex;gap:10px;flex-wrap:wrap;margin-bottom:12px;">
          <select onchange="WilayahMonitor.setFilter('filterRuang', this.value, '${containerId}')" style="padding:7px 10px;border:1px solid #cbd5e1;border-radius:6px;">
            <option value="ALL">Semua Ruangan (${sekObj.totalPeserta})</option>
            ${ruangKeys.map((r) => `<option value="${r}" ${state.filterRuang === r ? "selected" : ""}>${r}</option>`).join("")}
          </select>
          <select onchange="WilayahMonitor.setFilter('filterStatus', this.value, '${containerId}')" style="padding:7px 10px;border:1px solid #cbd5e1;border-radius:6px;">
            <option value="ALL">Semua Status</option>
            <option value="SEDANG MENGERJAKAN" ${state.filterStatus === "SEDANG MENGERJAKAN" ? "selected" : ""}>Sedang Mengerjakan</option>
            <option value="SELESAI MENGERJAKAN" ${state.filterStatus === "SELESAI MENGERJAKAN" ? "selected" : ""}>Selesai</option>
            <option value="IDLE" ${state.filterStatus === "IDLE" ? "selected" : ""}>Idle / Belum Mulai</option>
          </select>
          <input type="text" placeholder="Cari nama / username..." value="${state.searchText}"
            oninput="WilayahMonitor.setFilter('searchText', this.value, '${containerId}')"
            style="padding:7px 10px;border:1px solid #cbd5e1;border-radius:6px;min-width:200px;" />
        </div>

        <div style="overflow-x:auto;background:#fff;border:1px solid #e2e8f0;border-radius:8px;">
          <table style="width:100%;border-collapse:collapse;font-size:13px;">
            <thead>
              <tr style="background:#f8fafc;border-bottom:1px solid #e2e8f0;text-align:left;">
                <th style="padding:10px;">No</th>
                <th style="padding:10px;">Username</th>
                <th style="padding:10px;">Nama Peserta</th>
                <th style="padding:10px;">Kelas</th>
                <th style="padding:10px;">Ruang / Sesi</th>
                <th style="padding:10px;">Status</th>
                <th style="padding:10px;">Aksi</th>
              </tr>
            </thead>
            <tbody>
              ${filteredPeserta.map((p, idx) => `
                <tr style="border-bottom:1px solid #f1f5f9;">
                  <td style="padding:9px 10px;">${idx + 1}</td>
                  <td style="padding:9px 10px;font-family:monospace;">${p.username}</td>
                  <td style="padding:9px 10px;font-weight:600;">${p.nama}</td>
                  <td style="padding:9px 10px;">${p.kelas}</td>
                  <td style="padding:9px 10px;"><span style="background:#e0f2fe;color:#0369a1;padding:2px 8px;border-radius:6px;font-weight:600;">${p.ruang}</span> • Sesi ${p.sesi}</td>
                  <td style="padding:9px 10px;">${p.keteranganStatus}</td>
                  <td style="padding:9px 10px;">
                    ${p.isOnline ? `<button onclick="WilayahMonitor.resetSesi('${p.studentId}','${containerId}')" style="background:#f59e0b;color:#fff;border:none;padding:5px 10px;border-radius:6px;cursor:pointer;font-size:12px;">Reset Sesi</button>` : "-"}
                  </td>
                </tr>
              `).join("") || `<tr><td colspan="7" style="padding:16px;text-align:center;color:#64748b;">Tidak ada peserta sesuai filter.</td></tr>`}
            </tbody>
          </table>
        </div>
      `;
      el.innerHTML = html;
      return;
    }

    // LEVEL 3: DAFTAR SEKOLAH DI KECAMATAN + TOKEN AKTIF & STATUS TES
    if (kecObj) {
      html += `
        <div style="overflow-x:auto;background:#fff;border:1px solid #e2e8f0;border-radius:8px;">
          <table style="width:100%;border-collapse:collapse;font-size:13px;">
            <thead>
              <tr style="background:#f8fafc;border-bottom:1px solid #e2e8f0;text-align:left;">
                <th style="padding:10px;">Sekolah</th>
                <th style="padding:10px;">NPSN</th>
                <th style="padding:10px;">Token Aktif</th>
                <th style="padding:10px;">Peserta</th>
                <th style="padding:10px;">Mengerjakan</th>
                <th style="padding:10px;">Selesai</th>
                <th style="padding:10px;">Status Tes</th>
              </tr>
            </thead>
            <tbody>
              ${kecObj.sekolahList.map((s) => {
                const tokText = s.tokenAktif.length > 0
                  ? s.tokenAktif.map((t) => `<span style="background:#dbeafe;color:#1e40af;padding:2px 7px;border-radius:5px;font-family:monospace;font-weight:700;">${t.token}</span> (${t.mapel})`).join("<br>")
                  : `<span style="color:#94a3b8;">-</span>`;
                return `
                  <tr style="border-bottom:1px solid #f1f5f9;">
                    <td style="padding:10px;">
                      <a href="javascript:void(0)" onclick="WilayahMonitor.selectSekolah('${s.sekolah.replace(/'/g, "\\'")}','${containerId}')" style="color:#2563eb;font-weight:700;text-decoration:none;">
                        ${s.sekolah} &rsaquo;
                      </a>
                    </td>
                    <td style="padding:10px;font-family:monospace;">${s.npsn}</td>
                    <td style="padding:10px;">${tokText}</td>
                    <td style="padding:10px;">${s.totalPeserta}</td>
                    <td style="padding:10px;color:#15803d;font-weight:700;">${s.sedangMengerjakan}</td>
                    <td style="padding:10px;">${s.selesaiMengerjakan}</td>
                    <td style="padding:10px;">${statusBadge(s.statusTes)}</td>
                  </tr>
                `;
              }).join("")}
            </tbody>
          </table>
        </div>
      `;
      el.innerHTML = html;
      return;
    }

    // LEVEL 2: DAFTAR KECAMATAN DI KABUPATEN
    if (kabObj) {
      html += `
        <div style="display:grid;grid-template-columns:repeat(auto-fill,minmax(260px,1fr));gap:12px;">
          ${kabObj.kecamatanList.map((c) => `
            <div onclick="WilayahMonitor.selectKecamatan('${c.kecamatan.replace(/'/g, "\\'")}','${containerId}')"
              style="background:#fff;border:1px solid #e2e8f0;border-radius:10px;padding:15px;cursor:pointer;">
              <div style="font-size:15px;font-weight:700;color:#0f172a;margin-bottom:6px;">Kec. ${c.kecamatan}</div>
              <div style="font-size:12px;color:#475569;line-height:1.6;">
                Sekolah: <strong>${c.jumlahSekolah}</strong> • Token Aktif: <strong style="color:#1d4ed8;">${c.sekolahTokenAktif}/${c.jumlahSekolah}</strong><br>
                Peserta: <strong>${c.totalPeserta}</strong> • Aktif: <strong style="color:#15803d;">${c.sedangMengerjakan}</strong> • Selesai: <strong>${c.selesaiMengerjakan}</strong>
              </div>
            </div>
          `).join("")}
        </div>
      `;
      el.innerHTML = html;
      return;
    }

    // LEVEL 1: DAFTAR KABUPATEN (ADMIN PUSAT)
    html += `
      <div style="display:grid;grid-template-columns:repeat(auto-fill,minmax(290px,1fr));gap:14px;">
        ${state.kabupatenList.map((k) => `
          <div onclick="WilayahMonitor.selectKabupaten('${k.kabupaten.replace(/'/g, "\\'")}','${containerId}')"
            style="background:#fff;border:1px solid #cbd5e1;border-radius:10px;padding:18px;cursor:pointer;">
            <div style="font-size:16px;font-weight:700;color:#0f172a;margin-bottom:8px;">${k.kabupaten}</div>
            <div style="font-size:13px;color:#334155;line-height:1.7;">
              Kecamatan: <strong>${k.jumlahKecamatan}</strong> • Sekolah: <strong>${k.jumlahSekolah}</strong><br>
              Sekolah Aktif Token: <strong style="color:#1d4ed8;">${k.sekolahTokenAktif} / ${k.jumlahSekolah}</strong><br>
              Peserta: <strong>${k.totalPeserta}</strong> • Mengerjakan: <strong style="color:#15803d;">${k.sedangMengerjakan}</strong> • Selesai: <strong>${k.selesaiMengerjakan}</strong>
            </div>
          </div>
        `).join("")}
      </div>
    `;
    el.innerHTML = html;
  }

  async function loadPaketBankSoal(containerId = "paketBankSoalContainer") {
    const el = document.getElementById(containerId);
    if (!el) return;
    el.innerHTML = `<div style="padding:12px;color:#64748b;">Memuat daftar paket soal...</div>`;
    try {
      const res = await fetch("/api/ujian_2?action=getPaketBankSoal", { headers: getAuthHeaders() });
      const json = await res.json();
      if (json.status !== "SUCCESS") {
        el.innerHTML = `<div style="padding:12px;color:#b91c1c;">${json.error || "Gagal memuat paket soal."}</div>`;
        return;
      }
      state.paketList = json.paketList || [];
      el.innerHTML = `
        <div style="overflow-x:auto;background:#fff;border:1px solid #e2e8f0;border-radius:8px;">
          <table style="width:100%;border-collapse:collapse;font-size:13px;">
            <thead>
              <tr style="background:#f8fafc;border-bottom:1px solid #e2e8f0;text-align:left;">
                <th style="padding:9px;">Jenis</th>
                <th style="padding:9px;">Pemilik</th>
                <th style="padding:9px;">Kelas</th>
                <th style="padding:9px;">Mapel</th>
                <th style="padding:9px;">Nama Paket</th>
                <th style="padding:9px;">Jumlah Soal</th>
                <th style="padding:9px;">Total Skor</th>
              </tr>
            </thead>
            <tbody>
              ${state.paketList.map((p) => `
                <tr style="border-bottom:1px solid #f1f5f9;">
                  <td style="padding:9px;font-weight:700;">${p.jenisUjian}</td>
                  <td style="padding:9px;">${p.sekolahOwner}</td>
                  <td style="padding:9px;">${p.kelas}</td>
                  <td style="padding:9px;">${p.mapel}</td>
                  <td style="padding:9px;font-family:monospace;">${p.paketSoal}</td>
                  <td style="padding:9px;">${p.jumlahSoal}</td>
                  <td style="padding:9px;">${p.totalSkor}</td>
                </tr>
              `).join("") || `<tr><td colspan="7" style="padding:14px;text-align:center;color:#64748b;">Belum ada paket soal.</td></tr>`}
            </tbody>
          </table>
        </div>
      `;
    } catch (err) {
      el.innerHTML = `<div style="padding:12px;color:#b91c1c;">Error: ${err.message}</div>`;
    }
  }

  return {
    loadMonitoringWilayah,
    loadPaketBankSoal,
    selectKabupaten(kab, cid) { state.selectedKab = kab; state.selectedKec = null; state.selectedSek = null; render(cid); },
    selectKecamatan(kec, cid) { state.selectedKec = kec; state.selectedSek = null; render(cid); },
    selectSekolah(sek, cid) { state.selectedSek = sek; state.filterRuang = "ALL"; state.filterStatus = "ALL"; render(cid); },
    goLevel(lvl, cid) {
      if (lvl === "KAB") { state.selectedKab = null; state.selectedKec = null; state.selectedSek = null; }
      if (lvl === "KEC") { state.selectedKec = null; state.selectedSek = null; }
      if (lvl === "SEK") { state.selectedSek = null; }
      render(cid);
    },
    setFilter(key, val, cid) { state[key] = val; render(cid); },
    async resetSesi(studentId, cid) {
      if (!confirm("Reset sesi siswa ini agar bisa login ulang?")) return;
      const res = await fetch("/api/ujian_2?action=resetSesiSiswa", {
        method: "POST",
        headers: getAuthHeaders(),
        body: JSON.stringify({ studentId })
      });
      const json = await res.json();
      if (json.status === "SUCCESS") loadMonitoringWilayah(cid);
      else alert(json.error || "Gagal reset sesi.");
    }
  };
})();
