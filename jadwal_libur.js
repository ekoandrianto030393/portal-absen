/**
 * jadwal_libur.js
 * Modul Permintaan Jadwal Libur & Dinas Luar (DL) dari Portal Online
 * Terhubung dua arah antara portal-online dan dashboard.html (biometrik).
 */

let globalJadwalLiburList = [];
let jlStatusFilter = 'ALL';
let jlJenisFilter = 'ALL';
window.activeJadwalLiburKode = null;

function formatTanggalIndoCompact(dateStr) {
    if (!dateStr) return '-';
    const clean = String(dateStr).slice(0, 10);
    const parts = clean.split('-').map(Number);
    if (parts.length !== 3 || parts.some(isNaN)) return clean;
    const [y, m, d] = parts;
    const hariList = ['Minggu', 'Senin', 'Selasa', 'Rabu', 'Kamis', 'Jumat', 'Sabtu'];
    const blnList = ['Jan', 'Feb', 'Mar', 'Apr', 'Mei', 'Jun', 'Jul', 'Agu', 'Sep', 'Okt', 'Nov', 'Des'];
    const dt = new Date(y, m - 1, d);
    const hari = hariList[dt.getDay()] || '';
    return `${hari}, ${String(d).padStart(2, '0')} ${blnList[m - 1] || ''} ${y}`;
}

function formatTglKirimIndo(dtStr) {
    if (!dtStr) return '-';
    const raw = String(dtStr).replace('T', ' ').slice(0, 19);
    const [datePart, timePart] = raw.split(' ');
    const dParts = (datePart || '').split('-').map(Number);
    if (dParts.length !== 3 || dParts.some(isNaN)) return raw;
    const [y, m, d] = dParts;
    const hariList = ['Min', 'Sen', 'Sel', 'Kam', 'Jum', 'Sab']; // fallback unused
    const fullHari = ['Minggu', 'Senin', 'Selasa', 'Rabu', 'Kamis', 'Jumat', 'Sabtu'];
    const blnList = ['Jan', 'Feb', 'Mar', 'Apr', 'Mei', 'Jun', 'Jul', 'Agu', 'Sep', 'Okt', 'Nov', 'Des'];
    const dt = new Date(y, m - 1, d);
    const jam = timePart ? timePart.slice(0, 5) : '';
    return {
        hari: fullHari[dt.getDay()] || '',
        tanggal: `${String(d).padStart(2, '0')} ${blnList[m - 1] || ''} ${y}`,
        jam: jam ? `${jam} WIB` : ''
    };
}

function updateJadwalLiburBadges(pendingCount) {
    const sideBadge = document.getElementById('sidebar-jadwal-libur-badge');
    const ovBadge = document.getElementById('overview-jl-badge');
    const cnt = Number(pendingCount || 0);
    if (sideBadge) {
        if (cnt > 0) {
            sideBadge.textContent = cnt;
            sideBadge.classList.remove('hidden');
        } else {
            sideBadge.classList.add('hidden');
        }
    }
    if (ovBadge) {
        if (cnt > 0) {
            ovBadge.textContent = cnt;
            ovBadge.classList.remove('hidden');
        } else {
            ovBadge.classList.add('hidden');
        }
    }
}

async function refreshJadwalLiburBadge() {
    try {
        const res = await fetch(`${API_BASE}/jadwal-libur/permintaan?_t=${Date.now()}`);
        const json = await res.json();
        if (json && json.success && Array.isArray(json.data)) {
            const pendingCount = json.data.filter(r => r.status === 'pending').length;
            updateJadwalLiburBadges(pendingCount);
        }
    } catch (e) {
        // Silent fail untuk polling latar belakang
    }
}

async function loadJadwalLiburRequests(silent = false) {
    const tbody = document.getElementById('table-jadwal-libur-body');
    if (tbody && !silent) {
        tbody.innerHTML = `
            <tr>
                <td colspan="10" class="p-10 text-center text-slate-400">
                    <i class="fa-solid fa-circle-notch fa-spin text-2xl text-emerald-600 mb-2"></i>
                    <div class="text-xs font-bold">Menyinkronkan permintaan dari Portal Online...</div>
                </td>
            </tr>
        `;
    }

    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), 12000);

    try {
        const res = await fetch(`${API_BASE}/jadwal-libur/permintaan?_t=${Date.now()}`, { signal: controller.signal });
        clearTimeout(timeoutId);
        const json = await res.json();
        if (!json.success) throw new Error(json.message || 'Gagal memuat daftar permintaan jadwal libur.');

        globalJadwalLiburList = Array.isArray(json.data) ? json.data : [];
        updateJadwalLiburStats(globalJadwalLiburList);
        renderJadwalLiburTable();

        const syncTimeEl = document.getElementById('jl-last-sync');
        if (syncTimeEl) {
            const nowStr = new Date().toLocaleTimeString('id-ID', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
            syncTimeEl.textContent = `Sinkron terakhir: ${nowStr} WIB`;
        }
        if (typeof loadWeeklyLiburMonitor === 'function') {
            loadWeeklyLiburMonitor(true);
        }
    } catch (e) {
        clearTimeout(timeoutId);
        console.error('Error loadJadwalLiburRequests:', e);
        const msg = e.name === 'AbortError'
            ? 'Koneksi timeout (>12 detik). Server atau database sedang lambat.'
            : e.message;
        if (tbody) {
            tbody.innerHTML = `<tr><td colspan="10" class="p-6 text-center text-rose-600 font-bold"><i class="fa-solid fa-triangle-exclamation mr-2"></i>${escapeHtml(msg)} <button onclick="loadJadwalLiburRequests()" class="ml-3 px-3 py-1 rounded-lg bg-rose-600 text-white text-xs hover:bg-rose-700">Coba Lagi</button></td></tr>`;
        }
    }
}

function updateJadwalLiburStats(list) {
    const pending = list.filter(r => r.status === 'pending').length;
    const libur = list.filter(r => String(r.jenis_pengajuan).toUpperCase() === 'LIBUR').length;
    const dl = list.filter(r => String(r.jenis_pengajuan).toUpperCase() === 'DL').length;
    const processed = list.filter(r => r.status === 'processed').length;

    const setVal = (id, v) => { const el = document.getElementById(id); if (el) el.textContent = v; };
    setVal('jl-stat-pending', `${pending} Permintaan`);
    setVal('jl-stat-libur', `${libur} Pengajuan`);
    setVal('jl-stat-dl', `${dl} Pengajuan`);
    setVal('jl-stat-processed', `${processed} Selesai`);
    updateJadwalLiburBadges(pending);
}

function setJadwalLiburStatusFilter(statusVal) {
    jlStatusFilter = statusVal;
    document.querySelectorAll('.jl-status-btn').forEach(btn => {
        const val = btn.getAttribute('data-status');
        if (val === statusVal) {
            btn.className = 'jl-status-btn px-3 py-1.5 rounded-lg text-xs font-bold bg-emerald-600 text-white shadow-sm transition-all';
        } else {
            btn.className = 'jl-status-btn px-3 py-1.5 rounded-lg text-xs font-bold bg-slate-100 text-slate-600 hover:bg-emerald-50 transition-all';
        }
    });
    renderJadwalLiburTable();
}

function setJadwalLiburJenisFilter(jenisVal) {
    jlJenisFilter = jenisVal;
    renderJadwalLiburTable();
}

