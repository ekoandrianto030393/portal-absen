/**
 * Shared Engine: Perhitungan Jasa Pelayanan (Permenkes No. 6 Tahun 2022),
 * Pajak Penghasilan PPh Pasal 21 (PP 80/2010 Pasal 4, PP 58/2023 TER, PMK 168/2023, UU HPP),
 * serta Renderer Slip Gaji Resmi (KOP Puskesmas & Struk Korporat Dot-Matrix).
 *
 * UMD: dapat dipakai langsung via `window.JaspelTaxEngine` (Browser) dan `require('./jaspel_tax_engine')` (Node.js).
 */
(function (root, factory) {
    if (typeof module === 'object' && module.exports) {
        module.exports = factory();
    } else {
        root.JaspelTaxEngine = factory();
    }
}(typeof self !== 'undefined' ? self : this, function () {
    'use strict';

    // =========================================================================
    // 1. TABEL POIN RESMI PERMENKES NO. 6 TAHUN 2022
    // =========================================================================
    const JENIS_KETENAGAAN_LIST = [
        { key: 'medis', label: 'Tenaga Medis (Dokter / Dokter Gigi)', poin: 150 },
        { key: 'internsip', label: 'Tenaga Medis Peserta Program Internsip', poin: 75 },
        { key: 'apoteker_ners_bidan', label: 'Apoteker / Profesi Keperawatan (Ners) / Profesi Kebidanan', poin: 100 },
        { key: 'nakes_s1_d4', label: 'Tenaga Kesehatan Paling Rendah S1 / D4', poin: 80 },
        { key: 'nakes_d3', label: 'Tenaga Kesehatan D3', poin: 60 },
        { key: 'asisten_nakes', label: 'Asisten Tenaga Kesehatan', poin: 50 },
        { key: 'nonkes_s1_d4', label: 'Tenaga Non-Kesehatan Paling Rendah S1 / D4', poin: 60 },
        { key: 'nonkes_d3', label: 'Tenaga Non-Kesehatan D3', poin: 50 },
        { key: 'nonkes_lt_d3', label: 'Tenaga Non-Kesehatan Di Bawah D3 (< D3)', poin: 25 }
    ];

    const JENIS_KETENAGAAN_MAP = JENIS_KETENAGAAN_LIST.reduce((acc, item) => {
        acc[item.key] = item;
        return acc;
    }, {});

    const TUGAS_ADMIN_MAP = {
        none: { key: 'none', label: 'Tidak Ada Tugas Administrasi', poin: 0 },
        explicit_none: { key: 'explicit_none', label: 'Tidak Ada Tugas Administrasi', poin: 0 },
        kepala_fktp: { key: 'kepala_fktp', label: 'Kepala FKTP / Puskesmas', poin: 100 },
        bendahara_ktu: { key: 'bendahara_ktu', label: 'Bendahara JKN / Kepala TU / PJ Keuangan', poin: 50 }
    };

    // Pasal 6 ayat (6) Permenkes No. 6 Tahun 2022
    const MASA_KERJA_TIERS = [
        { minYears: 0, maxYears: 4.9999, poin: 2, label: '< 5 Tahun' },
        { minYears: 5, maxYears: 10.9999, poin: 5, label: '5 - 10 Tahun' },
        { minYears: 11, maxYears: 15.9999, poin: 10, label: '11 - 15 Tahun' },
        { minYears: 16, maxYears: 20.9999, poin: 15, label: '16 - 20 Tahun' },
        { minYears: 21, maxYears: 25.9999, poin: 20, label: '21 - 25 Tahun' },
        { minYears: 26, maxYears: Infinity, poin: 25, label: '> 25 Tahun' }
    ];

    // =========================================================================
    // 2. TABEL TARIF EFEKTIF RATA-RATA (TER) BULANAN — LAMPIRAN PP NO. 58/2023
    // Format tiap elemen: [batasAtasBrutoRupiah, tarifDesimal]
    // =========================================================================
    const TER_TABLE_A = [
        [5400000, 0],
        [5650000, 0.0025],
        [5950000, 0.005],
        [6300000, 0.0075],
        [6750000, 0.01],
        [7500000, 0.0125],
        [8550000, 0.015],
        [9650000, 0.0175],
        [10050000, 0.02],
        [10350000, 0.0225],
        [10700000, 0.025],
        [11050000, 0.03],
        [11600000, 0.035],
        [12500000, 0.04],
        [13750000, 0.05],
        [15100000, 0.06],
        [16950000, 0.07],
        [19750000, 0.08],
        [24150000, 0.09],
        [26450000, 0.10],
        [28000000, 0.11],
        [30050000, 0.12],
        [32400000, 0.13],
        [35400000, 0.14],
        [39100000, 0.15],
        [43850000, 0.16],
        [47800000, 0.17],
        [51400000, 0.18],
        [56300000, 0.19],
        [62200000, 0.20],
        [68600000, 0.21],
        [77500000, 0.22],
        [89000000, 0.23],
        [103000000, 0.24],
        [125000000, 0.25],
        [157000000, 0.26],
        [206000000, 0.27],
        [256000000, 0.28],
        [340000000, 0.29],
        [445000000, 0.30],
        [614000000, 0.31],
        [910000000, 0.32],
        [1400000000, 0.33],
        [Infinity, 0.34]
    ];

    const TER_TABLE_B = [
        [6200000, 0],
        [6500000, 0.0025],
        [6850000, 0.005],
        [7300000, 0.0075],
        [9200000, 0.01],
        [10750000, 0.015],
        [11250000, 0.02],
        [11600000, 0.025],
        [12600000, 0.03],
        [13600000, 0.04],
        [14950000, 0.05],
        [16400000, 0.06],
        [18450000, 0.07],
        [21850000, 0.08],
        [26000000, 0.09],
        [27700000, 0.10],
        [29350000, 0.11],
        [31450000, 0.12],
        [33950000, 0.13],
        [37100000, 0.14],
        [41100000, 0.15],
        [45800000, 0.16],
        [49500000, 0.17],
        [53800000, 0.18],
        [58500000, 0.19],
        [64000000, 0.20],
        [71000000, 0.21],
        [80000000, 0.22],
        [93000000, 0.23],
        [109000000, 0.24],
        [129000000, 0.25],
        [163000000, 0.26],
        [211000000, 0.27],
        [374000000, 0.28],
        [459000000, 0.29],
        [555000000, 0.30],
        [704000000, 0.31],
        [957000000, 0.32],
        [1405000000, 0.33],
        [Infinity, 0.34]
    ];

    const TER_TABLE_C = [
        [6600000, 0],
        [6950000, 0.0025],
        [7350000, 0.005],
        [7800000, 0.0075],
        [8850000, 0.01],
        [9800000, 0.0125],
        [10950000, 0.015],
        [11200000, 0.0175],
        [12050000, 0.02],
        [12950000, 0.03],
        [14150000, 0.04],
        [15550000, 0.05],
        [17050000, 0.06],
        [19500000, 0.07],
        [22700000, 0.08],
        [26600000, 0.09],
        [28100000, 0.10],
        [30100000, 0.11],
        [32600000, 0.12],
        [35400000, 0.13],
        [38900000, 0.14],
        [43000000, 0.15],
        [47400000, 0.16],
        [51200000, 0.17],
        [55800000, 0.18],
        [60400000, 0.19],
        [66700000, 0.20],
        [74500000, 0.21],
        [83200000, 0.22],
        [95600000, 0.23],
        [110000000, 0.24],
        [134000000, 0.25],
        [169000000, 0.26],
        [221000000, 0.27],
        [390000000, 0.28],
        [463000000, 0.29],
        [561000000, 0.30],
        [709000000, 0.31],
        [965000000, 0.32],
        [1419000000, 0.33],
        [Infinity, 0.34]
    ];

    const PTKP_MAP = {
        'TK/0': { ptkp: 54000000, cat: 'A', label: 'TK/0 (Tidak Kawin, 0 Tanggungan)' },
        'TK/1': { ptkp: 58500000, cat: 'A', label: 'TK/1 (Tidak Kawin, 1 Tanggungan)' },
        'K/0':  { ptkp: 58500000, cat: 'A', label: 'K/0 (Kawin, 0 Tanggungan)' },
        'TK/2': { ptkp: 63000000, cat: 'B', label: 'TK/2 (Tidak Kawin, 2 Tanggungan)' },
        'TK/3': { ptkp: 67500000, cat: 'B', label: 'TK/3 (Tidak Kawin, 3 Tanggungan)' },
        'K/1':  { ptkp: 63000000, cat: 'B', label: 'K/1 (Kawin, 1 Tanggungan)' },
        'K/2':  { ptkp: 67500000, cat: 'B', label: 'K/2 (Kawin, 2 Tanggungan)' },
        'K/3':  { ptkp: 72000000, cat: 'C', label: 'K/3 (Kawin, 3 Tanggungan)' }
    };

    // Pasal 17 ayat (1) huruf a UU PPh (UU HPP No. 7 Tahun 2021)
    const PASAL_17_LAYERS = [
        { limit: 60000000, rate: 0.05 },
        { limit: 250000000, rate: 0.15 },
        { limit: 500000000, rate: 0.25 },
        { limit: 5000000000, rate: 0.30 },
        { limit: Infinity, rate: 0.35 }
    ];

    // =========================================================================
    // 3. HELPER UMUM & TERBILANG
    // =========================================================================
    function escapeHtml(str) {
        return String(str == null ? '' : str)
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;')
            .replace(/'/g, '&#39;');
    }

    function toNum(v, fallback) {
        const n = Number(v);
        return Number.isFinite(n) ? n : (fallback || 0);
    }

    function formatRupiah(num, withPrefix) {
        const rounded = Math.round(toNum(num, 0));
        const formatted = Math.abs(rounded).toLocaleString('id-ID');
        const prefix = withPrefix === false ? '' : 'Rp ';
        return rounded < 0 ? `-${prefix}${formatted}` : `${prefix}${formatted}`;
    }

    function formatMonthId(periodeStr) {
        const m = /^(\d{4})-(\d{2})$/.exec(String(periodeStr || '').trim());
        if (!m) return periodeStr || '-';
        const months = [
            'Januari', 'Februari', 'Maret', 'April', 'Mei', 'Juni',
            'Juli', 'Agustus', 'September', 'Oktober', 'November', 'Desember'
        ];
        const idx = Math.max(0, Math.min(11, parseInt(m[2], 10) - 1));
        return `${months[idx]} ${m[1]}`;
    }

    function terbilangCore(n) {
        const angka = ['', 'Satu', 'Dua', 'Tiga', 'Empat', 'Lima', 'Enam', 'Tujuh', 'Delapan', 'Sembilan', 'Sepuluh', 'Sebelas'];
        n = Math.floor(Math.abs(n));
        if (n < 12) return angka[n];
        if (n < 20) return `${terbilangCore(n - 10)} Belas`;
        if (n < 100) return `${terbilangCore(Math.floor(n / 10))} Puluh${n % 10 ? ' ' + terbilangCore(n % 10) : ''}`;
        if (n < 200) return `Seratus${n - 100 ? ' ' + terbilangCore(n - 100) : ''}`;
        if (n < 1000) return `${terbilangCore(Math.floor(n / 100))} Ratus${n % 100 ? ' ' + terbilangCore(n % 100) : ''}`;
        if (n < 2000) return `Seribu${n - 1000 ? ' ' + terbilangCore(n - 1000) : ''}`;
        if (n < 1000000) return `${terbilangCore(Math.floor(n / 1000))} Ribu${n % 1000 ? ' ' + terbilangCore(n % 1000) : ''}`;
        if (n < 1000000000) return `${terbilangCore(Math.floor(n / 1000000))} Juta${n % 1000000 ? ' ' + terbilangCore(n % 1000000) : ''}`;
        if (n < 1000000000000) return `${terbilangCore(Math.floor(n / 1000000000))} Miliar${n % 1000000000 ? ' ' + terbilangCore(n % 1000000000) : ''}`;
        return `${terbilangCore(Math.floor(n / 1000000000000))} Triliun${n % 1000000000000 ? ' ' + terbilangCore(n % 1000000000000) : ''}`;
    }

    function terbilang(angka) {
        const rounded = Math.round(toNum(angka, 0));
        if (rounded === 0) return 'Nol Rupiah';
        const prefix = rounded < 0 ? 'Minus ' : '';
        return `${prefix}${terbilangCore(Math.abs(rounded))} Rupiah`.replace(/\s+/g, ' ').trim();
    }

    function parseLineMap(str) {
        const map = {};
        if (!str) return map;
        String(str).split('\n').forEach(line => {
            const idx = line.indexOf('=');
            if (idx > 0) {
                const k = line.slice(0, idx).trim().toLowerCase();
                const v = parseFloat(line.slice(idx + 1).trim());
                if (k && Number.isFinite(v)) map[k] = v;
            }
        });
        return map;
    }

    // =========================================================================
    // 4. LOGIKA PAJAK & TER (PP 58/2023, PP 80/2010 PASAL 4, UU HPP PASAL 17)
    // =========================================================================
    function normalizePtkp(ptkpRaw) {
        const key = String(ptkpRaw || 'TK/0').trim().toUpperCase().replace(/\s+/g, '');
        return PTKP_MAP[key] ? key : 'TK/0';
    }

    function getTerInfo(ptkpRaw) {
        const key = normalizePtkp(ptkpRaw);
        return Object.assign({ key }, PTKP_MAP[key]);
    }

    function lookupTerRate(ptkpRaw, brutoBulanan) {
        const info = getTerInfo(ptkpRaw);
        const amount = Math.max(0, toNum(brutoBulanan, 0));
        const table = info.cat === 'C' ? TER_TABLE_C : (info.cat === 'B' ? TER_TABLE_B : TER_TABLE_A);
        for (let i = 0; i < table.length; i++) {
            if (amount <= table[i][0]) {
                return { category: info.cat, ptkp: info.key, rate: table[i][1] };
            }
        }
        return { category: info.cat, ptkp: info.key, rate: 0.34 };
    }

    function calculatePasal17Progressive(pkp) {
        let remaining = Math.max(0, Math.floor(toNum(pkp, 0) / 1000) * 1000); // Pembulatan ribuan ke bawah sesuai Pasal 17 ayat (4) UU PPh
        let prevLimit = 0;
        let tax = 0;
        for (let i = 0; i < PASAL_17_LAYERS.length && remaining > 0; i++) {
            const layer = PASAL_17_LAYERS[i];
            const span = layer.limit === Infinity ? remaining : (layer.limit - prevLimit);
            const slice = Math.min(remaining, span);
            tax += slice * layer.rate;
            remaining -= slice;
            prevLimit = layer.limit;
        }
        return Math.round(tax);
    }

    // =========================================================================
    // 5. DETEKSI PROFIL & POIN PERMENKES NO. 6 TAHUN 2022
    // =========================================================================
    function inferJenisKetenagaan(jabatanRaw, pendidikanRaw, namaRaw) {
        const jab = String(jabatanRaw || '').toLowerCase();
        const pend = String(pendidikanRaw || '').toLowerCase();
        const nama = String(namaRaw || '').toLowerCase();
        const combined = `${nama} ${jab} ${pend}`;
        if (/\binterns?ip\b/.test(combined)) return 'internsip';
        if (/\bdokter\b|\bdrg?\b|(?:^|[\s,])dr\.?\s|(?:^|[\s,])drg\.?\s|\bmedis\b/.test(combined)) return 'medis';
        if (/\bapoteker\b|(?:^|[\s,.])apt\b|\bners\b|(?:^|[\s,.])ns\.\s|\bprofesi bidan\b|\bprofesi keperawatan\b/.test(combined)) return 'apoteker_ners_bidan';
        if (/(?:^|[\s,.])(?:s1|d4|d-iv|skm|s\.km|s\.kep|s\.keb|s\.tr\.?[a-z]*|s\.farm|s\.gz|s\.si|s\.e|s\.kom|s\.h|s\.sos)\b/.test(combined)) {
            if (/\badmin\b|\bkeuangan\b|\bakuntansi\b|\btata usaha\b|\bit\b|\bumum\b|\bnon.?kes\b|\bs\.e\b|\bs\.kom\b|\bs\.h\b/.test(combined)) return 'nonkes_s1_d4';
            return 'nakes_s1_d4';
        }
        if (/\bbidan\b|\bperawat\b|\bkesling\b|\bgizi\b|\bfarmasi\b|\banalis\b|\blab\b|\bpromkes\b|\bperekam\b|\bterapis\b|\brekam medis\b|\bsanitarian\b|\bepidemiolog\b/.test(combined)) {
            return 'nakes_d3';
        }
        if (/\basisten\b/.test(combined)) return 'asisten_nakes';
        if (/\bnon.?kes\b|\btata usaha\b|\boperator\b|\badmin\b|\bkeuangan\b|\bbendahara\b|\bakuntan\b/.test(combined)) {
            if (/\bd3\b|\bd-iii\b|a\.?md/.test(combined)) return 'nonkes_d3';
            if (/\bsma\b|\bsmk\b|\bsmp\b|\bsd\b/.test(combined)) return 'nonkes_lt_d3';
            return 'nonkes_d3';
        }
        if (/\bsopir\b|\bdriver\b|\bsatpam\b|\bsecurity\b|\bkebersihan\b|\bcs\b|\bcleaning\b|\bpenjaga\b|\bpramu\b/.test(combined)) {
            return 'nonkes_lt_d3';
        }
        return 'nakes_d3';
    }

    function inferTugasAdmin(jabatanRaw, tugasAdminRaw) {
        const raw = String(tugasAdminRaw || '').trim().toLowerCase();
        if (TUGAS_ADMIN_MAP[raw]) return raw;
        const jab = String(jabatanRaw || '').toLowerCase();
        if (/\bkepala puskesmas\b|\bkapus\b|\bkuptd\b|\bkepala uptd\b|\bkepala fktp\b/.test(jab)) return 'kepala_fktp';
        if (/\bbendahara\b|\bktu\b|\bkepala tata usaha\b|\bkepala tu\b/.test(jab)) return 'bendahara_ktu';
        return 'none';
    }

    function computeMasaKerjaYears(tmtKerja, periodeStr) {
        if (!tmtKerja) return 0;
        const tmtDate = new Date(String(tmtKerja).slice(0, 10) + 'T00:00:00');
        if (Number.isNaN(tmtDate.getTime())) return 0;
        let refDate = new Date();
        const pm = /^(\d{4})-(\d{2})$/.exec(String(periodeStr || '').trim());
        if (pm) {
            refDate = new Date(parseInt(pm[1], 10), parseInt(pm[2], 10), 0); // akhir bulan periode
        }
        if (refDate < tmtDate) return 0;
        const diffMs = refDate.getTime() - tmtDate.getTime();
        const years = diffMs / (365.2425 * 24 * 60 * 60 * 1000);
        return Math.max(0, years);
    }

    function getMasaKerjaTier(years) {
        const y = Math.max(0, toNum(years, 0));
        for (let i = 0; i < MASA_KERJA_TIERS.length; i++) {
            const tier = MASA_KERJA_TIERS[i];
            if (y < 5 && i === 0) return tier;
            if (Math.floor(y) >= tier.minYears && Math.floor(y) <= Math.floor(tier.maxYears)) return tier;
        }
        return MASA_KERJA_TIERS[MASA_KERJA_TIERS.length - 1];
    }

    function computeEmployeeJaspelPoints(empRow, cfg, periode) {
        const config = cfg || {};
        const jabRaw = empRow.jabatan || '';
        const pendRaw = empRow.pendidikan || '';

        // 1. Jenis Ketenagaan
        const explicitKet = String(empRow.jenis_ketenagaan || '').trim().toLowerCase();
        const isInferredKet = !JENIS_KETENAGAAN_MAP[explicitKet];
        const ketKey = isInferredKet ? inferJenisKetenagaan(jabRaw, pendRaw, empRow.nama || empRow.nama_karyawan || '') : explicitKet;
        const ketObj = JENIS_KETENAGAAN_MAP[ketKey] || JENIS_KETENAGAAN_MAP.nakes_d3;
        const isPenugasanKhusus = Boolean(Number(empRow.is_penugasan_khusus));
        const poinKetenagaan = isPenugasanKhusus ? ketObj.poin * 0.5 : ketObj.poin;

        // 2. Rangkap Tugas Administrasi & PJ Program
        const explicitAdmin = String(empRow.tugas_admin || '').trim().toLowerCase();
        const hasExplicitAdmin = Boolean(explicitAdmin && explicitAdmin !== 'none' && explicitAdmin !== 'auto' && TUGAS_ADMIN_MAP[explicitAdmin]);
        const adminKey = hasExplicitAdmin ? explicitAdmin : inferTugasAdmin(jabRaw, '');
        const adminObj = TUGAS_ADMIN_MAP[adminKey] || TUGAS_ADMIN_MAP.none;
        const poinJabatanAdmin = adminObj.poin;

        const jmlProgram = Math.max(0, Math.floor(toNum(empRow.jml_program, 0)));
        const poinProgram = jmlProgram * 10; // Pasal 6: +10 per program/upaya/pelayanan

        // 3. Masa Kerja (Pasal 6 ayat 6)
        const masaKerjaYears = computeMasaKerjaYears(empRow.tmt_kerja, periode);
        const mkTier = getMasaKerjaTier(masaKerjaYears);
        const poinMasaKerja = mkTier.poin;

        // 4. Variabel Kehadiran (Pasal 7)
        const totalMasuk = Math.max(0, toNum(empRow.total_masuk, 0));
        const totalDl = Math.max(0, toNum(empRow.total_dl, 0));
        const totalSakit = Math.max(0, toNum(empRow.total_sakit, 0));
        const totalIzin = Math.max(0, toNum(empRow.total_izin, 0));
        const totalCuti = Math.max(0, toNum(empRow.total_cuti, 0));
        const totalAlpa = Math.max(0, toNum(empRow.alpa ?? empRow.total_alpa, 0));

        const sakitDlMode = config.sakitDlMode || 'pasal7_combined_max3';
        let sakitDlDiakui = 0;
        let dlDiakui = 0;
        let sakitDiakui = 0;
        if (sakitDlMode === 'all_dl_sakit3') {
            dlDiakui = totalDl;
            sakitDiakui = Math.min(totalSakit, 3);
            sakitDlDiakui = dlDiakui + sakitDiakui;
        } else {
            // Sesuai redaksi Pasal 7 ayat (2) Permenkes 6/2022:
            // sakit dan/atau penugasan kedinasan paling banyak 3 hari kerja/bulan tetap diberi nilai penuh
            sakitDlDiakui = Math.min(totalSakit + totalDl, 3);
            dlDiakui = Math.min(totalDl, 3);
            sakitDiakui = Math.max(0, sakitDlDiakui - dlDiakui);
        }

        const hariHadirDiakui = totalMasuk + sakitDlDiakui;

        // Akumulasi telat & PSW: setiap 7 jam (420 menit) dikurangi 1 poin (Pasal 7 ayat 1 huruf b)
        const telatMenit = Math.max(0, toNum(empRow.telat_menit, 0));
        const pswMenit = Math.max(0, toNum(empRow.psw_menit, 0));
        const potonganJamLupa = config.telatIncludeLupa ? Math.max(0, toNum(empRow.potongan_jam, 0)) * 60 : 0;
        const akumulasiMenitPelanggaran = telatMenit + pswMenit + potonganJamLupa;
        const penguranganTelatPoin = Math.floor(akumulasiMenitPelanggaran / 420);

        const poinKehadiran = Math.max(0, hariHadirDiakui - penguranganTelatPoin);

        let totalHariKerja = Math.max(0, toNum(empRow.total_hari_kerja, 0));
        const sumStatusHari = totalMasuk + totalDl + totalSakit + totalIzin + totalCuti + totalAlpa;
        if (totalHariKerja < sumStatusHari) totalHariKerja = sumStatusHari;
        if (totalHariKerja <= 0) totalHariKerja = 20;

        const rasioKehadiran = Math.min(1, Math.max(0, poinKehadiran / totalHariKerja));
        const persenKehadiran = Math.round(rasioKehadiran * 1000) / 10;

        // Tugas tambahan admin harian opsional (jika ada pada data)
        const pAdminHarian = toNum(config.poinAdmin, 0);
        const poinAdminTambahan = Math.max(0, toNum(empRow.total_admin, 0)) * pAdminHarian;

        const formulaMode = config.jaspelFormulaMode === 'perbup_multiplier' ? 'perbup_multiplier' : 'pmk_additive';
        const subVariabelKetenagaan = poinKetenagaan + poinJabatanAdmin + poinProgram + poinMasaKerja;

        const totalPoin = formulaMode === 'perbup_multiplier'
            ? (subVariabelKetenagaan * rasioKehadiran) + poinAdminTambahan
            : subVariabelKetenagaan + poinKehadiran + poinAdminTambahan;

        return {
            formulaMode,
            ketenagaanKey: ketKey,
            ketenagaanLabel: ketObj.label,
            isInferredKet,
            isPenugasanKhusus,
            poinKetenagaan,
            tugasAdminKey: adminKey,
            tugasAdminLabel: adminObj.label,
            poinJabatanAdmin,
            jmlProgram,
            poinProgram,
            masaKerjaYears: Math.round(masaKerjaYears * 10) / 10,
            masaKerjaLabel: mkTier.label,
            poinMasaKerja,
            subVariabelKetenagaan,
            totalMasuk,
            totalDl,
            totalSakit,
            dlDiakui,
            sakitDiakui,
            sakitDlDiakui,
            hariHadirDiakui,
            akumulasiMenitPelanggaran,
            penguranganTelatPoin,
            poinKehadiran,
            poinAdminTambahan,
            totalHariKerja,
            rasioKehadiran,
            persenKehadiran,
            totalPoin: Math.round(totalPoin * 100) / 100
        };
    }

    // =========================================================================
    // 6. PERHITUNGAN PPH PASAL 21 (NON-BLUD & BLUD, PNS/PPPK/NON-PNS/MITRA)
    // =========================================================================
    function computePph21(empRow, incomeComp, cfg, periode) {
        const config = cfg || {};
        const instansiMode = config.instansiMode === 'blud' ? 'blud' : 'non_blud';
        const statusRaw = String(empRow.status_kepegawaian || 'PNS').trim().toUpperCase();
        const validStatus = ['PNS', 'PPPK', 'NON_PNS_TETAP', 'NON_PNS_HARIAN', 'BUKAN_PEGAWAI'].includes(statusRaw)
            ? statusRaw
            : 'PNS';

        const golRaw = String(empRow.golongan || 'III').trim().toUpperCase();
        const golongan = ['I', 'II', 'III', 'IV', '-'].includes(golRaw) ? golRaw : 'III';
        const ptkp = normalizePtkp(empRow.ptkp);
        const terInfo = getTerInfo(ptkp);

        const brutoRutin = Math.max(0, toNum(incomeComp.brutoRutinNonJaspel, 0));
        const jaspelBruto = Math.max(0, toNum(incomeComp.jaspelBruto, 0));
        const totalBruto = brutoRutin + jaspelBruto;
        const periodMonth = /^(\d{4})-(\d{2})$/.exec(String(periode || '').trim());
        const isDecember = periodMonth ? periodMonth[2] === '12' : false;

        // Manual override bila admin mengaktifkan nilai flat tertentu
        const manualTaxOverride = toNum(config.pajak, 0);
        if (config.useCustomTaxOverride && manualTaxOverride >= 0) {
            return {
                instansiMode,
                statusKepegawaian: validStatus,
                golongan,
                ptkp,
                terCategory: terInfo.cat,
                pphRutin: 0,
                pphJaspel: manualTaxOverride,
                totalPph: Math.round(manualTaxOverride),
                rateLabel: 'Override Manual',
                legalBasis: 'Input Manual Konfigurasi PPh',
                isFinalJaspel: false,
                isDecember,
                decemberNote: ''
            };
        }

        let pphRutin = 0;
        let pphJaspel = 0;
        let totalPph = 0;
        let rateLabel = '0%';
        let legalBasis = '';
        let isFinalJaspel = false;
        let decemberNote = '';

        if (validStatus === 'BUKAN_PEGAWAI') {
            // PMK 168/2023: Tarif Pasal 17 x (50% x Bruto)
            const dpp = Math.round(totalBruto * 0.5);
            totalPph = calculatePasal17Progressive(dpp);
            pphJaspel = totalBruto > 0 ? Math.round(totalPph * (jaspelBruto / totalBruto)) : totalPph;
            pphRutin = Math.max(0, totalPph - pphJaspel);
            const effRate = totalBruto > 0 ? ((totalPph / totalBruto) * 100).toFixed(2) : '0.00';
            rateLabel = `Pasal 17 x 50% DPP (~${effRate}%)`;
            legalBasis = 'PMK 168/2023 (Bukan Pegawai / Mitra)';
        } else if (validStatus === 'NON_PNS_HARIAN') {
            // TER Harian PP 58/2023
            const workDays = Math.max(1, toNum(incomeComp.totalMasuk, 1));
            const dailyAvg = totalBruto / workDays;
            if (dailyAvg <= 450000) {
                totalPph = 0;
                rateLabel = 'TER Harian 0%';
            } else if (dailyAvg <= 2500000) {
                totalPph = Math.round(totalBruto * 0.005);
                rateLabel = 'TER Harian 0,5%';
            } else {
                const dpp = Math.round(totalBruto * 0.5);
                totalPph = calculatePasal17Progressive(dpp);
                rateLabel = 'TER Harian >2,5jt (Psl 17 x 50%)';
            }
            pphJaspel = totalBruto > 0 ? Math.round(totalPph * (jaspelBruto / totalBruto)) : totalPph;
            pphRutin = Math.max(0, totalPph - pphJaspel);
            legalBasis = 'PP 58/2023 & PMK 168/2023 (TER Harian)';
        } else if (validStatus === 'PNS' && instansiMode === 'non_blud') {
            // Puskesmas Non-BLUD (Sumber APBD/APBN):
            // Jaspel / Imbalan Lain PNS tetap menggunakan PPh 21 Final Pasal 4 PP 80/2010
            isFinalJaspel = true;
            const finalRate = golongan === 'IV' ? 0.15 : (golongan === 'III' ? 0.05 : 0);
            pphJaspel = Math.round(jaspelBruto * finalRate);

            // Bila gaji rutin (Non-Jaspel) juga dibayarkan di slip ini, berlaku TER Bulanan PP 58/2023
            if (brutoRutin > 0) {
                const terRutin = lookupTerRate(ptkp, brutoRutin);
                pphRutin = Math.round(brutoRutin * terRutin.rate);
                rateLabel = `Jaspel Final ${(finalRate * 100).toFixed(0)}% (Gol.${golongan}) + Gaji TER ${terRutin.category} ${(terRutin.rate * 100).toFixed(2)}%`;
                legalBasis = 'PP 80/2010 Psl 4 (Final) + PP 58/2023 (TER Gaji)';
            } else {
                rateLabel = `Final ${(finalRate * 100).toFixed(0)}% (PNS Gol. ${golongan})`;
                legalBasis = 'PP No. 80/2010 Pasal 4 (Non-BLUD APBD)';
            }
            totalPph = pphJaspel + pphRutin;
        } else {
            // PPPK (baik Non-BLUD maupun BLUD), Non-PNS Tetap, atau PNS di Puskesmas BLUD:
            // PP 58/2023 & PMK 168/2023 TER Bulanan (Kat A/B/C sesuai PTKP)
            const ter = lookupTerRate(ptkp, totalBruto);
            totalPph = Math.round(totalBruto * ter.rate);
            pphJaspel = totalBruto > 0 ? Math.round(totalPph * (jaspelBruto / totalBruto)) : totalPph;
            pphRutin = Math.max(0, totalPph - pphJaspel);
            rateLabel = `TER ${ter.category} ${(ter.rate * 100).toFixed(2)}% (${ptkp})`;
            legalBasis = instansiMode === 'blud'
                ? 'PP 58/2023 & PMK 168/2023 (TER BLUD)'
                : (validStatus === 'PPPK' ? 'PP 58/2023 & PMK 168/2023 (PPPK Non-Final)' : 'PP 58/2023 & PMK 168/2023 (TER Bulanan)');

            if (isDecember && totalBruto > 0) {
                // Catatan simulasi setahun Desember (Pasal 17 UU HPP atas 12x bruto dikurangi biaya jabatan 5% maks 6jt/thn & PTKP)
                const brutoSetahun = totalBruto * 12;
                const biayaJabatanSetahun = Math.min(6000000, Math.round(brutoSetahun * 0.05));
                const netoSetahun = Math.max(0, brutoSetahun - biayaJabatanSetahun);
                const pkpSetahun = Math.max(0, netoSetahun - terInfo.ptkp);
                const pphSetahunEst = calculatePasal17Progressive(pkpSetahun);
                const pphJanNovEst = totalPph * 11;
                const selisihDesEst = pphSetahunEst - pphJanNovEst;
                decemberNote = `Desember: Wajib rekonsiliasi Pasal 17 UU HPP setahun penuh (est. PPh 1 thn ${formatRupiah(pphSetahunEst)} bila penghasilan rata-rata tetap; selisih Des est. ${formatRupiah(selisihDesEst)}).`;
            }
        }

        return {
            instansiMode,
            statusKepegawaian: validStatus,
            golongan,
            ptkp,
            terCategory: terInfo.cat,
            pphRutin,
            pphJaspel,
            totalPph,
            rateLabel,
            legalBasis,
            isFinalJaspel,
            isDecember,
            decemberNote
        };
    }

    // =========================================================================
    // 7. BATCH PAYROLL ENGINE (HITUNG SEMUA PEGAWAI SEKALIGUS AGAR PEMBAGI KONSISTEN)
    // =========================================================================
    function resolveEmployeeBaseAndAllowance(empRow, config) {
        const defaultGaji = Math.max(0, toNum(config.gajiPokok, 0));
        const defaultTunj = Math.max(0, toNum(config.tunjanganJabatan, 0));

        let gajiPokok = defaultGaji;
        const customGaji = empRow.gaji_pokok_custom;
        if (customGaji !== null && customGaji !== undefined && customGaji !== '' && !Number.isNaN(Number(customGaji))) {
            gajiPokok = Math.max(0, Number(customGaji));
        } else if (config.gajiJabatanStr && empRow.jabatan) {
            const overrideMap = parseLineMap(config.gajiJabatanStr);
            const jabLower = String(empRow.jabatan).toLowerCase();
            if (overrideMap[jabLower] !== undefined) {
                gajiPokok = Math.max(0, overrideMap[jabLower]);
            } else {
                const matchedKey = Object.keys(overrideMap).find(k => jabLower.includes(k));
                if (matchedKey) gajiPokok = Math.max(0, overrideMap[matchedKey]);
            }
        }

        let tunjanganJabatan = defaultTunj;
        const customTunj = empRow.tunjangan_custom;
        if (customTunj !== null && customTunj !== undefined && customTunj !== '' && !Number.isNaN(Number(customTunj))) {
            tunjanganJabatan = Math.max(0, Number(customTunj));
        }

        return { gajiPokok, tunjanganJabatan };
    }

    function computeBatchPayroll(rawRows, cfg, periode) {
        const config = cfg || {};
        const rows = Array.isArray(rawRows) ? rawRows : [];
        const danaKapitasiBruto = Math.max(0, toNum(config.jaspelPool, 0));
        const persenJaspel = Math.max(0, Math.min(100, toNum(config.jaspelPersen, 60) || 60));
        const poolJaspel = Math.round(danaKapitasiBruto * (persenJaspel / 100));

        const uangMakanPerHari = Math.max(0, toNum(config.uangMakan, 0));
        const uangTransportPerHari = Math.max(0, toNum(config.uangTransport, 0));
        const bpjsFlat = Math.max(0, toNum(config.bpjs, 0));
        const dendaTelat = Math.max(0, toNum(config.dendaTelat, 0));
        const dendaAlpa = Math.max(0, toNum(config.dendaAlpa, 0));
        const dendaPsw = Math.max(0, toNum(config.dendaPsw, 0));
        const dendaLupa = Math.max(0, toNum(config.dendaLupa, 0));

        // Tahap 1: Hitung poin Permenkes 6/2022 per pegawai & akumulasi total penyebut
        const stage1 = rows.map(r => {
            const jaspelInfo = computeEmployeeJaspelPoints(r, config, periode);
            return { row: r, jaspelInfo };
        });

        const totalAllPoin = stage1.reduce((sum, item) => sum + item.jaspelInfo.totalPoin, 0);
        const nilaiPerSatuPoin = totalAllPoin > 0 ? (poolJaspel / totalAllPoin) : 0;

        // Tahap 2: Hitung nominal Jaspel, Bruto, PPh 21, Denda Disiplin & THP per pegawai
        let sumGajiPokok = 0;
        let sumTunjanganAll = 0;
        let sumJaspel = 0;
        let sumPph21 = 0;
        let sumDenda = 0;
        let sumBpjs = 0;
        let sumPotonganAll = 0;
        let sumThp = 0;

        const employees = stage1.map((item, idx) => {
            const r = item.row;
            const jp = item.jaspelInfo;
            const { gajiPokok, tunjanganJabatan } = resolveEmployeeBaseAndAllowance(r, config);

            const hadirMakanTransport = jp.totalMasuk + jp.totalDl;
            const totalUangMakan = hadirMakanTransport * uangMakanPerHari;
            const totalUangTransport = hadirMakanTransport * uangTransportPerHari;
            const jaspelBruto = Math.round(jp.totalPoin * nilaiPerSatuPoin);

            const brutoRutinNonJaspel = gajiPokok + tunjanganJabatan + totalUangMakan + totalUangTransport;
            const totalPendapatan = brutoRutinNonJaspel + jaspelBruto;

            const telatKali = Math.max(0, toNum(r.telat_kali, 0));
            const alpaHari = Math.max(0, toNum(r.alpa ?? r.total_alpa, 0));
            const pswKali = Math.max(0, toNum(r.psw_kali, 0));
            const lupaKali = Math.max(0, toNum(r.tanpa_absen_pulang, 0));

            const dendaTelatNominal = telatKali * dendaTelat;
            const dendaAlpaNominal = alpaHari * dendaAlpa;
            const dendaPswNominal = pswKali * dendaPsw;
            const dendaLupaNominal = lupaKali * dendaLupa;
            const totalDenda = dendaTelatNominal + dendaAlpaNominal + dendaPswNominal + dendaLupaNominal;

            const tax = computePph21(r, {
                brutoRutinNonJaspel,
                jaspelBruto,
                totalMasuk: jp.totalMasuk
            }, config, periode);

            const totalPotongan = totalDenda + bpjsFlat + tax.totalPph;
            const takeHomePay = Math.max(0, totalPendapatan - totalPotongan);

            sumGajiPokok += gajiPokok;
            sumTunjanganAll += tunjanganJabatan + totalUangMakan + totalUangTransport;
            sumJaspel += jaspelBruto;
            sumPph21 += tax.totalPph;
            sumDenda += totalDenda;
            sumBpjs += bpjsFlat;
            sumPotonganAll += totalPotongan;
            sumThp += takeHomePay;

            return {
                no: idx + 1,
                id_karyawan: r.id_karyawan,
                nip: r.nip || '',
                nama: r.nama || r.nama_karyawan || '-',
                jabatan: r.jabatan || 'Staf',
                raw: r,
                jaspelInfo: jp,
                tax,
                income: {
                    gajiPokok,
                    tunjanganJabatan,
                    uangMakanPerHari,
                    uangTransportPerHari,
                    hadirMakanTransport,
                    totalUangMakan,
                    totalUangTransport,
                    jaspelBruto,
                    brutoRutinNonJaspel,
                    totalPendapatan
                },
                deduction: {
                    telatKali,
                    alpaHari,
                    pswKali,
                    lupaKali,
                    dendaTelatNominal,
                    dendaAlpaNominal,
                    dendaPswNominal,
                    dendaLupaNominal,
                    totalDenda,
                    bpjs: bpjsFlat,
                    pph21: tax.totalPph,
                    totalPotongan
                },
                takeHomePay
            };
        });

        return {
            periode: periode || '',
            config: {
                periode: periode || '',
                danaKapitasiBruto,
                persenJaspel,
                poolJaspel,
                totalAllPoin: Math.round(totalAllPoin * 100) / 100,
                nilaiPerSatuPoin,
                instansiMode: config.instansiMode === 'blud' ? 'blud' : 'non_blud',
                jaspelFormulaMode: config.jaspelFormulaMode === 'perbup_multiplier' ? 'perbup_multiplier' : 'pmk_additive',
                sakitDlMode: config.sakitDlMode || 'pasal7_combined_max3'
            },
            summary: {
                employeeCount: employees.length,
                sumGajiPokok,
                sumTunjanganAll,
                sumJaspel,
                sumPph21,
                sumDenda,
                sumBpjs,
                sumPotonganAll,
                sumThp
            },
            employees
        };
    }

    // =========================================================================
    // 8. RENDERER SLIP GAJI RESMI & STRUK KORPORAT (PRINT-READY)
    // =========================================================================
    function renderOfficialSlipHtml(empCalc, batchMeta, opt) {
        const options = opt || {};
        const styleMode = options.styleMode === 'struk_korporat' ? 'struk_korporat' : 'resmi_kop';
        const fontPreset = options.fontPreset || (styleMode === 'struk_korporat' ? 'mono' : 'serif_ledger');
        const showAuditBox = options.showAuditBox !== false;
        const autoPrint = Boolean(options.autoPrint);

        const instansiNama = options.instansiNama || 'PUSKESMAS WANA';
        const instansiLokasi = options.instansiLokasi || 'KABUPATEN LAMPUNG TIMUR';
        const instansiAlamat = options.instansiAlamat || 'Jl. Pengiran Iro Kusumo Wana Kec. Melinting, Kab. Lampung Timur';
        const kepalaNama = options.kepalaNama || '...........................';
        const kepalaNip = options.kepalaNip || '...........................';
        const bendaharaNama = options.bendaharaNama || options.petugasNama || '...........................';
        const bendaharaNip = options.bendaharaNip || options.petugasNip || '...........................';
        const kotaTtd = options.kotaTtd || instansiLokasi.replace(/^(KABUPATEN|KOTA)\s+/i, '');

        const emp = empCalc;
        const raw = emp.raw || {};
        const jp = emp.jaspelInfo;
        const inc = emp.income;
        const ded = emp.deduction;
        const tax = emp.tax;
        const meta = batchMeta || {};

        const nowDate = new Date();
        const tglCetak = nowDate.toLocaleDateString('id-ID', { day: 'numeric', month: 'long', year: 'numeric' });
        const periodeLabel = formatMonthId(meta.periode || '');
        const cleanPeriodeCode = String(meta.periode || 'BLN').replace(/[^0-9A-Za-z]/g, '');
        const slipNumber = `SLP/${meta.instansiMode === 'blud' ? 'BLUD' : 'JKN'}/${cleanPeriodeCode}/${String(emp.no || 1).padStart(3, '0')}`;
        const verifyHash = `PKM-${cleanPeriodeCode}-${String(emp.id_karyawan || '').slice(0, 6).toUpperCase()}-${Math.abs(Math.round(emp.takeHomePay)).toString(36).toUpperCase()}`;

        const fontStacks = {
            serif_ledger: {
                body: "'Times New Roman', Georgia, serif",
                num: "'Courier New', 'JetBrains Mono', monospace",
                heading: "'Times New Roman', Georgia, serif"
            },
            corporate_sans: {
                body: "'Inter', 'Segoe UI', Arial, sans-serif",
                num: "'JetBrains Mono', 'Courier New', monospace",
                heading: "'Inter', 'Segoe UI', Arial, sans-serif"
            },
            mono: {
                body: "'JetBrains Mono', 'Courier New', Consolas, monospace",
                num: "'JetBrains Mono', 'Courier New', Consolas, monospace",
                heading: "'JetBrains Mono', 'Courier New', Consolas, monospace"
            }
        };
        const activeFont = fontStacks[fontPreset] || fontStacks.serif_ledger;

        const fmtAcct = (n) => {
            const val = Math.round(toNum(n, 0));
            return `<span class="acct-wrap"><span class="acct-rp">Rp</span><span class="acct-val">${Math.abs(val).toLocaleString('id-ID')}</span></span>`;
        };
        const fmtAcctNeg = (n) => {
            const val = Math.round(toNum(n, 0));
            if (val === 0) return `<span class="acct-wrap"><span class="acct-rp">Rp</span><span class="acct-val">0</span></span>`;
            return `<span class="acct-wrap acct-neg"><span class="acct-rp">Rp</span><span class="acct-val">(${val.toLocaleString('id-ID')})</span></span>`;
        };

        const namaDisplay = escapeHtml(emp.nama);
        const nipDisplay = escapeHtml(emp.nip || emp.id_karyawan || '-');
        const statusDisplay = `${escapeHtml(tax.statusKepegawaian)}${tax.statusKepegawaian === 'PNS' ? ` / Gol. ${escapeHtml(tax.golongan)}` : ''}`;
        const tmtDisplay = raw.tmt_kerja ? String(raw.tmt_kerja).slice(0, 10) : '-';
        const formulaLabel = jp.formulaMode === 'perbup_multiplier'
            ? 'Variasi Perbup (Pengali % Hadir)'
            : 'Permenkes No. 6 Tahun 2022 (Penjumlahan Poin Murni)';
        const instansiLabel = meta.instansiMode === 'blud'
            ? 'BLUD (TER Gabungan)'
            : 'FKTP Non-BLUD (APBD)';
        const pelanggaranJam = (jp.akumulasiMenitPelanggaran / 60).toFixed(1);

        // Baris Penerimaan & Potongan (dibangun rapi berdampingan untuk tabel akuntansi)
        const penerimaanRows = [
            { label: 'Gaji Pokok', note: raw.gaji_pokok_custom ? 'Custom Pegawai' : 'Standar / Jabatan', val: inc.gajiPokok },
            { label: 'Tunjangan Jabatan', note: 'Tetap Bulanan', val: inc.tunjanganJabatan },
            { label: `Uang Makan (${inc.hadirMakanTransport} hr x ${formatRupiah(inc.uangMakanPerHari, false)})`, note: 'Hadir + DL', val: inc.totalUangMakan },
            { label: `Uang Transport (${inc.hadirMakanTransport} hr x ${formatRupiah(inc.uangTransportPerHari, false)})`, note: 'Hadir + DL', val: inc.totalUangTransport },
            { label: `Jasa Pelayanan Kapitasi JKN (${jp.totalPoin.toFixed(2)} Poin)`, note: `Pool ${meta.persenJaspel || 60}%`, val: inc.jaspelBruto }
        ];

        const potonganRows = [
            { label: `PPh Pasal 21 (${tax.rateLabel})`, note: tax.legalBasis, val: ded.pph21 },
            { label: 'Iuran BPJS Kesehatan / TK', note: 'Potongan Tetap', val: ded.bpjs },
            { label: `Denda Terlambat (${ded.telatKali}x)`, note: `${raw.telat_menit || 0} mnt`, val: ded.dendaTelatNominal },
            { label: `Denda Pulang Awal / PSW (${ded.pswKali}x)`, note: `${raw.psw_menit || 0} mnt`, val: ded.dendaPswNominal },
            { label: `Potongan Alpa (${ded.alpaHari} hr) & Lupa Out (${ded.lupaKali}x)`, note: 'Kedisiplinan', val: ded.dendaAlpaNominal + ded.dendaLupaNominal }
        ];

        const baseUrl = options.baseUrl || '/';
        const bodyResmiHtml = `
            <div class="paper sheet-resmi" id="slip-printable">
                <div class="watermark">DOKUMEN RESMI • VERIFIED</div>

                <div class="kop-header">
                    <div class="kop-logo-left">
                        <img src="Lambang_Kabupaten_Lampung_Timur.png" alt="Lambang Daerah" onerror="this.style.display='none'">
                    </div>
                    <div class="kop-center">
                        <div class="kop-line1">PEMERINTAH ${escapeHtml(instansiLokasi)}</div>
                        <div class="kop-line2">DINAS KESEHATAN</div>
                        <div class="kop-line3">UPTD ${escapeHtml(instansiNama)}</div>
                        <div class="kop-addr">${escapeHtml(instansiAlamat)}</div>
                    </div>
                    <div class="kop-logo-right">
                        <img src="husada.png" alt="Logo Bakti Husada" onerror="this.style.display='none'">
                    </div>
                </div>
                <div class="kop-divider"></div>

                <div class="doc-title-block">
                    <div class="doc-title">SLIP RINCIAN PENERIMAAN GAJI &amp; JASA PELAYANAN</div>
                    <div class="doc-sub">
                        <span>No. Slip: <strong>${escapeHtml(slipNumber)}</strong></span>
                        <span class="dot">•</span>
                        <span>Periode: <strong>${escapeHtml(periodeLabel)}</strong></span>
                        <span class="dot">•</span>
                        <span>Skema: <strong>${escapeHtml(instansiLabel)}</strong></span>
                    </div>
                </div>

                <table class="meta-table">
                    <tr>
                        <td class="m-lbl">Nama Pegawai</td>
                        <td class="m-sep">:</td>
                        <td class="m-val"><strong>${namaDisplay}</strong></td>
                        <td class="m-lbl">Status / Golongan</td>
                        <td class="m-sep">:</td>
                        <td class="m-val">${statusDisplay}</td>
                    </tr>
                    <tr>
                        <td class="m-lbl">NIP / ID Pegawai</td>
                        <td class="m-sep">:</td>
                        <td class="m-val mono-txt">${nipDisplay}</td>
                        <td class="m-lbl">Status PTKP / TER</td>
                        <td class="m-sep">:</td>
                        <td class="m-val mono-txt">${escapeHtml(tax.ptkp)} (Kat. ${escapeHtml(tax.terCategory)})</td>
                    </tr>
                    <tr>
                        <td class="m-lbl">Jabatan / Unit</td>
                        <td class="m-sep">:</td>
                        <td class="m-val">${escapeHtml(emp.jabatan)}</td>
                        <td class="m-lbl">Masa Kerja (TMT)</td>
                        <td class="m-sep">:</td>
                        <td class="m-val">${escapeHtml(jp.masaKerjaLabel)} (${jp.masaKerjaYears.toFixed(1)} thn${tmtDisplay !== '-' ? ', ' + escapeHtml(tmtDisplay) : ''})</td>
                    </tr>
                    <tr>
                        <td class="m-lbl">Jenis Ketenagaan</td>
                        <td class="m-sep">:</td>
                        <td class="m-val">${escapeHtml(jp.ketenagaanLabel)}${jp.isInferredKet ? ' <em>(Auto)</em>' : ''}${jp.isPenugasanKhusus ? ' <strong>[50% Poin]</strong>' : ''}</td>
                        <td class="m-lbl">Rekap Kehadiran</td>
                        <td class="m-sep">:</td>
                        <td class="m-val mono-txt">H:${jp.totalMasuk} • DL:${jp.totalDl} • S:${jp.totalSakit} • A:${ded.alpaHari} (Telat+PSW ${pelanggaranJam}j)</td>
                    </tr>
                </table>

                <div class="ledger-grid">
                    <div class="ledger-col">
                        <table class="ledger-table">
                            <thead>
                                <tr>
                                    <th>A. RINCIAN PENERIMAAN</th>
                                    <th class="col-amt">JUMLAH (IDR)</th>
                                </tr>
                            </thead>
                            <tbody>
                                ${penerimaanRows.map(row => `
                                    <tr>
                                        <td>
                                            <div class="item-name">${escapeHtml(row.label)}</div>
                                            <div class="item-note">${escapeHtml(row.note)}</div>
                                        </td>
                                        <td class="col-amt mono-num">${fmtAcct(row.val)}</td>
                                    </tr>
                                `).join('')}
                            </tbody>
                            <tfoot>
                                <tr class="subtotal-row">
                                    <td>TOTAL PENERIMAAN BRUTO (A)</td>
                                    <td class="col-amt mono-num">${fmtAcct(inc.totalPendapatan)}</td>
                                </tr>
                            </tfoot>
                        </table>
                    </div>
                    <div class="ledger-col">
                        <table class="ledger-table">
                            <thead>
                                <tr>
                                    <th>B. POTONGAN &amp; PAJAK (PPh 21)</th>
                                    <th class="col-amt">JUMLAH (IDR)</th>
                                </tr>
                            </thead>
                            <tbody>
                                ${potonganRows.map(row => `
                                    <tr>
                                        <td>
                                            <div class="item-name">${escapeHtml(row.label)}</div>
                                            <div class="item-note">${escapeHtml(row.note)}</div>
                                        </td>
                                        <td class="col-amt mono-num">${fmtAcctNeg(row.val)}</td>
                                    </tr>
                                `).join('')}
                            </tbody>
                            <tfoot>
                                <tr class="subtotal-row">
                                    <td>TOTAL POTONGAN (B)</td>
                                    <td class="col-amt mono-num">${fmtAcctNeg(ded.totalPotongan)}</td>
                                </tr>
                            </tfoot>
                        </table>
                    </div>
                </div>

                ${showAuditBox ? `
                <div class="audit-box">
                    <div class="audit-head">
                        <span>C. RINCIAN PERHITUNGAN POIN JASPEL (${escapeHtml(formulaLabel)})</span>
                        <span class="mono-num">Pool Jaspel ${meta.persenJaspel || 60}%: ${formatRupiah(meta.poolJaspel)} | Nilai/Poin: ${formatRupiah(meta.nilaiPerSatuPoin)}</span>
                    </div>
                    <table class="audit-table mono-num">
                        <thead>
                            <tr>
                                <th>Ketenagaan</th>
                                <th>Admin/Rangkap</th>
                                <th>PJ Program (${jp.jmlProgram})</th>
                                <th>Masa Kerja</th>
                                <th>Hadir (+1/hr)</th>
                                <th>Pot. 7 Jam</th>
                                <th>Skor Hadir Bersih</th>
                                <th>Poin Individu</th>
                                <th>Total Poin FKTP</th>
                            </tr>
                        </thead>
                        <tbody>
                            <tr>
                                <td>+${jp.poinKetenagaan}</td>
                                <td>+${jp.poinJabatanAdmin}</td>
                                <td>+${jp.poinProgram}</td>
                                <td>+${jp.poinMasaKerja}</td>
                                <td>${jp.hariHadirDiakui} hr</td>
                                <td>-${jp.penguranganTelatPoin}</td>
                                <td>${jp.poinKehadiran} (${jp.persenKehadiran}%)</td>
                                <td><strong>${jp.totalPoin.toFixed(2)}</strong></td>
                                <td>${toNum(meta.totalAllPoin, 0).toFixed(2)}</td>
                            </tr>
                        </tbody>
                    </table>
                    ${tax.decemberNote ? `<div class="dec-note">⚠ ${escapeHtml(tax.decemberNote)}</div>` : ''}
                </div>
                ` : ''}

                <div class="thp-box">
                    <div class="thp-top">
                        <div>
                            <div class="thp-label">PENGHASILAN BERSIH DITERIMA (TAKE HOME PAY)</div>
                            <div class="thp-sub">Rumus: Total Penerimaan (A) - Total Potongan (B)</div>
                        </div>
                        <div class="thp-value mono-num">${formatRupiah(emp.takeHomePay)}</div>
                    </div>
                    <div class="terbilang-line">
                        <span>Terbilang:</span> <strong><em># ${escapeHtml(terbilang(emp.takeHomePay))} #</em></strong>
                    </div>
                </div>

                <div class="ttd-grid">
                    <div class="ttd-col">
                        <div class="ttd-role-top">&nbsp;</div>
                        <div class="ttd-role">Pegawai Penerima,</div>
                        <div class="ttd-space"></div>
                        <div class="ttd-name">${namaDisplay}</div>
                        <div class="ttd-nip">NIP/ID. ${nipDisplay}</div>
                    </div>
                    <div class="ttd-col">
                        <div class="ttd-role-top">&nbsp;</div>
                        <div class="ttd-role">Bendahara JKN / Petugas,</div>
                        <div class="ttd-space"></div>
                        <div class="ttd-name">${escapeHtml(bendaharaNama)}</div>
                        <div class="ttd-nip">NIP. ${escapeHtml(bendaharaNip)}</div>
                    </div>
                    <div class="ttd-col">
                        <div class="ttd-role-top">${escapeHtml(kotaTtd)}, ${escapeHtml(tglCetak)}</div>
                        <div class="ttd-role">Mengetahui, Kepala ${escapeHtml(instansiNama)}</div>
                        <div class="ttd-space"></div>
                        <div class="ttd-name">${escapeHtml(kepalaNama)}</div>
                        <div class="ttd-nip">NIP. ${escapeHtml(kepalaNip)}</div>
                    </div>
                </div>

                <div class="doc-footer">
                    <span>Dicetak melalui Sistem Informasi Presensi &amp; Remunerasi ${escapeHtml(instansiNama)}</span>
                    <span class="mono-num">Kode Verifikasi: ${escapeHtml(verifyHash)}</span>
                </div>
            </div>
        `;

        const bodyStrukHtml = `
            <div class="paper sheet-struk" id="slip-printable">
                <div class="watermark">RAHASIA • CONFIDENTIAL</div>
                <div class="cut-line">- - - - - - - - - - - - - - - - ✂ POTONG DI SINI ✂ - - - - - - - - - - - - - - - -</div>
                <div class="struk-frame">
                    <div class="struk-top">
                        <div>
                            <div class="struk-instansi">${escapeHtml(instansiNama)} — DINAS KESEHATAN ${escapeHtml(instansiLokasi)}</div>
                            <div class="struk-addr">${escapeHtml(instansiAlamat)}</div>
                        </div>
                        <div class="struk-badge-col">
                            <div class="struk-title">SLIP GAJI PEGAWAI</div>
                            <div class="struk-meta">PERIODE : ${escapeHtml(periodeLabel.toUpperCase())}</div>
                            <div class="struk-meta">NO. REF : ${escapeHtml(slipNumber)}</div>
                        </div>
                    </div>

                    <div class="struk-emp-grid">
                        <div>
                            <div><span class="sk-lbl">NAMA / NIP</span>: <strong>${namaDisplay}</strong> (${nipDisplay})</div>
                            <div><span class="sk-lbl">JABATAN</span>: ${escapeHtml(emp.jabatan)}</div>
                            <div><span class="sk-lbl">KETENAGAAN</span>: ${escapeHtml(jp.ketenagaanLabel)}</div>
                        </div>
                        <div>
                            <div><span class="sk-lbl">STATUS / GOL</span>: ${statusDisplay} | PTKP: ${escapeHtml(tax.ptkp)} (${escapeHtml(tax.terCategory)})</div>
                            <div><span class="sk-lbl">MASA KERJA</span>: ${escapeHtml(jp.masaKerjaLabel)} (${jp.masaKerjaYears.toFixed(1)} thn)</div>
                            <div><span class="sk-lbl">PRESENSI</span>: H:${jp.totalMasuk} DL:${jp.totalDl} S:${jp.totalSakit} A:${ded.alpaHari} TELAT:${pelanggaranJam}j</div>
                        </div>
                    </div>

                    <div class="struk-cols">
                        <div class="struk-col">
                            <div class="struk-sec-title">[A] PENDAPATAN</div>
                            ${penerimaanRows.map(r => `
                                <div class="struk-row">
                                    <span class="s-name">${escapeHtml(r.label)}</span>
                                    <span class="s-dots"></span>
                                    <span class="s-val">${formatRupiah(r.val)}</span>
                                </div>
                            `).join('')}
                            <div class="struk-row struk-sub">
                                <span>TOTAL PENDAPATAN (A)</span>
                                <span class="s-val">${formatRupiah(inc.totalPendapatan)}</span>
                            </div>
                        </div>

                        <div class="struk-col">
                            <div class="struk-sec-title">[B] POTONGAN &amp; PAJAK</div>
                            ${potonganRows.map(r => `
                                <div class="struk-row">
                                    <span class="s-name">${escapeHtml(r.label)}</span>
                                    <span class="s-dots"></span>
                                    <span class="s-val">${formatRupiah(r.val)}</span>
                                </div>
                            `).join('')}
                            <div class="struk-row struk-sub">
                                <span>TOTAL POTONGAN (B)</span>
                                <span class="s-val">${formatRupiah(ded.totalPotongan)}</span>
                            </div>
                        </div>
                    </div>

                    ${showAuditBox ? `
                    <div class="struk-audit">
                        <strong>POIN JASPEL (${jp.formulaMode === 'perbup_multiplier' ? 'Perbup x%' : 'PMK 6/2022'}):</strong>
                        Ket=${jp.poinKetenagaan} | Admin=${jp.poinJabatanAdmin} | Prog(${jp.jmlProgram})=${jp.poinProgram} | MK=${jp.poinMasaKerja} | Hadir=${jp.hariHadirDiakui}hr (-7j:${jp.penguranganTelatPoin}) =>
                        <strong>${jp.totalPoin.toFixed(2)} Poin</strong> dari ${toNum(meta.totalAllPoin, 0).toFixed(2)} (@ ${formatRupiah(meta.nilaiPerSatuPoin)}/poin) | <strong>PPh 21:</strong> ${escapeHtml(tax.legalBasis)}
                    </div>
                    ` : ''}

                    <div class="struk-net-box">
                        <div class="struk-net-line">
                            <span>GAJI BERSIH DITERIMA (TAKE HOME PAY) :</span>
                            <span class="struk-net-amt">${formatRupiah(emp.takeHomePay)}</span>
                        </div>
                        <div class="struk-terbilang">TERBILANG: # ${escapeHtml(terbilang(emp.takeHomePay).toUpperCase())} #</div>
                    </div>

                    <div class="struk-sign-row">
                        <div>Penerima,<br><br><br><strong>${namaDisplay}</strong></div>
                        <div>Bendahara / Keuangan,<br><br><br><strong>${escapeHtml(bendaharaNama)}</strong></div>
                        <div>${escapeHtml(kotaTtd)}, ${escapeHtml(tglCetak)}<br>Kepala ${escapeHtml(instansiNama)},<br><br><strong>${escapeHtml(kepalaNama)}</strong></div>
                    </div>

                    <div class="struk-bottom-bar">
                        <span>STATUS: SAH &amp; TERVERIFIKASI SISTEM (${escapeHtml(verifyHash)})</span>
                        <span>RAHASIA • HANYA UNTUK YANG BERSANGKUTAN</span>
                    </div>
                </div>
                <div class="cut-line">- - - - - - - - - - - - - - - - ✂ POTONG DI SINI ✂ - - - - - - - - - - - - - - - -</div>
            </div>
        `;

        const chosenBody = styleMode === 'struk_korporat' ? bodyStrukHtml : bodyResmiHtml;

        return `<!DOCTYPE html>
<html lang="id">
<head>
    <meta charset="UTF-8">
    <base href="${escapeHtml(baseUrl)}">
    <title>Slip Gaji Resmi - ${namaDisplay} (${escapeHtml(meta.periode || '')})</title>
    <link rel="stylesheet" href="libs/fonts/fonts.css">
    <style>
        @page { size: A4 portrait; margin: 10mm 12mm; }
        * { box-sizing: border-box; }
        html, body {
            margin: 0; padding: 0;
            background: #334155;
            color: #0f172a;
            font-family: ${activeFont.body};
            -webkit-print-color-adjust: exact;
            print-color-adjust: exact;
        }
        .preview-toolbar {
            position: sticky; top: 0; z-index: 999;
            background: #0f172a; color: #f8fafc;
            padding: 10px 18px;
            display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 10px;
            border-bottom: 2px solid #c9a227;
            font-family: 'Inter', 'Segoe UI', sans-serif;
            box-shadow: 0 4px 16px rgba(0,0,0,0.35);
        }
        .tb-group { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; }
        .tb-title { font-size: 12px; font-weight: 800; letter-spacing: 0.04em; color: #fde68a; text-transform: uppercase; }
        .tb-btn {
            border: 1px solid rgba(255,255,255,0.22); background: rgba(255,255,255,0.08);
            color: #e2e8f0; padding: 6px 11px; border-radius: 6px; font-size: 11px; font-weight: 700; cursor: pointer;
            transition: all 0.15s;
        }
        .tb-btn:hover { background: rgba(255,255,255,0.18); color: #fff; }
        .tb-btn.active { background: #1e40af; border-color: #60a5fa; color: #fff; }
        .tb-btn-print { background: #16a34a; border-color: #22c55e; color: #fff; padding: 7px 15px; }
        .tb-btn-print:hover { background: #15803d; }
        .tb-select {
            background: #1e293b; color: #f8fafc; border: 1px solid #475569;
            border-radius: 6px; padding: 5px 9px; font-size: 11px; font-weight: 600; cursor: pointer;
        }

        .stage { padding: 20px 12px 40px; display: flex; justify-content: center; }
        .paper {
            width: 196mm; min-height: 132mm;
            background: #ffffff;
            padding: 11mm 13mm;
            box-shadow: 0 18px 45px rgba(0,0,0,0.45);
            position: relative;
            overflow: hidden;
        }
        .watermark {
            position: absolute; top: 47%; left: 50%;
            transform: translate(-50%, -50%) rotate(-24deg);
            font-size: 34px; font-weight: 800; letter-spacing: 6px;
            color: #0f172a; opacity: 0.038; white-space: nowrap;
            pointer-events: none; user-select: none;
            font-family: 'Inter', Arial, sans-serif;
        }

        /* ================= MODE 1: RESMI KOP PUSKESMAS ================= */
        .kop-header { display: flex; align-items: center; justify-content: space-between; gap: 10px; }
        .kop-logo-left, .kop-logo-right { width: 64px; height: 64px; display: flex; align-items: center; justify-content: center; flex-shrink: 0; }
        .kop-logo-left img, .kop-logo-right img { max-width: 100%; max-height: 100%; object-fit: contain; }
        .kop-center { flex: 1; text-align: center; font-family: 'Times New Roman', Georgia, serif; line-height: 1.2; }
        .kop-line1, .kop-line2 { font-size: 13px; font-weight: 700; text-transform: uppercase; letter-spacing: 0.5px; }
        .kop-line3 { font-size: 18px; font-weight: 900; text-transform: uppercase; letter-spacing: 1px; margin: 2px 0; }
        .kop-addr { font-size: 10.5px; font-style: italic; color: #1e293b; }
        .kop-divider { border-top: 2.5px solid #000; border-bottom: 1px solid #000; height: 4px; margin: 8px 0 12px; }

        .doc-title-block { text-align: center; margin-bottom: 11px; }
        .doc-title {
            font-family: ${activeFont.heading};
            font-size: 13.5px; font-weight: 800; text-transform: uppercase;
            text-decoration: underline; letter-spacing: 0.6px;
        }
        .doc-sub { font-size: 10.5px; color: #334155; margin-top: 3px; }
        .doc-sub .dot { margin: 0 6px; color: #94a3b8; }

        .meta-table {
            width: 100%; border-collapse: collapse; margin-bottom: 11px;
            font-size: 10.5px; border: 1px solid #475569; background: #fafbfc;
        }
        .meta-table td { padding: 3.5px 6px; vertical-align: top; border-bottom: 1px solid #e2e8f0; }
        .meta-table .m-lbl { width: 17%; font-weight: 700; color: #334155; white-space: nowrap; }
        .meta-table .m-sep { width: 1%; text-align: center; color: #475569; }
        .meta-table .m-val { width: 32%; color: #0f172a; }
        .mono-txt, .mono-num { font-family: ${activeFont.num}; font-variant-numeric: tabular-nums; }

        .ledger-grid { display: grid; grid-template-columns: 1fr 1fr; gap: 10px; margin-bottom: 10px; }
        .ledger-table { width: 100%; border-collapse: collapse; border: 1px solid #1e293b; font-size: 10.5px; }
        .ledger-table thead th {
            background: #e2e8f0; color: #0f172a;
            padding: 5px 7px; font-size: 10px; font-weight: 800; text-align: left;
            border-bottom: 1.5px solid #1e293b; letter-spacing: 0.3px;
            font-family: ${activeFont.heading};
        }
        .ledger-table th.col-amt, .ledger-table td.col-amt { text-align: right; width: 118px; white-space: nowrap; }
        .ledger-table tbody td { padding: 4.5px 7px; border-bottom: 1px dashed #cbd5e1; vertical-align: middle; }
        .item-name { font-weight: 600; color: #0f172a; line-height: 1.25; }
        .item-note { font-size: 9px; color: #64748b; line-height: 1.15; margin-top: 1px; }
        .ledger-table tfoot .subtotal-row td {
            background: #f1f5f9; border-top: 1.5px solid #1e293b;
            padding: 5.5px 7px; font-weight: 800; font-size: 10.5px;
        }

        .acct-wrap { display: flex; justify-content: space-between; align-items: baseline; width: 100%; }
        .acct-rp { font-size: 9.5px; color: #475569; margin-right: 4px; }
        .acct-val { font-weight: 700; }
        .acct-neg { color: #b91c1c; }

        .audit-box { border: 1px solid #64748b; margin-bottom: 10px; background: #ffffff; }
        .audit-head {
            background: #f1f5f9; border-bottom: 1px solid #94a3b8;
            padding: 4px 7px; font-size: 9.5px; font-weight: 800;
            display: flex; justify-content: space-between; flex-wrap: wrap; gap: 4px;
        }
        .audit-table { width: 100%; border-collapse: collapse; font-size: 9.5px; text-align: center; }
        .audit-table th { background: #f8fafc; padding: 3px 4px; border-bottom: 1px solid #cbd5e1; border-right: 1px solid #e2e8f0; font-weight: 700; font-size: 8.8px; color: #334155; }
        .audit-table td { padding: 4px 4px; border-right: 1px solid #e2e8f0; color: #0f172a; }
        .audit-table th:last-child, .audit-table td:last-child { border-right: none; }
        .dec-note { padding: 4px 7px; font-size: 9px; color: #92400e; background: #fffbeb; border-top: 1px solid #fde68a; }

        .thp-box {
            border: 2px solid #0f172a; background: #f8fafc; padding: 8px 11px; margin-bottom: 14px;
        }
        .thp-top { display: flex; justify-content: space-between; align-items: center; gap: 10px; }
        .thp-label { font-size: 11.5px; font-weight: 800; letter-spacing: 0.4px; }
        .thp-sub { font-size: 9.5px; color: #475569; }
        .thp-value { font-size: 19px; font-weight: 800; color: #065f46; }
        .terbilang-line {
            margin-top: 5px; padding-top: 4px; border-top: 1px dashed #94a3b8;
            font-size: 10px; color: #1e293b;
        }

        .ttd-grid { display: grid; grid-template-columns: repeat(3, 1fr); gap: 12px; text-align: center; font-size: 10.5px; margin-top: 12px; }
        .ttd-role-top { font-size: 10px; margin-bottom: 2px; }
        .ttd-role { font-weight: 600; }
        .ttd-space { height: 46px; }
        .ttd-name { font-weight: 700; text-decoration: underline; }
        .ttd-nip { font-size: 9.5px; font-family: ${activeFont.num}; }

        .doc-footer {
            margin-top: 12px; padding-top: 5px; border-top: 1px solid #cbd5e1;
            display: flex; justify-content: space-between; font-size: 8.5px; color: #64748b;
        }

        /* ================= MODE 2: STRUK KORPORAT / DOT-MATRIX ================= */
        .sheet-struk { font-family: ${activeFont.num}; padding: 9mm 11mm; min-height: auto; }
        .cut-line { text-align: center; font-size: 9px; color: #64748b; letter-spacing: 1px; margin: 4px 0; }
        .struk-frame { border: 1.5px solid #0f172a; padding: 9px 11px; background: #fff; }
        .struk-top { display: flex; justify-content: space-between; align-items: flex-start; border-bottom: 2px solid #0f172a; padding-bottom: 6px; margin-bottom: 7px; gap: 10px; }
        .struk-instansi { font-size: 11.5px; font-weight: 700; text-transform: uppercase; }
        .struk-addr { font-size: 9px; color: #475569; margin-top: 2px; }
        .struk-badge-col { text-align: right; }
        .struk-title { font-size: 13px; font-weight: 800; letter-spacing: 1.5px; background: #0f172a; color: #fff; padding: 2px 8px; display: inline-block; }
        .struk-meta { font-size: 9.5px; margin-top: 2px; }
        .struk-emp-grid { display: grid; grid-template-columns: 1fr 1fr; gap: 8px; font-size: 9.5px; border-bottom: 1px dashed #475569; padding-bottom: 6px; margin-bottom: 8px; line-height: 1.45; }
        .sk-lbl { display: inline-block; width: 76px; font-weight: 700; color: #334155; }
        .struk-cols { display: grid; grid-template-columns: 1fr 1fr; gap: 14px; margin-bottom: 8px; }
        .struk-sec-title { font-size: 10px; font-weight: 800; border-bottom: 1px solid #0f172a; padding-bottom: 2px; margin-bottom: 4px; }
        .struk-row { display: flex; align-items: baseline; font-size: 9.5px; padding: 2px 0; gap: 4px; }
        .struk-row .s-name { max-width: 64%; }
        .struk-row .s-dots { flex: 1; border-bottom: 1px dotted #94a3b8; margin: 0 3px; }
        .struk-row .s-val { font-weight: 700; white-space: nowrap; }
        .struk-sub { border-top: 1px solid #0f172a; margin-top: 4px; padding-top: 4px; font-weight: 800; justify-content: space-between; }
        .struk-audit { font-size: 8.8px; background: #f8fafc; border: 1px dashed #64748b; padding: 5px 7px; margin-bottom: 7px; line-height: 1.4; }
        .struk-net-box { border-top: 2px double #0f172a; border-bottom: 2px double #0f172a; padding: 6px 4px; margin-bottom: 10px; background: #f8fafc; }
        .struk-net-line { display: flex; justify-content: space-between; align-items: center; font-size: 11.5px; font-weight: 800; }
        .struk-net-amt { font-size: 15px; }
        .struk-terbilang { font-size: 8.8px; margin-top: 3px; color: #334155; }
        .struk-sign-row { display: grid; grid-template-columns: repeat(3, 1fr); gap: 8px; font-size: 9.2px; text-align: center; margin-top: 6px; font-family: ${activeFont.num}; }
        .struk-bottom-bar { border-top: 1px dashed #475569; margin-top: 8px; padding-top: 4px; display: flex; justify-content: space-between; font-size: 8px; color: #475569; }

        @media print {
            html, body { background: #fff !important; }
            .preview-toolbar { display: none !important; }
            .stage { padding: 0 !important; display: block !important; }
            .paper { width: 100% !important; min-height: auto !important; box-shadow: none !important; padding: 0 !important; }
            .sheet-struk { border: none; padding: 0 !important; }
        }
    </style>
</head>
<body>
    <div class="preview-toolbar" id="slip-preview-toolbar">
        <div class="tb-group">
            <span class="tb-title">Pratinjau Cetak Slip Gaji Resmi</span>
            <button type="button" class="tb-btn ${styleMode === 'resmi_kop' ? 'active' : ''}" data-switch-style="resmi_kop">🏛️ Resmi KOP Puskesmas</button>
            <button type="button" class="tb-btn ${styleMode === 'struk_korporat' ? 'active' : ''}" data-switch-style="struk_korporat">🧾 Struk Korporat / Dot-Matrix</button>
        </div>
        <div class="tb-group">
            <select class="tb-select" id="slip-font-select" title="Pilih Jenis Huruf Slip">
                <option value="serif_ledger" ${fontPreset === 'serif_ledger' ? 'selected' : ''}>Font: Resmi (Times + Monospace)</option>
                <option value="corporate_sans" ${fontPreset === 'corporate_sans' ? 'selected' : ''}>Font: Korporat (Inter + Monospace)</option>
                <option value="mono" ${fontPreset === 'mono' ? 'selected' : ''}>Font: Mesin Tik / Struk (Monospace)</option>
            </select>
            <label style="font-size:11px;display:inline-flex;align-items:center;gap:4px;cursor:pointer;">
                <input type="checkbox" id="slip-audit-toggle" ${showAuditBox ? 'checked' : ''}> Tampilkan Box Rincian Poin Jaspel
            </label>
            <button type="button" class="tb-btn tb-btn-print" onclick="window.print()">🖨️ Cetak / Simpan PDF</button>
        </div>
    </div>
    <div class="stage">${chosenBody}</div>
    <script>
        (function(){
            function applyPreviewChange(patch) {
                if (window.opener && typeof window.opener.__rerenderSlipWindow === 'function') {
                    window.opener.__rerenderSlipWindow(window, patch);
                    return;
                }
                if (window.location && window.location.pathname && window.location.pathname.indexOf('/api/slip_gaji/print') !== -1) {
                    var u = new URL(window.location.href);
                    if (patch.styleMode) u.searchParams.set('style', patch.styleMode);
                    if (patch.fontPreset) u.searchParams.set('font', patch.fontPreset);
                    if (typeof patch.showAuditBox === 'boolean') u.searchParams.set('audit', patch.showAuditBox ? '1' : '0');
                    u.searchParams.set('autoprint', '0');
                    window.location.href = u.toString();
                }
            }
            document.querySelectorAll('[data-switch-style]').forEach(function(btn){
                btn.addEventListener('click', function(){
                    var style = btn.getAttribute('data-switch-style');
                    var defaultFont = style === 'struk_korporat' ? 'mono' : 'serif_ledger';
                    applyPreviewChange({ styleMode: style, fontPreset: defaultFont });
                });
            });
            var fontSel = document.getElementById('slip-font-select');
            if (fontSel) {
                fontSel.addEventListener('change', function(){
                    applyPreviewChange({ fontPreset: fontSel.value });
                });
            }
            var auditChk = document.getElementById('slip-audit-toggle');
            if (auditChk) {
                auditChk.addEventListener('change', function(){
                    applyPreviewChange({ showAuditBox: Boolean(auditChk.checked) });
                });
            }
        })();
    </script>
    ${autoPrint ? '<script>window.addEventListener("load", function(){ setTimeout(function(){ window.print(); }, 450); });</script>' : ''}
</body>
</html>`;
    }

    /**
     * Render Daftar Nominatif Penerimaan Jaspel & Potongan PPh 21 Kolektif (A4 Landscape SPJ Puskesmas)
     */
    function renderBatchNominatifHtml(batch, options) {
        const opts = options || {};
        const meta = (batch && batch.meta) ? batch.meta : {};
        const employees = (batch && Array.isArray(batch.employees)) ? batch.employees : [];
        const inst = opts.instansi || {};
        const sig = opts.signatures || {};

        const instansiNama = inst.nama || 'UPTD PUSKESMAS WANA';
        const instansiAlamat = inst.alamat || 'Jl. Lintas Timur Kec. Melinting, Kab. Lampung Timur';
        const instansiLokasi = inst.lokasi || 'KABUPATEN LAMPUNG TIMUR';
        const pemdaKop = inst.pemda || `PEMERINTAH ${instansiLokasi}`;
        const dinasKop = inst.dinas || 'DINAS KESEHATAN';
        const logoPemda = inst.logo_pemda || 'Lambang_Kabupaten_Lampung_Timur.png';
        const logoPkm = inst.logo_puskesmas || 'husada.png';
        const kotaTtd = sig.kota || inst.kota || 'Wana';
        const kepalaNama = sig.kepalaNama || 'dr. Kepala Puskesmas';
        const kepalaNip = sig.kepalaNip || '-';
        const bendaharaNama = sig.bendaharaNama || 'Bendahara JKN / Pengeluaran';
        const bendaharaNip = sig.bendaharaNip || '-';
        const baseUrl = opts.baseHref || (typeof window !== 'undefined' && window.location ? window.location.origin + '/' : '');
        const periodeLabel = formatMonthId(meta.periode || '');
        const showPointDetail = opts.showPointDetail !== false;
        const autoPrint = opts.autoPrint === true;

        const d = new Date();
        const bulanId = ['Januari','Februari','Maret','April','Mei','Juni','Juli','Agustus','September','Oktober','November','Desember'];
        const tglCetak = `${d.getDate()} ${bulanId[d.getMonth()]} ${d.getFullYear()}`;

        let sumPoin = 0;
        let sumRutin = 0;
        let sumJaspel = 0;
        let sumBruto = 0;
        let sumPph = 0;
        let sumPotLain = 0;
        let sumThp = 0;

        const rowsHtml = employees.map((emp, idx) => {
            const jp = emp.jaspelInfo || {};
            const inc = emp.income || {};
            const ded = emp.deduction || {};
            const tax = emp.tax || {};
            const raw = emp.raw || {};

            const poin = toNum(jp.totalPoin, 0);
            const rutin = toNum(inc.brutoRutinNonJaspel, 0);
            const jaspel = toNum(inc.jaspelBruto, 0);
            const bruto = toNum(inc.totalPendapatan, rutin + jaspel);
            const pph = toNum(tax.totalPph, 0);
            const potLain = toNum(ded.totalDenda, 0) + toNum(ded.bpjs ?? ded.bpjsFlat, 0);
            const thp = toNum(emp.takeHomePay, Math.max(0, bruto - pph - potLain));

            sumPoin += poin;
            sumRutin += rutin;
            sumJaspel += jaspel;
            sumBruto += bruto;
            sumPph += pph;
            sumPotLain += potLain;
            sumThp += thp;

            const noUrut = idx + 1;
            const nipText = emp.nip || raw.nip || emp.id_karyawan || '-';
            const ptkpText = tax.ptkp || raw.status_ptkp || 'TK/0';
            const statusAsn = (jp.statusAsn || tax.statusAsn || 'Non-ASN').toUpperCase();
            const isLeftSign = noUrut % 2 === 1;
            const tarifPct = tax.effectiveRate !== undefined
                ? `${(toNum(tax.effectiveRate, 0) * 100).toFixed(2)}%`
                : (tax.label || '');

            const pointBreakdown = showPointDetail
                ? `<div class="sub-muted">Ket:${toNum(jp.poinKetenagaan,0)} | Adm:${toNum(jp.poinJabatanAdmin,0)+toNum(jp.poinProgram,0)} | MK:${toNum(jp.poinMasaKerja,0)} | Hdr:${toNum(jp.poinKehadiran,0)}</div>`
                : '';

            return `
            <tr>
                <td class="c-center mono-num">${noUrut}</td>
                <td>
                    <div class="emp-name">${escapeHtml(emp.nama || '-')}</div>
                    <div class="sub-muted">NIP/ID: ${escapeHtml(String(nipText))} • ${escapeHtml(emp.jabatan || 'Staf')}</div>
                </td>
                <td class="c-center">
                    <span class="pill-asn">${escapeHtml(statusAsn)}</span>
                    <div class="sub-muted">${escapeHtml(ptkpText)}</div>
                </td>
                <td class="c-right mono-num">
                    <strong>${poin.toFixed(2)}</strong>
                    ${pointBreakdown}
                </td>
                <td class="c-right mono-num">${formatRupiah(rutin).replace('Rp ', '')}</td>
                <td class="c-right mono-num strong-amt">${formatRupiah(jaspel).replace('Rp ', '')}</td>
                <td class="c-right mono-num">${formatRupiah(bruto).replace('Rp ', '')}</td>
                <td class="c-right mono-num tax-amt">
                    ${formatRupiah(pph).replace('Rp ', '')}
                    <div class="sub-muted">${escapeHtml(String(tarifPct))}</div>
                </td>
                <td class="c-right mono-num">${formatRupiah(potLain).replace('Rp ', '')}</td>
                <td class="c-right mono-num thp-amt">${formatRupiah(thp).replace('Rp ', '')}</td>
                <td class="sig-cell ${isLeftSign ? 'sig-left' : 'sig-right'}">
                    <span>${noUrut}. .....................</span>
                </td>
            </tr>`;
        }).join('');

        const totalAllPoin = toNum(meta.totalAllPoin, sumPoin);
        const nilaiPerPoin = toNum(meta.nilaiPerSatuPoin, totalAllPoin > 0 ? (toNum(meta.poolJaspel, 0) / totalAllPoin) : 0);
        const taxSchemeText = meta.taxScheme === 'blud_ter'
            ? 'BLUD / Swasta (PP 58/2023 TER)'
            : 'Non-BLUD APBD / Bendahara Pemerintah (PP 80/2010 + PMK 168/2023)';
        const verifyCode = `NOM-${String(meta.periode || '0000').replace(/[^0-9]/g, '')}-${employees.length}-${String(Math.round(sumThp)).slice(-4)}`;

        return `<!DOCTYPE html>
<html lang="id">
<head>
    <meta charset="UTF-8">
    <base href="${escapeHtml(baseUrl)}">
    <title>Daftar Nominatif Jaspel & PPh 21 - ${escapeHtml(periodeLabel)}</title>
    <link rel="stylesheet" href="libs/fonts/fonts.css">
    <style>
        @page { size: A4 landscape; margin: 9mm 10mm; }
        * { box-sizing: border-box; }
        html, body {
            margin: 0; padding: 0;
            background: #334155; color: #0f172a;
            font-family: 'Times New Roman', Times, serif;
            -webkit-print-color-adjust: exact; print-color-adjust: exact;
        }
        body.font-modern { font-family: 'Inter', 'Segoe UI', sans-serif; }
        .preview-toolbar {
            position: sticky; top: 0; z-index: 999;
            background: #0f172a; color: #f8fafc;
            padding: 10px 18px;
            display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 10px;
            border-bottom: 2px solid #c9a227;
            font-family: 'Inter', 'Segoe UI', sans-serif;
            box-shadow: 0 4px 16px rgba(0,0,0,0.35);
        }
        .tb-group { display: flex; flex-wrap: wrap; align-items: center; gap: 10px; }
        .tb-title { font-size: 12px; font-weight: 800; letter-spacing: 0.04em; color: #fde68a; text-transform: uppercase; }
        .tb-select {
            background: #1e293b; color: #f8fafc; border: 1px solid #475569;
            border-radius: 6px; padding: 5px 10px; font-size: 11px; font-weight: 600; cursor: pointer;
        }
        .tb-btn-print {
            border: 1px solid #22c55e; background: #16a34a; color: #fff;
            padding: 7px 16px; border-radius: 6px; font-size: 11px; font-weight: 700; cursor: pointer;
        }
        .tb-btn-print:hover { background: #15803d; }
        .stage { padding: 18px 12px 36px; display: flex; justify-content: center; }
        .sheet {
            width: 277mm; min-height: 190mm;
            background: #ffffff;
            padding: 9mm 10mm;
            box-shadow: 0 18px 45px rgba(0,0,0,0.45);
        }
        .kop {
            display: grid; grid-template-columns: 54px 1fr 54px; align-items: center; gap: 12px;
            border-bottom: 3px double #0f172a; padding-bottom: 7px; margin-bottom: 9px;
        }
        .kop img { width: 48px; height: 48px; object-fit: contain; justify-self: center; }
        .kop-text { text-align: center; line-height: 1.25; }
        .kop-pemda { font-size: 11px; font-weight: 700; letter-spacing: 0.06em; text-transform: uppercase; }
        .kop-dinas { font-size: 11.5px; font-weight: 700; text-transform: uppercase; }
        .kop-pkm { font-size: 15px; font-weight: 800; letter-spacing: 0.04em; text-transform: uppercase; }
        .kop-addr { font-size: 9.5px; color: #334155; }
        .doc-head { text-align: center; margin-bottom: 8px; }
        .doc-title { font-size: 12.5px; font-weight: 800; text-transform: uppercase; text-decoration: underline; letter-spacing: 0.03em; }
        .doc-sub { font-size: 10px; color: #334155; margin-top: 2px; }
        .meta-bar {
            display: grid; grid-template-columns: repeat(5, 1fr); gap: 6px;
            background: #f8fafc; border: 1px solid #cbd5e1; border-radius: 4px;
            padding: 6px 8px; margin-bottom: 8px; font-size: 9.5px;
        }
        .meta-cell span { display: block; color: #64748b; font-size: 8.5px; text-transform: uppercase; }
        .meta-cell strong { color: #0f172a; font-size: 10px; }
        table { width: 100%; border-collapse: collapse; font-size: 9.2px; }
        thead { display: table-header-group; }
        tr { page-break-inside: avoid; }
        th, td { border: 1px solid #94a3b8; padding: 4px 5px; vertical-align: middle; }
        thead th {
            background: #0f2942; color: #ffffff;
            font-weight: 700; text-align: center; font-size: 8.8px; text-transform: uppercase;
            letter-spacing: 0.02em;
        }
        tbody tr:nth-child(even) { background: #f8fafc; }
        tfoot td {
            background: #eff6ff; font-weight: 800; border-top: 2px solid #0f172a;
            font-size: 9.5px; color: #0f172a;
        }
        .c-center { text-align: center; }
        .c-right { text-align: right; }
        .mono-num { font-family: 'JetBrains Mono', monospace; font-variant-numeric: tabular-nums; }
        .emp-name { font-weight: 700; color: #0f172a; font-size: 9.5px; }
        .sub-muted { font-size: 7.8px; color: #475569; line-height: 1.25; margin-top: 1px; }
        .pill-asn {
            display: inline-block; padding: 1px 4px; border-radius: 3px;
            background: #e2e8f0; color: #0f172a; font-weight: 700; font-size: 8px;
        }
        .strong-amt { color: #1e3a8a; font-weight: 700; }
        .tax-amt { color: #991b1b; }
        .thp-amt { font-weight: 800; color: #065f46; }
        .sig-cell { width: 92px; height: 26px; font-size: 8.5px; color: #334155; }
        .sig-left { text-align: left; }
        .sig-right { text-align: right; }
        .terbilang-strip {
            margin-top: 7px; padding: 5px 8px;
            background: #f8fafc; border: 1px solid #cbd5e1; border-left: 3px solid #0f2942;
            font-size: 9.5px;
        }
        .ttd-wrap {
            margin-top: 14px; display: grid; grid-template-columns: 1fr 1fr 1fr; gap: 18px;
            font-size: 9.8px; text-align: center; page-break-inside: avoid;
        }
        .ttd-space { height: 48px; }
        .ttd-name { font-weight: 700; text-decoration: underline; }
        .doc-foot {
            margin-top: 10px; border-top: 1px dashed #cbd5e1; padding-top: 4px;
            display: flex; justify-content: space-between; font-size: 8px; color: #64748b;
        }
        @media print {
            body { background: #fff !important; }
            .preview-toolbar { display: none !important; }
            .stage { padding: 0 !important; }
            .sheet { width: 100% !important; min-height: auto !important; padding: 0 !important; box-shadow: none !important; }
        }
    </style>
</head>
<body>
    <div class="preview-toolbar">
        <div class="tb-group">
            <span class="tb-title">Daftar Nominatif Jaspel &amp; PPh 21</span>
            <select id="nom-font-sel" class="tb-select">
                <option value="formal" selected>Font SPJ Formal (Times New Roman)</option>
                <option value="modern">Font Modern Ledger (Inter + Mono)</option>
            </select>
            <label style="font-size:11px;display:inline-flex;align-items:center;gap:5px;cursor:pointer;">
                <input type="checkbox" id="nom-detail-chk" ${showPointDetail ? 'checked' : ''}> Rincian Sub-Poin
            </label>
        </div>
        <div class="tb-group">
            <button type="button" class="tb-btn-print" onclick="window.print()">Cetak / Simpan PDF (A4 Landscape)</button>
        </div>
    </div>
    <div class="stage">
        <div class="sheet">
            <div class="kop">
                <img src="${escapeHtml(logoPemda)}" alt="Logo Pemda" onerror="this.style.display='none'">
                <div class="kop-text">
                    <div class="kop-pemda">${escapeHtml(pemdaKop)}</div>
                    <div class="kop-dinas">${escapeHtml(dinasKop)}</div>
                    <div class="kop-pkm">${escapeHtml(instansiNama)}</div>
                    <div class="kop-addr">${escapeHtml(instansiAlamat)}</div>
                </div>
                <img src="${escapeHtml(logoPkm)}" alt="Logo Puskesmas" onerror="this.style.display='none'">
            </div>
            <div class="doc-head">
                <div class="doc-title">DAFTAR NOMINATIF PENERIMAAN JASA PELAYANAN (JASPEL) &amp; PEMOTONGAN PPh PASAL 21</div>
                <div class="doc-sub">Periode Pembayaran: <strong>${escapeHtml(periodeLabel)}</strong> • Dasar Perhitungan: Permenkes No. 6 Tahun 2022 &amp; ${escapeHtml(taxSchemeText)}</div>
            </div>
            <div class="meta-bar">
                <div class="meta-cell"><span>Dana Kapitasi Bruto</span><strong class="mono-num">${formatRupiah(meta.danaKapitasiBruto || 0)}</strong></div>
                <div class="meta-cell"><span>Pool Jaspel (${toNum(meta.persenJaspel, 60)}%)</span><strong class="mono-num">${formatRupiah(meta.poolJaspel || 0)}</strong></div>
                <div class="meta-cell"><span>Total Poin FKTP</span><strong class="mono-num">${totalAllPoin.toFixed(2)} poin</strong></div>
                <div class="meta-cell"><span>Nilai 1 Poin Jaspel</span><strong class="mono-num">${formatRupiah(Math.round(nilaiPerPoin))}</strong></div>
                <div class="meta-cell"><span>Jumlah Penerima</span><strong class="mono-num">${employees.length} Pegawai</strong></div>
            </div>
            <table>
                <thead>
                    <tr>
                        <th style="width:26px;">No</th>
                        <th>Nama Pegawai / NIP / Jabatan</th>
                        <th style="width:58px;">Status &amp; PTKP</th>
                        <th style="width:118px;">Poin PMK 6/2022</th>
                        <th style="width:76px;">Gaji &amp; Tunj. (Rp)</th>
                        <th style="width:78px;">Jaspel Bruto (Rp)</th>
                        <th style="width:82px;">Total Bruto (Rp)</th>
                        <th style="width:72px;">PPh 21 (Rp)</th>
                        <th style="width:68px;">Pot. Lain (Rp)</th>
                        <th style="width:86px;">THP Bersih (Rp)</th>
                        <th style="width:94px;">Tanda Tangan</th>
                    </tr>
                </thead>
                <tbody>
                    ${rowsHtml || '<tr><td colspan="11" class="c-center" style="padding:18px;color:#64748b;">Tidak ada data pegawai pada periode ini.</td></tr>'}
                </tbody>
                <tfoot>
                    <tr>
                        <td colspan="3" class="c-center">TOTAL KESELURUHAN (${employees.length} PEGAWAI)</td>
                        <td class="c-right mono-num">${sumPoin.toFixed(2)}</td>
                        <td class="c-right mono-num">${formatRupiah(sumRutin).replace('Rp ', '')}</td>
                        <td class="c-right mono-num">${formatRupiah(sumJaspel).replace('Rp ', '')}</td>
                        <td class="c-right mono-num">${formatRupiah(sumBruto).replace('Rp ', '')}</td>
                        <td class="c-right mono-num">${formatRupiah(sumPph).replace('Rp ', '')}</td>
                        <td class="c-right mono-num">${formatRupiah(sumPotLain).replace('Rp ', '')}</td>
                        <td class="c-right mono-num">${formatRupiah(sumThp).replace('Rp ', '')}</td>
                        <td class="c-center">LUNAS</td>
                    </tr>
                </tfoot>
            </table>
            <div class="terbilang-strip">
                <strong>Terbilang Total Jaspel Bruto:</strong> <em># ${escapeHtml(terbilang(sumJaspel))} #</em> &nbsp;|&nbsp;
                <strong>Terbilang Total THP Dibayarkan:</strong> <em># ${escapeHtml(terbilang(sumThp))} #</em>
            </div>
            <div class="ttd-wrap">
                <div>
                    <div>Mengetahui / Menyetujui,</div>
                    <div>Kepala ${escapeHtml(instansiNama)}</div>
                    <div class="ttd-space"></div>
                    <div class="ttd-name">${escapeHtml(kepalaNama)}</div>
                    <div>NIP. ${escapeHtml(kepalaNip)}</div>
                </div>
                <div>
                    <div>Telah Diperiksa &amp; Diverifikasi,</div>
                    <div>Tim Pengelola JKN / Verifikator</div>
                    <div class="ttd-space"></div>
                    <div class="ttd-name">( ........................................ )</div>
                    <div>NIP. ....................................</div>
                </div>
                <div>
                    <div>${escapeHtml(kotaTtd)}, ${escapeHtml(tglCetak)}</div>
                    <div>Bendahara JKN / Pengeluaran Pembantu</div>
                    <div class="ttd-space"></div>
                    <div class="ttd-name">${escapeHtml(bendaharaNama)}</div>
                    <div>NIP. ${escapeHtml(bendaharaNip)}</div>
                </div>
            </div>
            <div class="doc-foot">
                <span>Dicetak melalui Sistem Remunerasi &amp; Presensi ${escapeHtml(instansiNama)}</span>
                <span class="mono-num">Kode Verifikasi Nominatif: ${escapeHtml(verifyCode)}</span>
            </div>
        </div>
    </div>
    <script>
        (function(){
            var fs = document.getElementById('nom-font-sel');
            if (fs) {
                fs.addEventListener('change', function(){
                    document.body.classList.toggle('font-modern', fs.value === 'modern');
                });
            }
            var dc = document.getElementById('nom-detail-chk');
            if (dc) {
                dc.addEventListener('change', function(){
                    document.querySelectorAll('tbody .sub-muted').forEach(function(el){
                        if (el.textContent.indexOf('Ket:') !== -1) {
                            el.style.display = dc.checked ? '' : 'none';
                        }
                    });
                });
            }
        })();
    </script>
    ${autoPrint ? '<script>window.addEventListener("load", function(){ setTimeout(function(){ window.print(); }, 450); });</script>' : ''}
</body>
</html>`;
    }

    return {
        JENIS_KETENAGAAN_LIST,
        JENIS_KETENAGAAN_MAP,
        TUGAS_ADMIN_MAP,
        MASA_KERJA_TIERS,
        TER_TABLE_A,
        TER_TABLE_B,
        TER_TABLE_C,
        PTKP_MAP,
        PASAL_17_LAYERS,
        formatRupiah,
        formatMonthId,
        terbilang,
        normalizePtkp,
        getTerInfo,
        lookupTerRate,
        calculatePasal17Progressive,
        inferJenisKetenagaan,
        inferTugasAdmin,
        computeMasaKerjaYears,
        getMasaKerjaTier,
        computeEmployeeJaspelPoints,
        computePph21,
        computeBatchPayroll,
        renderOfficialSlipHtml,
        renderBatchNominatifHtml
    };
}));