function renderJadwalLiburTable() {
    const tbody = document.getElementById('table-jadwal-libur-body');
    if (!tbody) return;

    const searchQ = (document.getElementById('search-jadwal-libur')?.value || '').trim().toLowerCase();

    let rows = globalJadwalLiburList.filter(r => {
        if (jlStatusFilter !== 'ALL' && r.status !== jlStatusFilter) return false;
        if (jlJenisFilter !== 'ALL' && String(r.jenis_pengajuan).toUpperCase() !== jlJenisFilter) return false;
        if (searchQ) {
            const hay = `${r.id_karyawan || ''} ${r.nama || ''} ${r.jabatan || ''} ${r.keterangan || ''} ${r.hari_diajukan || ''} ${r.tanggal_diajukan || ''}`.toLowerCase();
            if (!hay.includes(searchQ)) return false;
        }
        return true;
    });

    // Urutkan pending di atas, lalu tanggal kirim terbaru
    const rankOrder = { 'pending': 0, 'processed': 1, 'rejected': 2 };
    rows.sort((a, b) => {
        const ra = rankOrder[a.status] ?? 9;
        const rb = rankOrder[b.status] ?? 9;
        if (ra !== rb) return ra - rb;
        return String(b.tanggal_kirim || '').localeCompare(String(a.tanggal_kirim || ''));
    });

    if (rows.length === 0) {
        tbody.innerHTML = `
            <tr>
                <td colspan="10" class="p-14 text-center text-slate-400 bg-slate-50/40">
                    <i class="fa-regular fa-calendar-xmark text-4xl text-slate-300 mb-3 block"></i>
                    <p class="font-bold text-sm text-slate-500">Belum Ada Permintaan Jadwal Libur / DL</p>
                    <p class="text-xs text-slate-400 mt-1">Permintaan yang dikirim pegawai dari Portal Online akan otomatis muncul di sini.</p>
                </td>
            </tr>
        `;
        return;
    }

    tbody.innerHTML = rows.map((r, idx) => {
        const isDL = String(r.jenis_pengajuan).toUpperCase() === 'DL';
        const isPending = r.status === 'pending';
        const isProcessed = r.status === 'processed';

        const jenisBadge = isDL
            ? `<span class="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[10px] font-black uppercase bg-sky-100 text-sky-800 border border-sky-300 shadow-xs"><i class="fa-solid fa-car-side"></i> Dinas Luar (DL)</span>`
            : `<span class="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[10px] font-black uppercase bg-cyan-100 text-cyan-800 border border-cyan-300 shadow-xs"><i class="fa-solid fa-mug-hot"></i> Jadwal Libur</span>`;

        const tglFormatted = formatTanggalIndoCompact(r.tanggal_diajukan);
        const jamSub = (isDL && (r.jam_masuk || r.jam_pulang))
            ? `<div class="text-[10px] font-mono font-bold text-sky-700 mt-0.5"><i class="fa-regular fa-clock mr-1"></i>${escapeHtml(r.jam_masuk || '07:30')} - ${escapeHtml(r.jam_pulang || '14:00')} WIB</div>`
            : '';

        const kirimInfo = formatTglKirimIndo(r.tanggal_kirim);
        const kirimHtml = `
            <div class="text-[11px] font-bold text-slate-700">${escapeHtml(kirimInfo.tanggal || '-')}</div>
            <div class="text-[10px] text-slate-500 font-mono">${escapeHtml(kirimInfo.hari)}${kirimInfo.jam ? ' • ' + escapeHtml(kirimInfo.jam) : ''}</div>
        `;

        let statusBadge = '';
        if (isPending) {
            statusBadge = `<span class="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[10px] font-black uppercase bg-amber-100 text-amber-800 border border-amber-300"><span class="w-1.5 h-1.5 rounded-full bg-amber-500 animate-pulse"></span>Menunggu Input</span>`;
        } else if (isProcessed) {
            statusBadge = `<span class="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[10px] font-black uppercase bg-emerald-100 text-emerald-800 border border-emerald-300"><i class="fa-solid fa-circle-check"></i>Sudah Diinput</span>`;
        } else {
            statusBadge = `<span class="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[10px] font-black uppercase bg-rose-100 text-rose-700 border border-rose-300"><i class="fa-solid fa-circle-xmark"></i>Ditolak</span>`;
        }

        const absenNowPill = r.absen_status_di_tanggal
            ? `<div class="mt-0.5 text-[9px] font-bold text-teal-700"><i class="fa-solid fa-database mr-1"></i>Absensi saat ini: ${escapeHtml(r.absen_status_di_tanggal)}</div>`
            : '';

        const rowHighlight = isPending
            ? 'bg-amber-50/35 hover:bg-emerald-50/70'
            : 'bg-white hover:bg-slate-50';

        const actionBtns = `
            <div class="flex items-center justify-center gap-1.5">
                <button type="button" onclick="event.stopPropagation(); openManualFromJadwalRequest('${escapeHtml(r.kode_permintaan)}')"
                    class="px-3 py-1.5 rounded-lg text-[11px] font-extrabold shadow-sm transition-all hover:-translate-y-0.5 flex items-center gap-1 ${isPending ? 'bg-emerald-600 hover:bg-emerald-700 text-white' : 'bg-teal-50 hover:bg-teal-100 text-teal-800 border border-teal-200'}"
                    title="Buka Modal Input Manual untuk Pengajuan Ini">
                    <i class="fa-solid fa-pen-to-square"></i> ${isPending ? 'Input Manual' : 'Input Ulang'}
                </button>
                ${isPending ? `
                    <button type="button" onclick="rejectJadwalLiburRequest(event, '${escapeHtml(r.kode_permintaan)}', '${escapeHtml(r.nama || r.id_karyawan)}')"
                        class="px-2.5 py-1.5 rounded-lg bg-rose-50 hover:bg-rose-600 text-rose-600 hover:text-white border border-rose-200 text-[11px] font-bold transition-all"
                        title="Tolak Permintaan">
                        <i class="fa-solid fa-xmark"></i>
                    </button>
                ` : ''}
                <button type="button" onclick="deleteJadwalLiburRequest(event, '${escapeHtml(r.kode_permintaan)}', '${escapeHtml(r.nama || r.id_karyawan)}')"
                    class="px-2 py-1.5 rounded-lg bg-slate-100 hover:bg-rose-600 text-slate-500 hover:text-white text-[11px] font-bold transition-all"
                    title="Hapus Riwayat Permintaan">
                    <i class="fa-solid fa-trash-can"></i>
                </button>
            </div>
        `;

        return `
            <tr onclick="openManualFromJadwalRequest('${escapeHtml(r.kode_permintaan)}')"
                class="${rowHighlight} cursor-pointer transition-colors group border-b border-slate-100"
                title="Klik baris ini untuk langsung membuka Input Manual">
                <td class="px-3 py-2 text-center font-bold text-slate-500">${idx + 1}</td>
                <td class="px-3 py-2 font-mono font-black text-teal-800">${escapeHtml(r.id_karyawan)}</td>
                <td class="px-4 py-2">
                    <div class="font-extrabold text-slate-900 group-hover:text-emerald-700 transition-colors">${escapeHtml(r.nama || r.id_karyawan)}</div>
                    <div class="text-[9px] text-emerald-600 font-bold opacity-80"><i class="fa-solid fa-hand-pointer mr-1"></i>Klik untuk Input Manual</div>
                </td>
                <td class="px-3 py-2 font-semibold text-slate-600 uppercase text-[11px]">${escapeHtml(r.jabatan || 'Staf')}</td>
                <td class="px-3 py-2 whitespace-nowrap">${jenisBadge}</td>
                <td class="px-4 py-2 whitespace-nowrap">
                    <div class="font-black text-slate-900 text-xs">${escapeHtml(tglFormatted)}</div>
                    <div class="text-[10px] font-bold text-slate-400">Tahun: ${escapeHtml(String(r.tahun_diajukan || String(r.tanggal_diajukan || '').slice(0, 4)))}</div>
                    ${jamSub}
                    ${absenNowPill}
                </td>
                <td class="px-3 py-2 max-w-[210px]"><span class="text-xs text-slate-700 font-medium break-words">${escapeHtml(r.keterangan || '-')}</span></td>
                <td class="px-3 py-2 whitespace-nowrap">${kirimHtml}</td>
                <td class="px-3 py-2 text-center whitespace-nowrap">${statusBadge}</td>
                <td class="px-3 py-2 text-center whitespace-nowrap">${actionBtns}</td>
            </tr>
        `;
    }).join('');
}

async function openManualFromJadwalRequest(kodePermintaan) {
    const req = globalJadwalLiburList.find(r => r.kode_permintaan === kodePermintaan);
    if (!req) return;

    // 1. Buka modal Input Manual bawaan dashboard
    if (typeof openManualModal === 'function') {
        await openManualModal();
    }

    // 2. Simpan kode permintaan agar saat Simpan diklik, otomatis status jadi 'processed'
    window.activeJadwalLiburKode = req.kode_permintaan;

    // 3. Tampilkan banner info konteks permintaan di atas modal Input Manual
    const ctxEl = document.getElementById('manual-jadwal-context');
    if (ctxEl) {
        const kirimInfo = formatTglKirimIndo(req.tanggal_kirim);
        const jenisLabel = String(req.jenis_pengajuan).toUpperCase() === 'DL' ? 'Dinas Luar (DL)' : 'Jadwal Libur';
        ctxEl.innerHTML = `
            <div class="flex items-start gap-2">
                <i class="fa-solid fa-calendar-check text-emerald-600 mt-0.5 text-sm"></i>
                <div class="text-[11px] leading-snug">
                    <div class="font-black text-emerald-950 uppercase tracking-wide">Permintaan dari Portal Online: ${escapeHtml(jenisLabel)}</div>
                    <div class="font-semibold text-emerald-800 mt-0.5">${escapeHtml(req.nama || req.id_karyawan)} • ${escapeHtml(formatTanggalIndoCompact(req.tanggal_diajukan))}</div>
                    <div class="text-[10px] text-emerald-700 mt-0.5">Dikirim: ${escapeHtml(kirimInfo.tanggal)} ${kirimInfo.jam ? '• ' + escapeHtml(kirimInfo.jam) : ''}</div>
                </div>
            </div>
        `;
        ctxEl.classList.remove('hidden');
    }

    // 4. Pilih Pegawai secara otomatis (case-insensitive)
    const select = document.getElementById('manual-emp-select');
    if (select) {
        const targetOpt = Array.from(select.options).find(o => String(o.value).trim().toLowerCase() === String(req.id_karyawan).trim().toLowerCase());
        if (targetOpt) {
            select.value = targetOpt.value;
        } else {
            const opt = document.createElement('option');
            opt.value = req.id_karyawan;
            opt.text = `${req.nama || req.id_karyawan} (${req.jabatan || '-'})`;
            select.appendChild(opt);
            select.value = req.id_karyawan;
        }
    }

    // 5. Pilih Jenis Status ('LIBUR' atau 'DL') & tampilkan/sembunyikan input jam
    const typeSelect = document.getElementById('manual-type');
    const isDL = String(req.jenis_pengajuan).toUpperCase() === 'DL';
    if (typeSelect) {
        typeSelect.value = isDL ? 'DL' : 'LIBUR';
        if (typeof typeSelect.onchange === 'function') typeSelect.onchange();
    }

    // 6. Isi Tanggal Diajukan (YYYY-MM-DD)
    const dateInput = document.getElementById('manual-date');
    if (dateInput && req.tanggal_diajukan) {
        dateInput.value = String(req.tanggal_diajukan).slice(0, 10);
    }

    // 7. Isi Jam Kerja jika DL
    if (isDL) {
        const jmEl = document.getElementById('manual-jam-masuk');
        const jkEl = document.getElementById('manual-jam-keluar');
        const sc = (typeof systemConfig !== 'undefined' && systemConfig) ? systemConfig : {};
        const defaultMasuk = String(sc.jam_kerja_mulai || '08:00').slice(0, 5);
        let defaultPulang = String(sc.jam_pulang_start || '13:00').slice(0, 5);
        if (req.tanggal_diajukan) {
            const [y, m, d] = String(req.tanggal_diajukan).slice(0, 10).split('-').map(Number);
            const dow = new Date(y, m - 1, d).getDay();
            if (dow === 5) defaultPulang = String(sc.jam_pulang_jumat || '12:50').slice(0, 5);
            else if (dow === 6) defaultPulang = String(sc.jam_pulang_sabtu || '12:00').slice(0, 5);
        }
        if (jmEl) jmEl.value = (req.jam_masuk && String(req.jam_masuk).slice(0, 5)) || defaultMasuk;
        if (jkEl) jkEl.value = (req.jam_pulang && String(req.jam_pulang).slice(0, 5)) || defaultPulang;
    }

    // 8. Isi Keterangan
    const descEl = document.getElementById('manual-desc');
    if (descEl) {
        const defaultKet = isDL ? 'Dinas Luar (Permintaan Portal Online)' : 'Jadwal Libur (Permintaan Portal Online)';
        descEl.value = req.keterangan && req.keterangan.trim() ? req.keterangan.trim() : defaultKet;
    }
}

window.markJadwalLiburProcessed = async function(kodePermintaan) {
    if (!kodePermintaan) return;
    try {
        await fetch(`${API_BASE}/jadwal-libur/permintaan/${encodeURIComponent(kodePermintaan)}/status`, {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ status: 'processed' })
        });
    } catch (e) {
        console.error('Gagal update status permintaan jadwal libur:', e);
    }
};

async function rejectJadwalLiburRequest(event, kodePermintaan, nama) {
    if (event) event.stopPropagation();
    if (!confirm(`Tolak permintaan jadwal libur / DL dari "${nama}"?`)) return;

    try {
        const res = await fetch(`${API_BASE}/jadwal-libur/permintaan/${encodeURIComponent(kodePermintaan)}/status`, {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ status: 'rejected' })
        });
        const json = await res.json();
        if (json.success) {
            showToast(`Permintaan dari ${nama} ditandai ditolak.`, 'info');
            await loadJadwalLiburRequests(true);
        } else {
            showToast(json.message || 'Gagal menolak permintaan.', 'error');
        }
    } catch (e) {
        showToast('Gagal menghubungi server: ' + e.message, 'error');
    }
}

async function deleteJadwalLiburRequest(event, kodePermintaan, nama) {
    if (event) event.stopPropagation();
    if (!confirm(`Hapus riwayat permintaan dari "${nama}" dari tabel?`)) return;

    try {
        const res = await fetch(`${API_BASE}/jadwal-libur/permintaan/${encodeURIComponent(kodePermintaan)}`, {
            method: 'DELETE'
        });
        const json = await res.json();
        if (json.success) {
            showToast('Riwayat permintaan berhasil dihapus.', 'success');
            await loadJadwalLiburRequests(true);
        } else {
            showToast(json.message || 'Gagal menghapus.', 'error');
        }
    } catch (e) {
        showToast('Gagal menghubungi server: ' + e.message, 'error');
    }
}

// =========================================================================
// MONITOR JATAH LIBUR MINGGUAN (1 HARI / MINGGU • TETAP DIANGGAP MASUK)
// =========================================================================
let cachedWeeklyShiftMap = null;
let cachedWeeklyMonitorRows = [];
let cachedWeeklyDays = [];

function getLocalTodayIsoWib() {
    const d = new Date();
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function getWeekMonToSatDays(anchorIso) {
    const clean = String(anchorIso || getLocalTodayIsoWib()).slice(0, 10);
    const [y, m, d] = clean.split('-').map(Number);
    const dt = (y && m && d) ? new Date(y, m - 1, d) : new Date();
    const dow = dt.getDay(); // 0=Min, 1=Sen ... 6=Sab
    const diffToMon = dow === 0 ? -6 : (1 - dow);
    const mon = new Date(dt.getFullYear(), dt.getMonth(), dt.getDate() + diffToMon);
    const shortDays = ['Min', 'Sen', 'Sel', 'Rab', 'Kam', 'Jum', 'Sab'];
    const fullDays = ['Minggu', 'Senin', 'Selasa', 'Rabu', 'Kamis', 'Jumat', 'Sabtu'];
    const blnShort = ['Jan', 'Feb', 'Mar', 'Apr', 'Mei', 'Jun', 'Jul', 'Agu', 'Sep', 'Okt', 'Nov', 'Des'];

    const out = [];
    for (let i = 0; i < 6; i++) {
        const cur = new Date(mon.getFullYear(), mon.getMonth(), mon.getDate() + i);
        const iso = `${cur.getFullYear()}-${String(cur.getMonth() + 1).padStart(2, '0')}-${String(cur.getDate()).padStart(2, '0')}`;
        out.push({
            iso,
            year: cur.getFullYear(),
            month: cur.getMonth() + 1,
            dayNum: cur.getDate(),
            periode: iso.slice(0, 7),
            dow: cur.getDay(),
            shortHari: shortDays[cur.getDay()],
            fullHari: fullDays[cur.getDay()],
            labelCol: `${shortDays[cur.getDay()]}, ${String(cur.getDate()).padStart(2, '0')} ${blnShort[cur.getMonth()]}`
        });
    }
    return out;
}

window.resolveDefaultShiftHoursForWeekly = function (idKaryawan, tanggalStr) {
    const sc = (typeof systemConfig !== 'undefined' && systemConfig) ? systemConfig : {};
    const shiftCode = (cachedWeeklyShiftMap && idKaryawan && cachedWeeklyShiftMap[String(idKaryawan).toLowerCase()]) || 'PAGI';
    if (shiftCode === 'SORE') return { shiftCode, jamMasuk: '14:00', jamKeluar: '20:00' };
    if (shiftCode === 'MALAM') return { shiftCode, jamMasuk: '20:00', jamKeluar: '07:30' };

    const jm = String(sc.jam_kerja_mulai || '08:00:00').slice(0, 5);
    let jk = String(sc.jam_pulang_start || '13:00:00').slice(0, 5);
    if (tanggalStr) {
        const [y, m, d] = String(tanggalStr).slice(0, 10).split('-').map(Number);
        if (y && m && d) {
            const dow = new Date(y, m - 1, d).getDay();
            if (dow === 5) jk = String(document.getElementById('conf-jam-pulang-jumat')?.value || sc.jam_pulang_jumat || '12:50').slice(0, 5);
            else if (dow === 6) jk = String(document.getElementById('conf-jam-pulang-sabtu')?.value || sc.jam_pulang_sabtu || '12:00').slice(0, 5);
        }
    }
    return { shiftCode, jamMasuk: jm, jamKeluar: jk };
};

window.switchJadwalLiburTab = function (mode) {
    const isMingguan = mode === 'mingguan';
    const pPortal = document.getElementById('panel-jl-portal');
    const pMingguan = document.getElementById('panel-jl-mingguan');
    const bPortal = document.getElementById('btn-jl-tab-portal');
    const bMingguan = document.getElementById('btn-jl-tab-mingguan');

    if (pPortal) pPortal.classList.toggle('hidden', isMingguan);
    if (pMingguan) pMingguan.classList.toggle('hidden', !isMingguan);
    if (bPortal) {
        bPortal.className = isMingguan
            ? 'px-3.5 py-2 rounded-lg text-xs font-bold bg-slate-100 text-slate-700 hover:bg-slate-200/80 transition-all flex items-center gap-2'
            : 'px-3.5 py-2 rounded-lg text-xs font-bold bg-slate-900 text-white shadow-xs transition-all flex items-center gap-2';
    }
    if (bMingguan) {
        bMingguan.className = isMingguan
            ? 'px-3.5 py-2 rounded-lg text-xs font-bold bg-slate-900 text-white shadow-xs transition-all flex items-center gap-2'
            : 'px-3.5 py-2 rounded-lg text-xs font-bold bg-slate-100 text-slate-700 hover:bg-slate-200/80 transition-all flex items-center gap-2';
    }
    if (isMingguan && typeof loadWeeklyLiburMonitor === 'function') {
        const monthEl = document.getElementById('jl-month-filter');
        if (monthEl && !monthEl.value) {
            const today = new Date();
            monthEl.value = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, '0')}`;
        }
        loadWeeklyLiburMonitor(false);
    }
};

window.setWeeklyMonitorToday = function () {
    const el = document.getElementById('jl-weekly-anchor');
    if (el) el.value = getLocalTodayIsoWib();
    const monthEl = document.getElementById('jl-month-filter');
    if (monthEl) {
        const today = new Date();
        monthEl.value = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, '0')}`;
    }
    loadWeeklyLiburMonitor(false);
};

window.shiftWeeklyMonitor = function (weekOffset) {
    const el = document.getElementById('jl-weekly-anchor');
    const cur = (el && el.value) ? el.value : getLocalTodayIsoWib();
    const [y, m, d] = cur.split('-').map(Number);
    const dt = new Date(y, m - 1, d + (Number(weekOffset || 0) * 7));
    const monthFilterEl = document.getElementById('jl-month-filter');
    if (monthFilterEl && monthFilterEl.value) {
        const [fy, fm] = monthFilterEl.value.split('-').map(Number);
        const monday = new Date(dt.getFullYear(), dt.getMonth(), dt.getDate());
        const dow = monday.getDay();
        const diffToMon = dow === 0 ? -6 : (1 - dow);
        monday.setDate(monday.getDate() + diffToMon);
        const saturday = new Date(monday.getFullYear(), monday.getMonth(), monday.getDate() + 5);
        if (saturday.getFullYear() < fy || (saturday.getFullYear() === fy && saturday.getMonth() + 1 < fm)) {
            monday.setDate(monday.getDate() + 7);
        }
        if (monday.getFullYear() > fy || (monday.getFullYear() === fy && monday.getMonth() + 1 > fm)) {
            return;
        }
        const snapIso = `${monday.getFullYear()}-${String(monday.getMonth() + 1).padStart(2, '0')}-${String(monday.getDate()).padStart(2, '0')}`;
        if (el) el.value = snapIso;
    } else {
        const nextIso = `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, '0')}-${String(dt.getDate()).padStart(2, '0')}`;
        if (el) el.value = nextIso;
    }
    loadWeeklyLiburMonitor(false);
};

window.onWeeklyMonthFilterChange = function () {
    const monthEl = document.getElementById('jl-month-filter');
    const anchorEl = document.getElementById('jl-weekly-anchor');
    if (!monthEl || !monthEl.value) {
        loadWeeklyLiburMonitor(false);
        return;
    }
    const [fy, fm] = monthEl.value.split('-').map(Number);
    const today = new Date();
    let anchorDate;
    if (today.getFullYear() === fy && today.getMonth() + 1 === fm) {
        anchorDate = new Date(today.getFullYear(), today.getMonth(), today.getDate());
    } else {
        anchorDate = new Date(fy, fm - 1, 1);
    }
    const dow = anchorDate.getDay();
    const diffToMon = dow === 0 ? -6 : (1 - dow);
    anchorDate.setDate(anchorDate.getDate() + diffToMon);
    const anchorIso = `${anchorDate.getFullYear()}-${String(anchorDate.getMonth() + 1).padStart(2, '0')}-${String(anchorDate.getDate()).padStart(2, '0')}`;
    if (anchorEl) anchorEl.value = anchorIso;
    loadWeeklyLiburMonitor(false);
};

window.clearWeeklyMonthFilter = function () {
    const monthEl = document.getElementById('jl-month-filter');
    if (monthEl) monthEl.value = '';
    const anchorEl = document.getElementById('jl-weekly-anchor');
    if (anchorEl) anchorEl.value = getLocalTodayIsoWib();
    loadWeeklyLiburMonitor(false);
};

function isWeeklyLeaveDay(cell) {
    if (!cell) return false;
    const st = String(cell.status || '').toUpperCase();
    const ket = String(cell.keterangan || '');
    if (st === 'LIBUR') return true;
    if ((st === 'HADIR' || st === 'HADIR_MANUAL') && /(jatah\s*libur|jadwal\s*libur|libur\s*mingguan|pengganti\s*libur|\[jatah\s*libur)/i.test(ket)) {
        return true;
    }
    return false;
}

window.loadWeeklyLiburMonitor = async function (silent = false) {
    const anchorEl = document.getElementById('jl-weekly-anchor');
    if (anchorEl && !anchorEl.value) {
        anchorEl.value = getLocalTodayIsoWib();
    }
    const anchorIso = (anchorEl && anchorEl.value) ? anchorEl.value : getLocalTodayIsoWib();
    const weekDays = getWeekMonToSatDays(anchorIso);

    const monthFilterEl = document.getElementById('jl-month-filter');
    const activeMonth = (monthFilterEl && monthFilterEl.value) ? monthFilterEl.value : null;
    if (activeMonth) {
        const [fy, fm] = activeMonth.split('-').map(Number);
        weekDays.forEach(wd => {
            wd.outOfMonth = !(wd.year === fy && wd.month === fm);
        });
    } else {
        weekDays.forEach(wd => { wd.outOfMonth = false; });
    }

    cachedWeeklyDays = weekDays;

    weekDays.forEach((wd, i) => {
        const th = document.getElementById(`jl-wk-th-${i + 1}`);
        if (th) {
            th.textContent = wd.labelCol;
            if (wd.outOfMonth) {
                th.classList.add('text-slate-300');
                th.classList.remove('text-slate-700');
            } else {
                th.classList.remove('text-slate-300');
                th.classList.add('text-slate-700');
            }
        }
    });
    const rangeLbl = document.getElementById('jl-weekly-range-label');
    if (rangeLbl && weekDays.length === 6) {
        const inMonthDays = weekDays.filter(wd => !wd.outOfMonth);
        const monthTag = activeMonth ? ` • Bulan: ${inMonthDays[0] ? inMonthDays[0].fullHari.slice(0, 3) : ''} ${weekDays[0].year === weekDays[5].year ? weekDays[0].year : ''}` : '';
        rangeLbl.textContent = `Pekan: ${weekDays[0].labelCol} s.d. ${weekDays[5].labelCol} ${weekDays[5].year}${monthTag}`;
    }

    const tbody = document.getElementById('table-jatah-mingguan-body');
    if (tbody && !silent) {
        tbody.innerHTML = `<tr><td colspan="10" class="p-8 text-center text-slate-400"><i class="fa-solid fa-circle-notch fa-spin text-xl text-blue-700 mr-2"></i>Memeriksa status jatah libur 1x/minggu seluruh pegawai...</td></tr>`;
    }

    try {
        const periods = [...new Set(weekDays.filter(d => !d.outOfMonth).map(d => d.periode))];
        const matrixReqs = periods.map(p => fetch(`${API_BASE}/absensi/bulanan/matrix?periode=${encodeURIComponent(p)}&_t=${Date.now()}`).then(r => r.json()));
        const [matrixResults, shiftsRes, aksesRes] = await Promise.all([
            Promise.all(matrixReqs),
            fetch(`${API_BASE}/shifts?_t=${Date.now()}`).then(r => r.json()).catch(() => null),
            fetch(`${API_BASE}/akses-scan-portal?_t=${Date.now()}`).then(r => r.json()).catch(() => null)
        ]);

        const periodMatrixMap = {};
        periods.forEach((p, idx) => {
            const j = matrixResults[idx];
            const list = (j && Array.isArray(j.data)) ? j.data : (j && Array.isArray(j.matrix) ? j.matrix : []);
            periodMatrixMap[p] = new Map(list.map(emp => [String(emp.id_karyawan || '').toLowerCase(), emp]));
        });

        cachedWeeklyShiftMap = {};
        if (shiftsRes && shiftsRes.success && Array.isArray(shiftsRes.data)) {
            shiftsRes.data.forEach(s => {
                cachedWeeklyShiftMap[String(s.id_karyawan || '').toLowerCase()] = String(s.shift_code || 'PAGI').toUpperCase();
            });
        }

        const autoPortalMap = new Map();
        if (aksesRes && aksesRes.success && Array.isArray(aksesRes.data)) {
            aksesRes.data.forEach(a => {
                if (Number(a.aktif) === 1) {
                    autoPortalMap.set(String(a.id_karyawan || '').toLowerCase(), a);
                }
            });
        }

        const portalReqMap = new Map();
        (globalJadwalLiburList || []).forEach(req => {
            if (String(req.jenis_pengajuan).toUpperCase() === 'LIBUR') {
                portalReqMap.set(`${String(req.id_karyawan || '').toLowerCase()}|${String(req.tanggal_diajukan || '').slice(0, 10)}`, req);
            }
        });

        // Kumpulkan daftar pegawai dari bulan pertama (urutan no_urut ASC, nama ASC)
        const extractList = (resObj) => (resObj && Array.isArray(resObj.data)) ? resObj.data : (resObj && Array.isArray(resObj.matrix) ? resObj.matrix : []);
        const list0 = extractList(matrixResults[0]);
        const list1 = extractList(matrixResults[1]);
        const baseEmployees = list0.length > 0 ? list0 : list1;

        const todayIso = getLocalTodayIsoWib();
        let belumInputTotal = 0;

        cachedWeeklyMonitorRows = baseEmployees.map((emp, idx) => {
            const empKey = String(emp.id_karyawan || '').toLowerCase();
            const liburDates = [];
            const alpaDates = [];
            const manualNonTagDates = [];
            const dayCells = weekDays.map(wd => {
                if (wd.outOfMonth) {
                    return { wd, type: 'OUT_OF_MONTH', cell: null, portalReq: null };
                }
                const empPeriodObj = periodMatrixMap[wd.periode]?.get(empKey);
                const cell = empPeriodObj && empPeriodObj.hari ? empPeriodObj.hari[wd.dayNum] : null;
                const portalReq = portalReqMap.get(`${empKey}|${wd.iso}`);
                const isFuture = wd.iso > todayIso;

                if (!cell) {
                    return { wd, type: isFuture ? 'FUTURE' : 'NO_DATA', cell: null, portalReq };
                }

                const st = String(cell.status || '').toUpperCase();
                if (st === 'ALPA') {
                    alpaDates.push(wd);
                    return { wd, type: 'ALPA', cell, portalReq };
                }
                if (isWeeklyLeaveDay(cell)) {
                    liburDates.push({ wd, asStatusLibur: st === 'LIBUR', cell });
                    return { wd, type: st === 'LIBUR' ? 'LIBUR_NON_HADIR' : 'LIBUR_HADIR', cell, portalReq };
                }
                if (st === 'HADIR' || st === 'HADIR_MANUAL') {
                    const ket = String(cell.keterangan || '');
                    const isLikelyManual = /manual|koreksi|portal/i.test(ket) || (String(cell.jam_masuk || '') === '07:30:00' && ket.length > 0);
                    if (isLikelyManual) manualNonTagDates.push(wd);
                    return { wd, type: isLikelyManual ? 'HADIR_MANUAL_OTHER' : 'HADIR', cell, portalReq };
                }
                return { wd, type: 'OTHER', cell, portalReq };
            });

            const liburCount = liburDates.length;
            let weeklyStatus = 'BELUM_AMBIL';
            if ((liburCount >= 1 && alpaDates.length > 0) || liburCount > 1) {
                weeklyStatus = 'OVER_JATAH';
            } else if (liburCount === 0 && alpaDates.length > 0) {
                weeklyStatus = 'BELUM_INPUT_ALPA';
                belumInputTotal++;
            } else if (liburCount === 1) {
                weeklyStatus = 'SUDAH_DIINPUT';
            }

            return {
                no: idx + 1,
                id_karyawan: emp.id_karyawan,
                nama: emp.nama,
                jabatan: emp.jabatan || 'Staf',
                shiftCode: cachedWeeklyShiftMap[empKey] || 'PAGI',
                autoPortal: autoPortalMap.get(empKey) || null,
                dayCells,
                liburDates,
                alpaDates,
                manualNonTagDates,
                weeklyStatus
            };
        });

        const alertBadge = document.getElementById('jl-mingguan-alpa-badge');
        if (alertBadge) {
            if (belumInputTotal > 0) {
                alertBadge.textContent = `${belumInputTotal} Belum Input`;
                alertBadge.classList.remove('hidden');
            } else {
                alertBadge.classList.add('hidden');
            }
        }

        if (!tbody) return;
        if (cachedWeeklyMonitorRows.length === 0) {
            tbody.innerHTML = '<tr><td colspan="10" class="p-10 text-center text-slate-400">Tidak ada data pegawai pada pekan ini.</td></tr>';
            return;
        }

        tbody.innerHTML = cachedWeeklyMonitorRows.map((row) => {
            const statusMeta = {
                BELUM_INPUT_ALPA: {
                    label: `Belum Input (${row.alpaDates.length} Alpa)`,
                    cls: 'badge-pro-amber',
                    hint: 'Kemungkinan libur belum diinput'
                },
                OVER_JATAH: {
                    label: `Over-Jatah (${row.liburDates.length}/1 + ${row.alpaDates.length}A)`,
                    cls: 'badge-pro-rose',
                    hint: 'Jatah 1x sudah terpakai!'
                },
                SUDAH_DIINPUT: {
                    label: `Sudah Diinput (${row.liburDates.length}/1)`,
                    cls: 'badge-pro-emerald',
                    hint: row.liburDates[0] ? `${row.liburDates[0].wd.shortHari} Dianggap Hadir` : 'Aman'
                },
                BELUM_AMBIL: {
                    label: 'Belum Libur (0/1)',
                    cls: 'badge-pro-blue',
                    hint: 'Masuk fisik penuh s.d. hari ini'
                }
            }[row.weeklyStatus];

            const dayTds = row.dayCells.map(dc => {
                const { wd, type, cell, portalReq } = dc;
                const safeId = escapeHtml(row.id_karyawan);
                const safeNama = escapeHtml(row.nama);

                if (type === 'FUTURE' || wd.outOfMonth) {
                    return `<td class="px-1.5 py-2 text-center text-slate-300 font-mono text-[10px]">${wd.outOfMonth && type !== 'FUTURE' ? '<span title="Di luar bulan yang difilter">—</span>' : '-'}</td>`;
                }
                if (type === 'NO_DATA') {
                    return `<td class="px-1.5 py-2 text-center">
                        <button type="button" onclick="openManualForWeeklyDate('${safeId}','${wd.iso}',true)"
                            class="px-1.5 py-1 rounded border border-dashed border-slate-200 hover:border-blue-400 text-[10px] text-slate-400 hover:text-blue-700 font-mono"
                            title="Tidak ada scan mesin pada ${wd.labelCol}. Klik untuk input manual">Kosong</button>
                    </td>`;
                }
                if (type === 'ALPA') {
                    const isOver = row.liburDates.length >= 1;
                    const portalTag = portalReq ? `<div class="text-[8.5px] text-blue-700 font-bold">Ada Ajuan</div>` : '';
                    return `<td class="px-1.5 py-2 text-center">
                        <button type="button" onclick="quickSetWeeklyLiburAsHadir('${safeId}','${safeNama}','${wd.iso}',${isOver})"
                            class="w-full px-1.5 py-1 rounded-md border text-[10px] font-extrabold transition-all shadow-xs ${isOver
                                ? 'bg-rose-50 hover:bg-rose-600 text-rose-700 hover:text-white border-rose-300'
                                : 'bg-amber-50 hover:bg-emerald-600 text-amber-800 hover:text-white border-amber-300'}"
                            title="${isOver ? 'PERINGATAN: Jatah 1x minggu ini sudah dipakai! Klik hanya jika yakin tetap input.' : 'Klik untuk tandai Jatah Libur 1x/minggu (Tetap Dianggap Masuk HADIR)'}">
                            ${isOver ? 'Alpa!' : '+ Set Hadir'}
                        </button>${portalTag}
                    </td>`;
                }
                if (type === 'LIBUR_HADIR') {
                    const jm = cell.jam_masuk ? String(cell.jam_masuk).slice(0, 5) : '07:30';
                    return `<td class="px-1.5 py-2 text-center">
                        <button type="button" onclick="openManualForWeeklyDate('${safeId}','${wd.iso}',false)"
                            class="w-full px-1.5 py-1 rounded-md bg-teal-600 text-white text-[10px] font-black shadow-xs flex flex-col items-center leading-tight"
                            title="${escapeHtml(cell.keterangan || 'Jatah Libur Mingguan (Tetap Hadir)')}">
                            <span>Libur ✓</span>
                            <span class="text-[8.5px] font-mono opacity-85">Hadir ${jm}</span>
                        </button>
                    </td>`;
                }
                if (type === 'LIBUR_NON_HADIR') {
                    return `<td class="px-1.5 py-2 text-center">
                        <button type="button" onclick="quickSetWeeklyLiburAsHadir('${safeId}','${safeNama}','${wd.iso}',false)"
                            class="w-full px-1.5 py-1 rounded-md bg-cyan-50 hover:bg-teal-600 text-cyan-800 hover:text-white border border-cyan-300 text-[10px] font-bold leading-tight"
                            title="Tercatat LIBUR (non-hadir). Klik untuk ubah menjadi Jatah Libur Dianggap Masuk (HADIR).">
                            LIBUR → Hadir
                        </button>
                    </td>`;
                }
                if (type === 'HADIR_MANUAL_OTHER') {
                    const jm = cell.jam_masuk ? String(cell.jam_masuk).slice(0, 5) : '-';
                    return `<td class="px-1.5 py-2 text-center">
                        <button type="button" onclick="openManualForWeeklyDate('${safeId}','${wd.iso}',true)"
                            class="w-full px-1.5 py-1 rounded bg-sky-50 hover:bg-sky-100 text-sky-800 border border-sky-200 text-[10px] font-mono font-bold leading-tight"
                            title="Input Manual: ${escapeHtml(cell.keterangan || '-')}. Klik jika ingin tandai sebagai Jatah Libur.">
                            M • ${jm}
                        </button>
                    </td>`;
                }
                if (type === 'HADIR') {
                    const jm = cell.jam_masuk ? String(cell.jam_masuk).slice(0, 5) : '-';
                    const isTelat = Number(cell.telat_menit || 0) > 0;
                    return `<td class="px-1.5 py-2 text-center">
                        <span class="inline-block px-1.5 py-0.5 rounded bg-emerald-50 text-emerald-700 border border-emerald-200 font-mono text-[10px] font-bold"
                            title="Hadir Scan (${jm})${isTelat ? ' Telat ' + cell.telat_menit + 'm' : ''}">
                            H ${jm}
                        </span>
                    </td>`;
                }
                const shortSt = String(cell.status || '').replace('DINAS_LUAR', 'DL').slice(0, 5);
                return `<td class="px-1.5 py-2 text-center">
                    <span class="inline-block px-1.5 py-0.5 rounded bg-indigo-50 text-indigo-700 border border-indigo-200 font-mono text-[10px] font-bold"
                        title="${escapeHtml(cell.status + ': ' + (cell.keterangan || '-'))}">
                        ${escapeHtml(shortSt)}
                    </span>
                </td>`;
            }).join('');

            const autoBadge = row.autoPortal
                ? `<span class="inline-block ml-1 px-1.5 py-0.2 rounded bg-purple-50 text-purple-700 border border-purple-200 text-[9px] font-bold" title="Jadwal tetap portal: ${escapeHtml(row.autoPortal.hari_diizinkan || '')}">Portal:${escapeHtml(row.autoPortal.hari_diizinkan || 'Aktif')}</span>`
                : '';

            const firstAlpa = row.alpaDates[0];
            const actionHtml = row.weeklyStatus === 'BELUM_INPUT_ALPA' && firstAlpa
                ? `<div class="flex items-center justify-center gap-1">
                        <button type="button" onclick="quickSetWeeklyLiburAsHadir('${escapeHtml(row.id_karyawan)}','${escapeHtml(row.nama)}','${firstAlpa.iso}',false)"
                            class="px-2.5 py-1 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-[10.5px] font-bold shadow-xs transition-all whitespace-nowrap"
                            title="Input 1-klik ${firstAlpa.labelCol} sebagai Hadir (Jatah Libur Mingguan)">
                            <i class="fa-solid fa-check mr-1"></i>Input ${firstAlpa.shortHari}
                        </button>
                        <button type="button" onclick="openManualForWeeklyDate('${escapeHtml(row.id_karyawan)}','${firstAlpa.iso}',true)"
                            class="px-2 py-1 rounded-lg border border-slate-300 bg-white hover:bg-slate-100 text-slate-700 text-[10.5px] font-bold" title="Buka Form Input Manual">
                            <i class="fa-solid fa-pen"></i>
                        </button>
                    </div>`
                : `<button type="button" onclick="openManualForWeeklyDate('${escapeHtml(row.id_karyawan)}','${(firstAlpa ? firstAlpa.iso : weekDays[0].iso)}',true)"
                        class="px-2.5 py-1 rounded-lg border border-slate-300 bg-white hover:bg-slate-100 text-slate-700 text-[10.5px] font-bold whitespace-nowrap" title="Input Manual Hari Tertentu">
                        <i class="fa-solid fa-pen-to-square mr-1"></i>Manual
                    </button>`;

            return `<tr data-jabatan="${escapeHtml(String(row.jabatan || '').toUpperCase())}" data-weekly-status="${escapeHtml(row.weeklyStatus)}">
                <td class="px-2.5 py-2 text-center font-mono text-slate-400">${row.no}</td>
                <td class="px-3.5 py-2">
                    <div class="font-bold text-slate-900">${escapeHtml(row.nama)}</div>
                    <div class="text-[10px] text-slate-500 uppercase font-semibold">${escapeHtml(row.jabatan)} ${autoBadge}</div>
                </td>
                ${dayTds}
                <td class="px-3 py-2 text-center">
                    <span class="${statusMeta.cls} whitespace-nowrap" title="${escapeHtml(statusMeta.hint)}">${escapeHtml(statusMeta.label)}</span>
                </td>
                <td class="px-3 py-2 text-center whitespace-nowrap">${actionHtml}</td>
            </tr>`;
        }).join('');
    } catch (e) {
        console.error('Error loadWeeklyLiburMonitor:', e);
        if (tbody) {
            tbody.innerHTML = `<tr><td colspan="10" class="p-8 text-center text-rose-600 font-bold">Gagal memuat pemantauan mingguan: ${escapeHtml(e.message)}</td></tr>`;
        }
    }
};

window.quickSetWeeklyLiburAsHadir = async function (idKaryawan, nama, tanggalStr, isOverQuota) {
    const tglPretty = formatTanggalIndoCompact(tanggalStr);
    const hours = resolveDefaultShiftHoursForWeekly(idKaryawan, tanggalStr);
    const msg = isOverQuota
        ? `PERINGATAN OVER-JATAH: "${nama}" SUDAH tercatat menerima 1x jatah libur pada minggu ini!\n\nApakah Anda yakin tetap ingin menginput tanggal ${tglPretty} (${hours.jamMasuk} - ${hours.jamKeluar}, Shift ${hours.shiftCode}) sebagai Jatah Libur Hadir lagi?`
        : `Tandai jatah libur mingguan "${nama}" pada ${tglPretty} agar TETAP DIANGGAP MASUK (HADIR penuh ${hours.jamMasuk} - ${hours.jamKeluar}, Shift ${hours.shiftCode}, bebas Telat/PSW)?`;

    const confirmed = typeof window.showBankingConfirm === 'function'
        ? await window.showBankingConfirm({
            title: isOverQuota ? 'Peringatan: Melebihi Jatah 1x/Minggu' : 'Input Jatah Libur Mingguan (Dianggap Hadir)',
            message: msg,
            confirmText: isOverQuota ? 'Tetap Input Hadir' : 'Ya, Simpan Sebagai Hadir',
            cancelText: 'Batal',
            danger: Boolean(isOverQuota)
        })
        : window.confirm(msg);

    if (!confirmed) return;

    try {
        const res = await fetch(`${API_BASE}/absensi/manual`, {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                'Authorization': 'Bearer ' + localStorage.getItem('admin_token')
            },
            body: JSON.stringify({
                id_karyawan: idKaryawan,
                status: 'HADIR_MANUAL',
                tanggal: tanggalStr,
                jam_masuk: hours.jamMasuk,
                jam_keluar: hours.jamKeluar,
                keterangan: 'Jatah Libur Mingguan [JATAH LIBUR MINGGUAN]'
            })
        });
        const json = await res.json();
        if (!res.ok || !json.success) {
            throw new Error(json.message || 'Gagal menyimpan data ke server.');
        }

        if (typeof showToast === 'function') {
            showToast(`Jatah libur ${nama} (${tglPretty}) disimpan sebagai HADIR!`, 'success');
        }
        await loadWeeklyLiburMonitor(true);
        if (typeof loadDailyData === 'function') loadDailyData(true);
        if (typeof loadOverviewData === 'function') loadOverviewData(true);
    } catch (e) {
        if (typeof showToast === 'function') showToast('Gagal menyimpan: ' + e.message, 'error');
    }
};

window.openManualForWeeklyDate = async function (idKaryawan, tanggalStr, asJatahLibur) {
    if (typeof openManualModal === 'function') {
        await openManualModal();
    }
    const sel = document.getElementById('manual-emp-select');
    if (sel) {
        const opt = Array.from(sel.options).find(o => String(o.value).trim().toLowerCase() === String(idKaryawan).trim().toLowerCase());
        if (opt) sel.value = opt.value;
    }
    const dateEl = document.getElementById('manual-date');
    if (dateEl && tanggalStr) dateEl.value = String(tanggalStr).slice(0, 10);

    const typeEl = document.getElementById('manual-type');
    if (typeEl) {
        typeEl.value = asJatahLibur ? 'JATAH_LIBUR_HADIR' : 'HADIR_MANUAL';
        if (typeof typeEl.onchange === 'function') typeEl.onchange();
    }
};

window.exportWeeklyLiburCSV = function () {
    if (!cachedWeeklyMonitorRows || cachedWeeklyMonitorRows.length === 0) {
        if (typeof showToast === 'function') showToast('Muat data monitor mingguan terlebih dahulu.', 'warning');
        return;
    }
    const hdrDays = cachedWeeklyDays.map(d => `"${d.labelCol}"`).join(',');
    let csv = `No,ID Pegawai,Nama Pegawai,Jabatan,${hdrDays},Jatah Terpakai (1/Mgg),Jumlah Alpa,Status Mingguan\n`;
    cachedWeeklyMonitorRows.forEach(r => {
        const cells = r.dayCells.map(dc => {
            if (dc.type === 'LIBUR_HADIR') return '"Jatah Libur (Hadir)"';
            if (dc.type === 'LIBUR_NON_HADIR') return '"LIBUR"';
            if (dc.type === 'ALPA') return '"ALPA"';
            if (dc.type === 'FUTURE') return '"-"';
            if (dc.type === 'NO_DATA') return '"Kosong"';
            return `"${(dc.cell && dc.cell.status) ? dc.cell.status : '-'}"`;
        }).join(',');
        csv += `${r.no},"${r.id_karyawan}","${r.nama}","${r.jabatan}",${cells},${r.liburDates.length},${r.alpaDates.length},"${r.weeklyStatus}"\n`;
    });
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    const pStr = cachedWeeklyDays[0] ? `${cachedWeeklyDays[0].iso}_sd_${cachedWeeklyDays[5]?.iso || ''}` : 'Mingguan';
    a.download = `Monitor_Jatah_Libur_${pStr}.csv`;
    a.click();
    if (typeof showToast === 'function') showToast('Rekap Jatah Libur Mingguan diexport ke CSV!', 'success');
};

window.autoInputWeeklyLibur = async function () {
    if (!cachedWeeklyMonitorRows || cachedWeeklyMonitorRows.length === 0) {
        if (typeof showToast === 'function') showToast('Data monitor mingguan belum dimuat.', 'warning');
        else alert('Data monitor mingguan belum dimuat.');
        return;
    }

    const targets = [];
    for (const row of cachedWeeklyMonitorRows) {
        if (row.weeklyStatus !== 'BELUM_AMBIL' && row.weeklyStatus !== 'BELUM_INPUT_ALPA') continue;

        const eligibleCells = (row.dayCells || []).filter(c => {
            if (!c || !c.wd || !c.wd.iso) return false;
            const [y, m, d] = String(c.wd.iso).slice(0, 10).split('-').map(Number);
            if (!y || !m || !d) return false;
            const dow = new Date(y, m - 1, d).getDay();
            if (dow === 0) return false; // Kecualikan hari Minggu
            return c.type === 'ALPA' || c.type === 'NO_DATA';
        });

        if (eligibleCells.length === 0) continue;

        // Prioritaskan hari ALPA terlebih dahulu, jika tidak ada baru hari kosong (NO_DATA)
        const targetCell = eligibleCells.find(c => c.type === 'ALPA') || eligibleCells[0];
        const hours = resolveDefaultShiftHoursForWeekly(row.id_karyawan, targetCell.wd.iso);
        targets.push({
            id_karyawan: row.id_karyawan,
            nama: row.nama,
            tanggal: targetCell.wd.iso,
            jam_masuk: hours.jamMasuk,
            jam_keluar: hours.jamKeluar,
            shiftCode: hours.shiftCode
        });
    }

    if (targets.length === 0) {
        if (typeof showToast === 'function') showToast('Tidak ada pegawai yang perlu di-auto-input pada minggu ini (atau tidak ada hari kosong/Alpa selain Minggu).', 'info');
        else alert('Tidak ada pegawai yang perlu di-auto-input pada minggu ini.');
        return;
    }

    const previewList = targets.slice(0, 5).map(t => `• ${t.nama} (${formatTanggalIndoCompact(t.tanggal)}, ${t.jam_masuk}-${t.jam_keluar})`).join('\n');
    const moreText = targets.length > 5 ? `\n...dan ${targets.length - 5} pegawai lainnya.` : '';
    const msg = `Akan mengisi otomatis jatah libur mingguan untuk ${targets.length} pegawai (kecuali hari Minggu) sebagai HADIR dengan jam operasional .env:\n\n${previewList}${moreText}\n\nLanjutkan?`;

    const confirmed = typeof window.showBankingConfirm === 'function'
        ? await window.showBankingConfirm({
            title: 'Konfirmasi Auto-Input Mingguan',
            message: msg,
            confirmText: `Ya, Proses ${targets.length} Pegawai`,
            cancelText: 'Batal',
            danger: false
        })
        : window.confirm(msg);

    if (!confirmed) return;

    let successCount = 0;
    let failCount = 0;
    const token = localStorage.getItem('admin_token');

    for (const t of targets) {
        try {
            const res = await fetch(`${API_BASE}/absensi/manual`, {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    'Authorization': 'Bearer ' + token
                },
                body: JSON.stringify({
                    id_karyawan: t.id_karyawan,
                    status: 'HADIR_MANUAL',
                    tanggal: t.tanggal,
                    jam_masuk: t.jam_masuk,
                    jam_keluar: t.jam_keluar,
                    keterangan: 'Jadwal Libur [JATAH LIBUR MINGGUAN]'
                })
            });
            const json = await res.json();
            if (res.ok && json.success) successCount++;
            else failCount++;
        } catch (e) {
            console.error('Auto-input error for', t.nama, e);
            failCount++;
        }
    }

    if (typeof showToast === 'function') {
        showToast(`Auto-Input selesai: ${successCount} berhasil${failCount > 0 ? `, ${failCount} gagal` : ''}.`, failCount > 0 ? 'warning' : 'success');
    } else {
        alert(`Auto-Input selesai: ${successCount} berhasil${failCount > 0 ? `, ${failCount} gagal` : ''}.`);
    }

    await loadWeeklyLiburMonitor(true);
};
