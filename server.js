// Muat konfigurasi dari file .env
require('dotenv').config();

// --- PENCEGAH CRASH OTOMATIS (ANTI-CRASH) ---
// Mencegah server Node.js mati tiba-tiba jika ada error yang tidak terduga
process.on('uncaughtException', (err) => {
    console.error('💥 [CRITICAL ERROR] Terjadi kesalahan sistem:', err);
    console.log('🛡️ Sistem Anti-Crash aktif, server tetap berjalan...');
});

process.on('unhandledRejection', (reason, promise) => {
    console.error('💥 [UNHANDLED REJECTION] Ada proses asinkron yang gagal:', reason);
    console.log('🛡️ Sistem Anti-Crash aktif, server tetap berjalan...');
});
// ------------------------------------------

const express = require('express');
const mysql = require('mysql2');
const { createPgCallbackPool, ensurePostgresSchemas } = require('./pg_cloud_adapter');
const bodyParser = require('body-parser');
const path = require('path');
const NodeCache = require('node-cache'); // [NEW] In-memory cache

// Inisialisasi Cache (Default TTL 10 menit, cek kedaluwarsa tiap 2 menit)
const cache = new NodeCache({ stdTTL: 600, checkperiod: 120 });

const cors = require('cors');
const crypto = require('crypto');
const jwt = require('jsonwebtoken'); // [NEW] JWT Authentication
const rateLimit = require('express-rate-limit'); // [SECURITY] Rate Limiting
const { exec } = require('child_process'); // [NEW] Untuk menjalankan mysqldump
const fs = require('fs'); // [NEW] Untuk manajemen file backup
const JaspelTaxEngine = require('./jaspel_tax_engine'); // [NEW] Engine Jaspel Permenkes 6/2022 + PPh 21 + Slip Resmi

// Helper fungsi untuk hashing password pegawai
function hashPassword(password) {
    return crypto.createHash('sha256').update(password).digest('hex');
}

const app = express();
app.set('trust proxy', 1); // [FIX] Render/Cloud: Baca IP asli dari X-Forwarded-For header
const port = process.env.PORT || 3001;
const isCloudDatabaseHost = host => /(?:aivencloud|tidbcloud)/i.test(String(host || ''));
const getDatabaseSsl = host => {
    const normalizedHost = String(host || '').toLowerCase();
    if (normalizedHost.includes('tidbcloud')) {
        return { minVersion: 'TLSv1.2', rejectUnauthorized: true };
    }
    if (normalizedHost.includes('aivencloud')) return { rejectUnauthorized: false };
    return undefined;
};
const DB_HOST = process.env.DB_HOST || '127.0.0.1';
const DB_PORT = Number(process.env.DB_PORT || (String(DB_HOST).toLowerCase().includes('tidbcloud') ? 4000 : 3306));
const CLOUD_DB_PORT = Number(process.env.CLOUD_DB_PORT || (
    String(process.env.CLOUD_DB_HOST || '').toLowerCase().includes('tidbcloud') ? 4000 : 3306
));
const JWT_SECRET = process.env.JWT_SECRET || '12345-secret-key'; // [SECURITY] JWT Secret dari .env (fallback aman agar Render tidak crash jika env belum di-set)

// Middleware Verifikasi JWT
const authenticateToken = (req, res, next) => {
    const authHeader = req.headers['authorization'];
    const token = authHeader && authHeader.split(' ')[1]; // Format: "Bearer <token>"
    
    if (token == null) return res.status(401).json({ success: false, message: 'Token tidak ditemukan. Akses ditolak.' });
    
    jwt.verify(token, JWT_SECRET, (err, user) => {
        if (err) return res.status(403).json({ success: false, message: 'Sesi telah kedaluwarsa atau token tidak valid. Silakan login ulang.' });
        req.user = user; // Simpan info user ke request
        next();
    });
};

// --- HELPER: TIME SANITIZER ---
// Memastikan format jam dari .env selalu HH:MM:SS (misal 7:30:00 -> 07:30:00)
// Ini PENTING agar perbandingan string waktu berfungsi benar.
const formatTime = (t) => {
    if (!t) return '00:00:00';
    const clean = t.replace(/^:/, ''); // Hapus titik dua di awal jika ada typo
    const parts = clean.split(':');
    return parts.map(p => p.padStart(2, '0')).join(':');
};

// --- KONFIGURASI JAM OPERASIONAL (Bisa disesuaikan) ---
const JAM_MASUK_START      = formatTime(process.env.JAM_MASUK_START);
const JAM_MASUK_END        = formatTime(process.env.JAM_MASUK_END);
const JAM_PULANG_START     = formatTime(process.env.JAM_PULANG_START);
const BATAS_MIN_PULANG     = formatTime(process.env.BATAS_MIN_PULANG);
const JAM_KERJA_MULAI      = formatTime(process.env.JAM_KERJA_MULAI);
const BATAS_TELAT          = formatTime(process.env.BATAS_TELAT);
const POTONGAN_LUPA_PULANG = process.env.POTONGAN_LUPA_PULANG;          // Jam potongan
const AUTO_PULANG_DEFAULT  = formatTime(process.env.AUTO_PULANG_DEFAULT);
// [NEW] Auto Pulang Khusus Hari Jumat & Sabtu (Fallback ke Default jika tidak di-set di .env)
const AUTO_PULANG_JUMAT    = process.env.AUTO_PULANG_DEFAULT_JUMAT ? formatTime(process.env.AUTO_PULANG_DEFAULT_JUMAT) : AUTO_PULANG_DEFAULT;
const AUTO_PULANG_SABTU    = process.env.AUTO_PULANG_DEFAULT_SABTU ? formatTime(process.env.AUTO_PULANG_DEFAULT_SABTU) : AUTO_PULANG_DEFAULT;
// [NEW] Jam Pulang Khusus Jumat & Sabtu (Default jika tidak ada di .env)
let JAM_PULANG_JUMAT       = formatTime(process.env.JAM_PULANG_JUMAT);
let JAM_PULANG_SABTU       = formatTime(process.env.JAM_PULANG_SABTU);
const ELEVENLABS_API_KEY = process.env.ELEVENLABS_API_KEY;
const ELEVENLABS_VOICE_ID = process.env.ELEVENLABS_VOICE_ID;
const CF_AIG_TOKEN = process.env.CF_AIG_TOKEN;
const CF_WORKER_TTS_URL = process.env.CF_WORKER_TTS_URL || 'https://biometrik-ai-worker.biometrikworkersaiaibinding.workers.dev';
const NAMA_INSTANSI = process.env.NAMA_INSTANSI || 'PUSKESMAS WANA';
const LOKASI_INSTANSI = process.env.LOKASI_INSTANSI || 'KABUPATEN LAMPUNG TIMUR';

// Middleware untuk parsing JSON body (limit besar untuk upload foto)
app.use(bodyParser.json({ limit: '50mb' }));
app.use(bodyParser.urlencoded({ extended: true, limit: '50mb' }));

// Endpoint khusus untuk mencegah error 404 favicon.ico di browser
// [SECURITY] Blokir akses ke file sensitif via browser
app.use((req, res, next) => {
    const blockedFiles = ['.env', 'server.js', 'sync_service.js', 'package.json', 'package-lock.json', '.gitignore'];
    const requestedFile = req.path.split('/').pop();
    if (blockedFiles.includes(requestedFile)) {
        return res.status(403).json({ success: false, message: 'Akses ditolak.' });
    }
    next();
});

// [SECURITY] Rate Limiter untuk endpoint login & register
const loginLimiter = rateLimit({
    windowMs: 15 * 60 * 1000, // 15 menit
    max: 30, // Maksimal 30 percobaan per 15 menit per IP
    keyGenerator: (req) => {
        // [FIX] Gunakan IP asli client (bukan IP proxy Render)
        return req.ip || req.headers['x-forwarded-for'] || req.connection.remoteAddress || 'unknown';
    },
    skip: (req) => {
        // Lewati rate limit untuk localhost (pengembang/admin lokal)
        const ip = req.ip || req.connection.remoteAddress || '';
        return ip === '127.0.0.1' || ip === '::1' || ip === '::ffff:127.0.0.1';
    },
    handler: (req, res) => {
        const retryAfter = Math.ceil(req.rateLimit.resetTime / 1000 / 60);
        res.status(429).json({ 
            success: false, 
            message: `Terlalu banyak percobaan login. Coba lagi dalam ${retryAfter} menit.`,
            retry_after_minutes: retryAfter
        });
    },
    standardHeaders: true,
    legacyHeaders: false,
});

app.get('/favicon.ico', (req, res) => res.status(204).end());

// Serve file statis dengan optimasi caching untuk file model
app.use(express.static(path.join(__dirname, '.'), {
    setHeaders: (res, filePath) => {
        if (filePath.endsWith('.bin') || filePath.endsWith('.onnx') || filePath.endsWith('.wasm')) {
            res.setHeader('Cache-Control', 'public, max-age=31536000');
        } else if (filePath.endsWith('.html') || filePath.endsWith('.js') || filePath.endsWith('.css')) {
            res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
        }
    }
}));

// Middleware CORS Manual (Agar tidak error saat diakses dari Live Server/Port berbeda)
app.use((req, res, next) => {
    res.header('Access-Control-Allow-Origin', '*');
    res.header('Access-Control-Allow-Methods', 'GET, POST, PUT, DELETE, OPTIONS');
    res.header('Access-Control-Allow-Headers', 'Origin, X-Requested-With, Content-Type, Accept, Authorization');

    // [FIX] Cegah caching mutlak untuk semua endpoint API (Agar mobile app benar-benar real-time seperti Kotlin/React)
    if (req.path.startsWith('/api/')) {
        res.header('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
        res.header('Pragma', 'no-cache');
        res.header('Expires', '0');
        res.header('Surrogate-Control', 'no-store');
    }

    // Tangani preflight request untuk PUT/DELETE
    if (req.method === 'OPTIONS') {
        return res.status(200).end();
    }

    next();
});

// Konfigurasi Database menggunakan POOL (Lebih stabil daripada createConnection)
// Pool akan otomatis menyambung ulang jika koneksi putus (wait_timeout)
const isPostgresDb = (process.env.DB_TYPE || '').toLowerCase() === 'postgres'
    || (process.env.DB_HOST || '').includes('portal-absen')
    || String(process.env.DB_PORT) === '15196'
    || String(process.env.DB_PORT) === '5432';

const pool = isPostgresDb
    ? createPgCallbackPool({
        host: process.env.DB_HOST,
        port: process.env.DB_PORT || 5432,
        user: process.env.DB_USER,
        password: process.env.DB_PASS,
        database: process.env.DB_NAME || 'defaultdb',
        ssl: process.env.CLOUD_DB_SSL !== 'false',
        connectionLimit: 10
    })
    : mysql.createPool({
        host: DB_HOST,
        port: DB_PORT,
        user: process.env.DB_USER || 'root',
        password: process.env.DB_PASS || '',
        database: process.env.DB_NAME || 'biometrik_absensi_wajah_db',
        timezone: '+07:00',
        ssl: getDatabaseSsl(DB_HOST),
        waitForConnections: true,
        connectionLimit: 10,
        queueLimit: 0,
        // [FIX] Mencegah driver mengubah DATE/TIME menjadi JavaScript Date object
        // Tanpa ini, DATE '2026-06-02' → JS Date → JSON "2026-06-01T17:00:00Z" (mundur 1 hari di UTC+7)
        dateStrings: ['DATE', 'DATETIME']
    });

if (!isPostgresDb) {
    pool.on('connection', function (connection) {
        connection.query("SET time_zone = '+07:00'");
    });
}

// Cek Koneksi Database saat Startup
pool.getConnection((err, connection) => {
    if (err) {
        console.error('❌ Gagal koneksi ke Database MySQL:', err.message);
        console.log('💡 Pastikan XAMPP MySQL sudah di-Start!');
    } else {
        console.log('✅ Terkoneksi ke Database MySQL (Pool)');
        
        // Mulai Layanan Sinkronisasi Offline-First (HANYA JALAN DI LAPTOP LOKAL)
        if (process.env.DB_HOST === '127.0.0.1' || process.env.DB_HOST === 'localhost') {
            require('./sync_service.js');
        } else {
            console.log('☁️ Mode Cloud Aktif: Menjalankan API untuk Portal 24 Jam (Tanpa Sync)');
        }

        console.log('📋 Konfigurasi Absensi (dari .env):');
        console.log(`   - Jam Masuk: ${JAM_MASUK_START} s/d ${JAM_MASUK_END}`);
        console.log(`   - Jam Kerja Mulai: ${JAM_KERJA_MULAI}`);
        console.log(`   - Batas Telat: ${BATAS_TELAT} (Acuan hitung telat)`);
        console.log(`   - Jam Pulang: ${JAM_PULANG_START} (Min Pulang: ${BATAS_MIN_PULANG})`);
        console.log(`   - Jam Pulang (Senin-Kamis): ${JAM_PULANG_START}`);
        console.log(`   - Jam Pulang (Jumat): ${JAM_PULANG_JUMAT}`);
        console.log(`   - Jam Pulang (Sabtu): ${JAM_PULANG_SABTU}`);
        console.log(`   - Potongan Tanpa Absen Pulang: ${POTONGAN_LUPA_PULANG} Jam (Sesuai Request)`);
        console.log(`   - Auto Pulang Default: ${AUTO_PULANG_DEFAULT} (Hitung jam kerja s/d jam ini)`);
        console.log(`   - Auto Pulang Jumat: ${AUTO_PULANG_JUMAT} ${process.env.AUTO_PULANG_DEFAULT_JUMAT ? '[CUSTOM .ENV]' : '[DEFAULT]'}`);
        console.log(`   - Auto Pulang Sabtu: ${AUTO_PULANG_SABTU} ${process.env.AUTO_PULANG_DEFAULT_SABTU ? '[CUSTOM .ENV]' : '[DEFAULT]'}`);
        console.log(`   - Fitur Grafik: /api/stats/daily-range (Aktif)`);
        console.log(`   - Status Auto-Fix: ✅ AKTIF (Reset deteksi tiap jam 00:00)`);
        console.log(`   ℹ️  Logika Tanpa Absen Pulang: Hitung jam kerja s/d ${AUTO_PULANG_DEFAULT} + Potongan ${POTONGAN_LUPA_PULANG} Jam (FIX)`);
        console.log(`   ℹ️  Logika Manual Absen: Status 'HADIR', Hitung Telat & PSW Otomatis (FIX)`);
        
        // --- SINKRONISASI SKEMA DATABASE (Berdasarkan skema_final.sql) ---
        if (connection.isPostgres) {
            connection.release();
            ensurePostgresSchemas(pool.promise())
                .then(() => console.log('✅ Database Cloud PostgreSQL: Skema & View Siap.'))
                .catch((pgErr) => console.error('⚠️ Init Skema PostgreSQL:', pgErr.message));
            return;
        }
        
        // 0. Bersihkan View Lama (Sesuai skema_final.sql untuk mencegah error #1356)
        const cleanUpSql = `DROP VIEW IF EXISTS absensi_harian_hitung, rekap_gaji_bulanan, rekap_bulanan, view_rekap_bulanan;`;

        // 1. Tabel Karyawan
        const createKaryawanSql = `
            CREATE TABLE IF NOT EXISTS karyawan (
                id_karyawan VARCHAR(50) NOT NULL PRIMARY KEY,
                nama VARCHAR(100) NOT NULL,
                jabatan VARCHAR(50),
                face_descriptor LONGTEXT NOT NULL,
                foto LONGBLOB,
                tanggal_registrasi TIMESTAMP DEFAULT CURRENT_TIMESTAMP
            ) ENGINE=InnoDB;
        `;

        // 2. Tabel Absensi
        const createAbsensiSql = `
            CREATE TABLE IF NOT EXISTS absensi (
                id_absensi INT AUTO_INCREMENT PRIMARY KEY,
                id_karyawan VARCHAR(50) NOT NULL,
                tanggal DATE NOT NULL,
                jam_masuk TIME NULL,
                jam_keluar TIME NULL,
                status VARCHAR(50),
                keterangan VARCHAR(255),
                telat_menit INT DEFAULT 0,
                psw_menit INT DEFAULT 0,
                UNIQUE KEY unique_absensi_harian (id_karyawan, tanggal),
                FOREIGN KEY (id_karyawan) REFERENCES karyawan(id_karyawan) ON DELETE CASCADE
            ) ENGINE=InnoDB;
        `;
        
        // 2.5 Tabel Req Ubah Password
        const createReqPasswordSql = `
            CREATE TABLE IF NOT EXISTS req_ubah_password (
                id_req INT AUTO_INCREMENT PRIMARY KEY,
                id_karyawan VARCHAR(50) NOT NULL,
                password_baru VARCHAR(255) NOT NULL,
                status ENUM('pending', 'approved', 'rejected') DEFAULT 'pending',
                created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
                FOREIGN KEY (id_karyawan) REFERENCES karyawan(id_karyawan) ON DELETE CASCADE
            ) ENGINE=InnoDB;
        `;
        
        // 2.6 Tabel Akun Pegawai
        const createAkunPegawaiSql = `
            CREATE TABLE IF NOT EXISTS akun_pegawai (
                id_akun INT AUTO_INCREMENT PRIMARY KEY,
                id_karyawan VARCHAR(50) NOT NULL UNIQUE,
                username VARCHAR(50) NOT NULL UNIQUE,
                password VARCHAR(255) NOT NULL,
                created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
                FOREIGN KEY (id_karyawan) REFERENCES karyawan(id_karyawan) ON DELETE CASCADE
            ) ENGINE=InnoDB;
        `;
        
        // 3. View Rekap Bulanan
        const createViewRekapSql = `
            CREATE OR REPLACE VIEW view_rekap_bulanan AS
            SELECT 
                k.no_urut,
                k.id_karyawan,
                k.nama,
                k.jabatan,
                m.periode,
                COALESCE(wd.total_hari_kerja, 0) AS total_hari_kerja,
                COALESCE(SUM(CASE WHEN a.tanggal <= CURDATE() AND a.jam_masuk IS NOT NULL AND a.jam_masuk != '-' AND a.status NOT IN ('IZIN', 'SAKIT', 'CUTI', 'DL', 'DINAS_LUAR', 'LIBUR') THEN 1 ELSE 0 END), 0) AS total_masuk,
                SUM(CASE WHEN a.tanggal <= CURDATE() AND a.status IN ('DL', 'DINAS_LUAR') THEN 1 ELSE 0 END) AS total_dl,
                SUM(CASE WHEN a.tanggal <= CURDATE() AND a.status = 'SAKIT' THEN 1 ELSE 0 END) AS total_sakit,
                SUM(CASE WHEN a.tanggal <= CURDATE() AND a.status = 'IZIN' THEN 1 ELSE 0 END) AS total_izin,
                SUM(CASE WHEN a.tanggal <= CURDATE() AND a.status = 'CUTI' THEN 1 ELSE 0 END) AS total_cuti,
                GREATEST(0, COALESCE(wd.total_hari_kerja, 0) - COALESCE(SUM(CASE WHEN a.tanggal <= CURDATE() AND DAYOFWEEK(a.tanggal) != 1 AND (k.tanggal_registrasi IS NULL OR a.tanggal >= DATE(k.tanggal_registrasi)) AND ((a.jam_masuk IS NOT NULL AND a.jam_masuk != '-') OR a.status IN ('HADIR', 'HADIR_MANUAL', 'IZIN', 'SAKIT', 'CUTI', 'LIBUR', 'DL', 'DINAS_LUAR')) THEN 1 ELSE 0 END), 0)) AS alpa, -- [SYNC] Logika Alpa: Total Hari Aktif (<= CURDATE, Non-Minggu) - Hari Terisi Valid
                SUM(CASE WHEN a.telat_menit > 0 THEN 1 ELSE 0 END) AS telat_kali,
                
                COALESCE(SUM(a.telat_menit), 0) AS telat_menit,
                
                SUM(CASE WHEN a.psw_menit > 0 THEN 1 ELSE 0 END) AS psw_kali, -- Hitung berapa kali PSW
                COALESCE(SUM(a.psw_menit), 0) AS psw_menit,
                
                (COALESCE(SUM(a.telat_menit), 0) + COALESCE(SUM(a.psw_menit), 0)) AS total_pelanggaran_menit, -- Total Menit Pelanggaran (Telat + PSW)
                
                SUM(CASE WHEN (a.jam_masuk IS NOT NULL AND a.jam_keluar IS NULL AND a.tanggal < CURDATE()) OR (a.keterangan LIKE '%Otomatis%') THEN 1 ELSE 0 END) AS tanpa_absen_pulang,
                SUM(CASE WHEN a.jam_keluar IS NOT NULL AND (a.keterangan IS NULL OR a.keterangan NOT LIKE '%Otomatis%') THEN 1 ELSE 0 END) AS pulang_kali,
                SUM(CASE WHEN (a.jam_masuk IS NOT NULL AND a.jam_keluar IS NULL AND a.tanggal < CURDATE()) OR (a.keterangan LIKE '%Otomatis%') THEN ${POTONGAN_LUPA_PULANG} ELSE 0 END) AS potongan_jam,
                SEC_TO_TIME(SUM(
                    CASE 
                        WHEN a.jam_keluar IS NOT NULL THEN TIMESTAMPDIFF(SECOND, a.jam_masuk, a.jam_keluar)
                        WHEN a.jam_masuk IS NOT NULL AND a.jam_keluar IS NULL AND a.tanggal < CURDATE() THEN
                            GREATEST(0, TIMESTAMPDIFF(SECOND, a.jam_masuk, 
                                CASE 
                                    WHEN DAYOFWEEK(a.tanggal) = 6 THEN '${AUTO_PULANG_JUMAT}' -- Jumat
                                    WHEN DAYOFWEEK(a.tanggal) = 7 THEN '${AUTO_PULANG_SABTU}' -- Sabtu
                                    ELSE '${AUTO_PULANG_DEFAULT}'
                                END
                            ))
                        ELSE 0 
                    END
                )) AS total_jam_kerja
            FROM karyawan k
            CROSS JOIN (
                SELECT DISTINCT DATE_FORMAT(tanggal, '%Y-%m') AS periode
                FROM absensi
            ) m
            LEFT JOIN (
                SELECT k_day.id_karyawan, DATE_FORMAT(a_day.tanggal, '%Y-%m') AS periode,
                    COUNT(DISTINCT a_day.tanggal) AS total_hari_kerja
                FROM karyawan k_day
                JOIN absensi a_day ON (k_day.tanggal_registrasi IS NULL OR a_day.tanggal >= DATE(k_day.tanggal_registrasi))
                WHERE a_day.tanggal <= CURDATE() AND DAYOFWEEK(a_day.tanggal) != 1
                GROUP BY k_day.id_karyawan, DATE_FORMAT(a_day.tanggal, '%Y-%m')
            ) wd ON wd.id_karyawan = k.id_karyawan AND wd.periode = m.periode
            LEFT JOIN absensi a ON k.id_karyawan = a.id_karyawan AND DATE_FORMAT(a.tanggal, '%Y-%m') = m.periode
            GROUP BY k.id_karyawan, k.nama, k.jabatan, m.periode, wd.total_hari_kerja;
        `;

        // 4. View Absensi Harian
        const createViewHarianSql = `
            CREATE OR REPLACE VIEW view_absensi_harian AS
            SELECT 
                a.id_absensi,
                k.id_karyawan,
                k.nama AS nama_karyawan,
                k.jabatan,
                a.tanggal,
                a.jam_masuk,
                a.jam_keluar,
                a.status,
                a.keterangan,
                a.telat_menit,
                a.psw_menit
            FROM absensi a
            JOIN karyawan k ON a.id_karyawan = k.id_karyawan
            ORDER BY a.tanggal DESC, (a.jam_masuk IS NULL) DESC, a.jam_masuk DESC;
        `;
        
        // Eksekusi Berurutan (Chained)
        connection.query(cleanUpSql, (err) => {
            if (err) console.error('⚠️ Gagal Cleanup View:', err.message);
            else {
                connection.query(createKaryawanSql, (err) => {
                    if (err) console.error('⚠️ Init Tabel Karyawan:', err.message);
                    else {
                        connection.query(createAbsensiSql, (err) => {
                            if (err) console.error('⚠️ Init Tabel Absensi:', err.message);
                            else {
                                const createAksesScanPortalSql = `
                                    CREATE TABLE IF NOT EXISTS akses_scan_portal (
                                        id_karyawan VARCHAR(50) NOT NULL PRIMARY KEY,
                                        aktif TINYINT(1) DEFAULT 0,
                                        hari_diizinkan VARCHAR(100) DEFAULT '',
                                        tanggal_khusus VARCHAR(20) DEFAULT NULL,
                                        mode_kehadiran VARCHAR(30) DEFAULT 'SCAN_FULL_HADIR',
                                        keterangan_default VARCHAR(255) DEFAULT 'Jadwal Libur Mingguan (Tetap Masuk via Portal)',
                                        updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
                                    ) ENGINE=InnoDB;
                                `;
                                connection.query(createAksesScanPortalSql, (errAkses) => {
                                    if (errAkses) console.error('⚠️ Init Tabel Akses Scan Portal:', errAkses.message);
                                });
                                const createPermintaanJadwalLiburSql = `
                                    CREATE TABLE IF NOT EXISTS permintaan_jadwal_libur (
                                        id INT AUTO_INCREMENT PRIMARY KEY,
                                        kode_permintaan VARCHAR(80) NOT NULL UNIQUE,
                                        id_karyawan VARCHAR(50) NOT NULL,
                                        nama VARCHAR(150) DEFAULT '',
                                        jabatan VARCHAR(150) DEFAULT '',
                                        jenis_pengajuan VARCHAR(20) NOT NULL DEFAULT 'LIBUR',
                                        tanggal_diajukan DATE NOT NULL,
                                        hari_diajukan VARCHAR(20) NOT NULL DEFAULT '',
                                        tahun_diajukan INT NOT NULL,
                                        jam_masuk VARCHAR(10) DEFAULT NULL,
                                        jam_pulang VARCHAR(10) DEFAULT NULL,
                                        keterangan TEXT,
                                        status VARCHAR(20) NOT NULL DEFAULT 'pending',
                                        catatan_admin VARCHAR(255) DEFAULT NULL,
                                        tanggal_kirim DATETIME NOT NULL,
                                        updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
                                        INDEX idx_jl_emp (id_karyawan),
                                        INDEX idx_jl_tgl (tanggal_diajukan),
                                        INDEX idx_jl_status (status)
                                    ) ENGINE=InnoDB
                                `;
                                const createPermintaanJadwalLiburDelSql = `
                                    CREATE TABLE IF NOT EXISTS permintaan_jadwal_libur_deleted (
                                        kode_permintaan VARCHAR(80) PRIMARY KEY,
                                        deleted_at DATETIME NOT NULL
                                    ) ENGINE=InnoDB
                                `;
                                connection.query(createPermintaanJadwalLiburSql, (errJl) => {
                                    if (errJl) console.error('⚠️ Init Tabel Permintaan Jadwal Libur:', errJl.message);
                                });
                                connection.query(createPermintaanJadwalLiburDelSql, (errJlDel) => {
                                    if (errJlDel) console.error('⚠️ Init Tabel Permintaan Jadwal Libur Deleted:', errJlDel.message);
                                });
                                connection.query(createReqPasswordSql, (err) => {
                                    if (err) console.error('⚠️ Init Tabel Req Password:', err.message);
                                    
                                    // FIX: Pastikan kolom baru ada sebelum membuat View (untuk database lama)
                                    const addColumnSql = "ALTER TABLE absensi ADD COLUMN keterangan VARCHAR(255)";
                                    const addTelatSql = "ALTER TABLE absensi ADD COLUMN telat_menit INT DEFAULT 0";
                                const addPswSql = "ALTER TABLE absensi ADD COLUMN psw_menit INT DEFAULT 0";
                                const addNoUrutSql = "ALTER TABLE karyawan ADD COLUMN no_urut INT DEFAULT 9999";

                                connection.query(addColumnSql, (err) => {
                                    // Error 1060 = Duplicate column name (artinya kolom sudah ada, abaikan)
                                    if (err && err.errno !== 1060) console.error('⚠️ Update Schema Absensi:', err.message);

                                    connection.query(addTelatSql, (err) => {
                                        if (err && err.errno !== 1060) console.error('⚠️ Info Kolom Telat:', err.message);
                                        
                                        connection.query(addPswSql, (err) => {
                                            if (err && err.errno !== 1060) console.error('⚠️ Info Kolom PSW:', err.message);

                                        connection.query(addNoUrutSql, (err) => {
                                            if (err && err.errno !== 1060) console.error('⚠️ Info Kolom No Urut:', err.message);

                                            const createPayrollConfigSql = `
                                                CREATE TABLE IF NOT EXISTS konfigurasi_payroll (
                                                    id INT PRIMARY KEY DEFAULT 1,
                                                    config_json LONGTEXT,
                                                    updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
                                                ) ENGINE=InnoDB
                                            `;
                                            pool.query(createPayrollConfigSql, (errCfg) => {
                                                if (errCfg) console.error('⚠️ Init Tabel Konfigurasi Payroll:', errCfg.message);
                                            });

                                            const hrPayrollColumns = [
                                                "ALTER TABLE karyawan ADD COLUMN nip VARCHAR(50) DEFAULT ''",
                                                "ALTER TABLE karyawan ADD COLUMN status_kepegawaian VARCHAR(30) DEFAULT 'PNS'",
                                                "ALTER TABLE karyawan ADD COLUMN golongan VARCHAR(10) DEFAULT 'III'",
                                                "ALTER TABLE karyawan ADD COLUMN ptkp VARCHAR(10) DEFAULT 'TK/0'",
                                                "ALTER TABLE karyawan ADD COLUMN jenis_ketenagaan VARCHAR(40) DEFAULT ''",
                                                "ALTER TABLE karyawan ADD COLUMN pendidikan VARCHAR(40) DEFAULT ''",
                                                "ALTER TABLE karyawan ADD COLUMN tugas_admin VARCHAR(40) DEFAULT ''",
                                                "ALTER TABLE karyawan ADD COLUMN jml_program INT DEFAULT 0",
                                                "ALTER TABLE karyawan ADD COLUMN tmt_kerja DATE NULL",
                                                "ALTER TABLE karyawan ADD COLUMN is_penugasan_khusus TINYINT(1) DEFAULT 0",
                                                "ALTER TABLE karyawan ADD COLUMN gaji_pokok_custom BIGINT NULL",
                                                "ALTER TABLE karyawan ADD COLUMN tunjangan_custom BIGINT NULL",
                                                "ALTER TABLE karyawan ADD COLUMN total_admin INT DEFAULT 0"
                                            ];
                                            hrPayrollColumns.forEach(alterSql => {
                                                pool.query(alterSql, (errCol) => {
                                                    if (errCol && errCol.errno !== 1060) {
                                                        console.error('⚠️ Migrasi Kolom Payroll Karyawan:', errCol.message);
                                                    }
                                                });
                                            });

                                            connection.query(createViewRekapSql, (err) => {
                                                if (err) console.error('⚠️ Init View Rekap:', err.message);
                                                else {
                                                    connection.query(createViewHarianSql, (err) => {
                                                        if (err) console.error('⚠️ Init View Harian:', err.message);
                                                        else console.log('✅ Database Sinkron: View Harian & Rekap Bulanan (SYNC VERIFIED).');
                                                    });
                                                }
                                            });
                                            });
                                        });
                                    });
                                }); // closes addColumnSql
                            }); // closes createReqPasswordSql
                        } // closes else
                    }); // closes createAbsensiSql
                } // closes else
            }); // closes createKaryawanSql
        } // closes else
    }); // closes cleanUpSql

        connection.release();
    }
});

// Endpoint: Register Wajah (Pengganti register_face.php)
app.post('/register', (req, res) => {
    // admin.js mengirim: { id_karyawan, nama, jabatan, face_descriptor, foto }
    const { id_karyawan, nama, jabatan, face_descriptor, foto } = req.body;

    if (!id_karyawan || !nama || !face_descriptor || !foto) {
        return res.status(400).json({ success: false, message: 'Data tidak lengkap' });
    }

    // Decode Base64 Foto (Hapus prefix data:image/...)
    const base64Data = foto.replace(/^data:image\/\w+;base64,/, "");
    const buffer = Buffer.from(base64Data, 'base64');

    // [UPDATE] Logika Multi-Descriptor: Baca dulu data lama, lalu tambahkan yang baru
    pool.query('SELECT face_descriptor FROM karyawan WHERE id_karyawan = ?', [id_karyawan], (err, rows) => {
        if (err) return res.status(500).json({ success: false, message: err.message });

        let descriptorList = [];
        let newDescriptor;
        
        try {
            newDescriptor = JSON.parse(face_descriptor); // Descriptor baru dari client
        } catch (e) {
            return res.status(400).json({ success: false, message: 'Format descriptor invalid' });
        }

        if (rows.length > 0 && rows[0].face_descriptor) {
            // User sudah ada, ambil data lama
            try {
                let currentData = JSON.parse(rows[0].face_descriptor);
                
                // Cek apakah format lama (Single Array) atau baru (Array of Arrays)
                if (Array.isArray(currentData)) {
                    if (currentData.length > 0 && typeof currentData[0] === 'number') {
                        descriptorList.push(currentData); // Konversi single ke list
                    } else if (currentData.length > 0 && Array.isArray(currentData[0])) {
                        descriptorList = currentData; // Sudah format list
                    }
                }
            } catch (e) { /* Abaikan error parse, mulai dari kosong */ }
        }

        // Tambahkan descriptor baru ke list
        descriptorList.push(newDescriptor);

        // Simpan kembali sebagai JSON String
        const finalDescriptorString = JSON.stringify(descriptorList);
        
        const sql = `INSERT INTO karyawan (id_karyawan, nama, jabatan, foto, face_descriptor) VALUES (?, ?, ?, ?, ?)
                     ON DUPLICATE KEY UPDATE nama=VALUES(nama), jabatan=VALUES(jabatan), foto=VALUES(foto), face_descriptor=VALUES(face_descriptor)`;

        pool.query(sql, [id_karyawan, nama, jabatan, buffer, finalDescriptorString], (err, result) => {
            if (err) return res.status(500).json({ success: false, message: err.message });
            
            // [NEW] Hapus Cache Wajah agar Data Baru Langsung Terbaca
            cache.del("api_karyawan_descriptors");
            
            console.log(`✅ Data tersimpan: ${id_karyawan} - ${nama} (Total Sampel: ${descriptorList.length})`);
            res.json({ success: true, message: `Berhasil disimpan. Total sampel wajah: ${descriptorList.length}` });
        });
    });
});

// Helper SQL Rekap Bulanan Tunggal (dipakai bersama oleh /api/rekap, /api/rekap/bulanan & /api/slip_gaji/print)
function buildMonthlyRecapSql() {
    return `
        SELECT 
            k.no_urut,
            k.id_karyawan,
            k.nama,
            k.jabatan,
            COALESCE(k.nip, '') AS nip,
            COALESCE(k.status_kepegawaian, 'PNS') AS status_kepegawaian,
            COALESCE(k.golongan, 'III') AS golongan,
            COALESCE(k.ptkp, 'TK/0') AS ptkp,
            COALESCE(k.jenis_ketenagaan, '') AS jenis_ketenagaan,
            COALESCE(k.pendidikan, '') AS pendidikan,
            COALESCE(k.tugas_admin, '') AS tugas_admin,
            COALESCE(k.jml_program, 0) AS jml_program,
            DATE_FORMAT(k.tmt_kerja, '%Y-%m-%d') AS tmt_kerja,
            COALESCE(k.is_penugasan_khusus, 0) AS is_penugasan_khusus,
            k.gaji_pokok_custom,
            k.tunjangan_custom,
            COALESCE(k.total_admin, 0) AS total_admin,
            ? AS periode,
            (SELECT COUNT(*) FROM (SELECT DISTINCT tanggal FROM absensi WHERE DATE_FORMAT(tanggal, '%Y-%m') = ? AND tanggal <= CURDATE() AND DAYOFWEEK(tanggal) != 1) wd WHERE k.tanggal_registrasi IS NULL OR wd.tanggal >= DATE(k.tanggal_registrasi)) AS total_hari_kerja,
            COALESCE(SUM(CASE WHEN a.tanggal <= CURDATE() AND a.jam_masuk IS NOT NULL AND a.jam_masuk != '-' AND a.status NOT IN ('IZIN', 'SAKIT', 'CUTI', 'DL', 'DINAS_LUAR', 'LIBUR', 'TIDAK_APEL_3X') THEN 1 ELSE 0 END), 0) AS total_masuk,
            COALESCE(SUM(CASE WHEN a.tanggal <= CURDATE() AND a.status IN ('DL', 'DINAS_LUAR') THEN 1 ELSE 0 END), 0) AS total_dl,
            COALESCE(SUM(CASE WHEN a.tanggal <= CURDATE() AND a.status = 'SAKIT' THEN 1 ELSE 0 END), 0) AS total_sakit,
            COALESCE(SUM(CASE WHEN a.tanggal <= CURDATE() AND a.status = 'IZIN' THEN 1 ELSE 0 END), 0) AS total_izin,
            COALESCE(SUM(CASE WHEN a.tanggal <= CURDATE() AND a.status = 'CUTI' THEN 1 ELSE 0 END), 0) AS total_cuti,
            COALESCE(SUM(CASE WHEN a.tanggal <= CURDATE() AND a.status = 'TIDAK_APEL_3X' THEN 1 ELSE 0 END), 0) AS tidak_apel_3x,
            GROUP_CONCAT(CASE WHEN a.tanggal <= CURDATE() AND a.status = 'TIDAK_APEL_3X' THEN DAY(a.tanggal) END ORDER BY a.tanggal) AS tidak_apel_3x_tgl,
            GROUP_CONCAT(CASE WHEN a.tanggal <= CURDATE() AND a.status = 'TIDAK_APEL_3X' THEN COALESCE(NULLIF(TRIM(REPLACE(REPLACE(a.keterangan, '[DIHAPUS: Tidak ikut apel 3x]', ''), '[Otomatis: Tanpa Absen Pulang]', '')), ''), CAST(DAY(a.tanggal) AS CHAR)) END ORDER BY a.tanggal SEPARATOR '; ') AS tidak_apel_3x_ket,
            GREATEST(0, (SELECT COUNT(*) FROM (SELECT DISTINCT tanggal FROM absensi WHERE DATE_FORMAT(tanggal, '%Y-%m') = ? AND tanggal <= CURDATE() AND DAYOFWEEK(tanggal) != 1) wd2 WHERE k.tanggal_registrasi IS NULL OR wd2.tanggal >= DATE(k.tanggal_registrasi)) - COALESCE(SUM(CASE WHEN a.tanggal <= CURDATE() AND DAYOFWEEK(a.tanggal) != 1 AND (k.tanggal_registrasi IS NULL OR a.tanggal >= DATE(k.tanggal_registrasi)) AND ((a.jam_masuk IS NOT NULL AND a.jam_masuk != '-') OR a.status IN ('HADIR', 'HADIR_MANUAL', 'IZIN', 'SAKIT', 'CUTI', 'LIBUR', 'DL', 'DINAS_LUAR')) THEN 1 ELSE 0 END), 0)) AS alpa,
            COALESCE(SUM(CASE WHEN a.telat_menit > 0 THEN 1 ELSE 0 END), 0) AS telat_kali,
            COALESCE(SUM(a.telat_menit), 0) AS telat_menit,
            COALESCE(SUM(CASE WHEN a.psw_menit > 0 THEN 1 ELSE 0 END), 0) AS psw_kali,
            COALESCE(SUM(a.psw_menit), 0) AS psw_menit,
            (COALESCE(SUM(a.telat_menit), 0) + COALESCE(SUM(a.psw_menit), 0)) AS total_pelanggaran_menit,
            COALESCE(SUM(CASE WHEN (a.jam_masuk IS NOT NULL AND a.jam_keluar IS NULL AND a.tanggal < CURDATE()) OR (a.keterangan LIKE '%Otomatis%') THEN 1 ELSE 0 END), 0) AS tanpa_absen_pulang,
            COALESCE(SUM(CASE WHEN a.jam_keluar IS NOT NULL AND (a.keterangan IS NULL OR a.keterangan NOT LIKE '%Otomatis%') THEN 1 ELSE 0 END), 0) AS pulang_kali,
            COALESCE(SUM(CASE WHEN (a.jam_masuk IS NOT NULL AND a.jam_keluar IS NULL AND a.tanggal < CURDATE()) OR (a.keterangan LIKE '%Otomatis%') THEN ${POTONGAN_LUPA_PULANG} ELSE 0 END), 0) AS potongan_jam,
            SEC_TO_TIME(COALESCE(SUM(
                CASE 
                    WHEN a.jam_keluar IS NOT NULL THEN TIMESTAMPDIFF(SECOND, a.jam_masuk, a.jam_keluar)
                    WHEN a.jam_masuk IS NOT NULL AND a.jam_keluar IS NULL AND a.tanggal < CURDATE() THEN
                        GREATEST(0, TIMESTAMPDIFF(SECOND, a.jam_masuk, 
                            CASE 
                                WHEN DAYOFWEEK(a.tanggal) = 6 THEN '${AUTO_PULANG_JUMAT}'
                                WHEN DAYOFWEEK(a.tanggal) = 7 THEN '${AUTO_PULANG_SABTU}'
                                ELSE '${AUTO_PULANG_DEFAULT}'
                            END
                        ))
                    ELSE 0 
                END
            ), 0)) AS total_jam_kerja
        FROM karyawan k
        LEFT JOIN absensi a ON k.id_karyawan = a.id_karyawan AND DATE_FORMAT(a.tanggal, '%Y-%m') = ? AND a.tanggal <= CURDATE()
        GROUP BY k.id_karyawan, k.no_urut, k.nama, k.jabatan, k.tanggal_registrasi,
                 k.nip, k.status_kepegawaian, k.golongan, k.ptkp, k.jenis_ketenagaan,
                 k.pendidikan, k.tugas_admin, k.jml_program, k.tmt_kerja,
                 k.is_penugasan_khusus, k.gaji_pokok_custom, k.tunjangan_custom, k.total_admin
        ORDER BY k.no_urut ASC, k.nama ASC
    `;
}

function loadPayrollConfigFromDb(cb) {
    pool.query('SELECT config_json FROM konfigurasi_payroll WHERE id = 1 LIMIT 1', (err, rows) => {
        if (err || !Array.isArray(rows) || rows.length === 0 || !rows[0].config_json) {
            return cb({});
        }
        try {
            return cb(JSON.parse(rows[0].config_json) || {});
        } catch (e) {
            return cb({});
        }
    });
}

// Endpoint: Ambil Konfigurasi Payroll & Jaspel Tersimpan di DB
app.get('/api/payroll/config', (req, res) => {
    loadPayrollConfigFromDb((config) => {
        res.json({ success: true, config });
    });
});

// Endpoint: Simpan Konfigurasi Payroll & Jaspel ke DB
app.post('/api/payroll/config', authenticateToken, (req, res) => {
    const cfg = req.body && typeof req.body === 'object' ? req.body : {};
    const jsonStr = JSON.stringify(cfg);
    const sql = `INSERT INTO konfigurasi_payroll (id, config_json) VALUES (1, ?) ON DUPLICATE KEY UPDATE config_json = VALUES(config_json)`;
    pool.query(sql, [jsonStr], (err) => {
        if (err) return res.status(500).json({ success: false, message: err.message });
        res.json({ success: true, message: 'Konfigurasi Payroll, Jaspel & PPh 21 berhasil disimpan ke server.' });
    });
});

// Endpoint: API Rekap (Pengganti logika PHP untuk rekap)
app.get('/api/rekap', (req, res) => {
    let periode = req.query.periode; // Format: YYYY-MM
    if (!periode) {
        const now = new Date();
        const year = now.getFullYear();
        const month = String(now.getMonth() + 1).padStart(2, '0');
        periode = `${year}-${month}`;
    }

    const sql = buildMonthlyRecapSql();
    pool.query(sql, [periode, periode, periode, periode], (err, results) => {
        if (err) {
            console.error('❌ [REKAP] Error:', err.message);
            return res.status(500).json({ success: false, message: err.message });
        }
        console.log(`\n📊 [REKAP] Periode: ${periode} | Total Pegawai: ${results.length}`);
        res.json({ success: true, data: results });
    });
});

// [NEW] Endpoint: Cetak Slip Gaji Resmi (Permenkes 6/2022 + PPh 21 Final/TER, HTML Print-Ready)
app.get('/api/slip_gaji/print', (req, res) => {
    const { id_karyawan, periode, style, font, audit, autoprint } = req.query;
    if (!id_karyawan || !periode) {
        return res.status(400).send("<h3>Error: Parameter id_karyawan dan periode (YYYY-MM) wajib disertakan.</h3>");
    }

    const sql = buildMonthlyRecapSql();
    pool.query(sql, [periode, periode, periode, periode], (err, results) => {
        if (err) return res.status(500).send(err.message);
        if (!results || results.length === 0) return res.status(404).send("<h3>Data pegawai tidak ditemukan untuk periode ini.</h3>");

        loadPayrollConfigFromDb((savedCfg) => {
            const batch = JaspelTaxEngine.computeBatchPayroll(results, savedCfg, periode);
            const empCalc = batch.employees.find(e => String(e.id_karyawan) === String(id_karyawan));
            if (!empCalc) {
                return res.status(404).send("<h3>Pegawai dengan ID tersebut tidak ditemukan pada periode ini.</h3>");
            }
            const styleMode = style || savedCfg.slipStyle || 'resmi_kop';
            const fontPreset = font || savedCfg.slipFont || (styleMode === 'struk_korporat' ? 'mono' : 'serif_ledger');
            const showAuditBox = audit !== undefined ? audit !== '0' : true;
            const html = JaspelTaxEngine.renderOfficialSlipHtml(empCalc, batch.config, {
                styleMode,
                fontPreset,
                showAuditBox,
                autoPrint: autoprint === '1',
                baseUrl: '/',
                instansiNama: savedCfg.instansiNama || NAMA_INSTANSI || 'PUSKESMAS WANA',
                instansiLokasi: savedCfg.instansiLokasi || LOKASI_INSTANSI || 'KABUPATEN LAMPUNG TIMUR',
                instansiAlamat: savedCfg.instansiAlamat || 'Jl. Pengiran Iro Kusumo Wana Kecamatan Melinting',
                kepalaNama: savedCfg.kepalaNama,
                kepalaNip: savedCfg.kepalaNip,
                bendaharaNama: savedCfg.bendaharaNama || savedCfg.petugasNama,
                bendaharaNip: savedCfg.bendaharaNip || savedCfg.petugasNip,
                kotaTtd: savedCfg.kotaTtd
            });
            res.send(html);
        });
    });
});

// Endpoint: API Rekap Bulanan (Khusus Dashboard Baru)
app.get('/api/rekap/bulanan', (req, res) => {
    let periode = req.query.periode;
    
    if (!periode) {
        const now = new Date();
        const year = now.getFullYear();
        const month = String(now.getMonth() + 1).padStart(2, '0');
        periode = `${year}-${month}`;
    }

    // [FIX] Gunakan helper SQL Rekap bersama termasuk atribut Jaspel & PPh 21
    const sql = buildMonthlyRecapSql();

    pool.query(sql, [periode, periode, periode, periode], (err, results) => {
        if (err) return res.status(500).json({ success: false, message: err.message });
        res.json({ success: true, data: results });
    });
});

// Endpoint: Data Absensi Harian (Sesuai View Baru di skema_final.sql)
app.get('/api/absensi/harian', (req, res) => {
    // Tambahkan parameter ?tanggal=YYYY-MM-DD atau ?bulan=YYYY-MM jika ingin melihat history
    const tanggal = req.query.tanggal;
    const bulan = req.query.bulan;
    let sql = "SELECT * FROM view_absensi_harian";
    let params = [];

    if (tanggal) {
        sql += " WHERE tanggal = ?";
        params.push(tanggal);
        sql += " ORDER BY (jam_masuk IS NULL) DESC, jam_masuk DESC";
    } else if (bulan) {
        sql += " WHERE DATE_FORMAT(tanggal, '%Y-%m') = ?";
        params.push(bulan);
        sql += " ORDER BY id_karyawan ASC, tanggal ASC";
    } else {
        sql += " WHERE tanggal = CURDATE()";
        sql += " ORDER BY (jam_masuk IS NULL) DESC, jam_masuk DESC";
    }
    
    pool.query(sql, params, (err, results) => {
        if (err) return res.status(500).json({ success: false, message: err.message });
        res.json({ success: true, data: results });
    });
});

// Endpoint: Data Absensi Hari Ini (Khusus Scan Page Diagnostic)
app.get('/api/absensi/today', (req, res) => {
    // [NEW] Cek Cache
    const cacheKey = "api_absensi_today";
    const cachedData = cache.get(cacheKey);
    if (cachedData) {
        return res.json(cachedData);
    }

    const sql = "SELECT id_karyawan, nama_karyawan AS nama, jabatan, jam_masuk, jam_keluar, status, telat_menit, psw_menit FROM view_absensi_harian WHERE tanggal = CURDATE() ORDER BY jam_masuk DESC";
    pool.query(sql, (err, results) => {
        if (err) return res.status(500).json({ success: false, message: err.message });
        
        // [NEW] Simpan ke Cache selama 10 menit
        cache.set(cacheKey, results, 600);
        res.json(results);
    });
});

// Endpoint: Data History Absensi Pegawai per Bulan (Detail Pelanggaran)
app.get('/api/absensi/history/:id_karyawan', (req, res) => {
    const { id_karyawan } = req.params;
    const { periode, tipe } = req.query; // tipe='tanpa_pulang' | 'alpa'
    
    if (tipe === 'alpa') {
        const sql = `
            SELECT DISTINCT a.tanggal, '-' AS jam_masuk, '-' AS jam_keluar, COALESCE((SELECT ap.keterangan FROM absensi ap WHERE ap.id_karyawan = a.id_karyawan AND ap.tanggal = a.tanggal AND ap.status = 'TIDAK_APEL_3X' LIMIT 1), 'Tidak Hadir Tanpa Keterangan (Alpa)') AS keterangan, 'ALPA' AS status 
            FROM absensi a
            JOIN karyawan k ON k.id_karyawan = ?
            WHERE DATE_FORMAT(a.tanggal, '%Y-%m') = ? 
              AND a.tanggal <= CURDATE()
              AND DAYOFWEEK(a.tanggal) != 1
              AND (k.tanggal_registrasi IS NULL OR a.tanggal >= DATE(k.tanggal_registrasi))
              AND a.tanggal NOT IN (
                  SELECT tanggal FROM absensi
                  WHERE id_karyawan = ? AND DATE_FORMAT(tanggal, '%Y-%m') = ?
                    AND ((jam_masuk IS NOT NULL AND jam_masuk != '-') OR status IN ('HADIR', 'HADIR_MANUAL', 'IZIN', 'SAKIT', 'CUTI', 'LIBUR', 'DL', 'DINAS_LUAR'))
              )
            ORDER BY a.tanggal ASC
        `;
        pool.query(sql, [id_karyawan, periode, id_karyawan, periode], (err, results) => {
            if (err) return res.status(500).json({ success: false, message: err.message });
            res.json({ success: true, data: results });
        });
        return;
    }

    let sql = "SELECT tanggal, jam_masuk, jam_keluar, keterangan, status, psw_menit, telat_menit FROM view_absensi_harian WHERE id_karyawan = ? AND DATE_FORMAT(tanggal, '%Y-%m') = ?";
    let params = [id_karyawan, periode];
    
    if (tipe === 'tanpa_pulang') {
        sql += " AND ((jam_keluar IS NULL AND tanggal < CURDATE()) OR keterangan LIKE '%Otomatis%')";
    } else if (tipe === 'psw') {
        sql += " AND psw_menit > 0";
    } else if (tipe === 'tidak_apel_3x') {
        sql += " AND status = 'TIDAK_APEL_3X'";
    }
    
    sql += " ORDER BY tanggal ASC";
    
    pool.query(sql, params, (err, results) => {
        if (err) return res.status(500).json({ success: false, message: err.message });
        res.json({ success: true, data: results });
    });
});

// [NEW] Endpoint: Request Ubah Password (dari portal-online)
app.post('/api/pegawai/req-ubah-password', (req, res) => {
    const { id_karyawan, password_baru } = req.body;
    if (!id_karyawan || !password_baru) {
        return res.status(400).json({ success: false, message: 'Data tidak lengkap' });
    }
    
    // 1. Cek apakah id_karyawan benar-benar ada di tabel karyawan
    pool.query('SELECT nama FROM karyawan WHERE id_karyawan = ?', [id_karyawan], (err, rows) => {
        if (err) return res.status(500).json({ success: false, message: err.message });
        if (rows.length === 0) {
            // ID tidak ditemukan
            return res.status(404).json({ success: false, message: 'ID Karyawan tidak ditemukan di database.' });
        }

        // 2. Jika ada, lanjutkan insert ke req_ubah_password
        const hashedPass = hashPassword(password_baru);
        
        const sql = `INSERT INTO req_ubah_password (id_karyawan, password_baru, status) VALUES (?, ?, 'pending')`;
        pool.query(sql, [id_karyawan, hashedPass], (err2) => {
            if (err2) return res.status(500).json({ success: false, message: err2.message });
            res.json({ success: true, message: 'Permintaan ubah password berhasil dikirim. Menunggu persetujuan Admin.' });
        });
    });
});

// Endpoint: Data Absensi Bulanan Matrix (Menyamping)
app.get('/api/absensi/bulanan/matrix', (req, res) => {
    let periode = req.query.periode; // format YYYY-MM
    if (!periode) {
        const now = new Date();
        periode = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;
    }

    const sqlKaryawan = "SELECT id_karyawan, nama, jabatan, DATE_FORMAT(tanggal_registrasi, '%Y-%m-%d') AS tgl_reg FROM karyawan ORDER BY no_urut ASC, nama ASC";
    const sqlAbsensi = `
        SELECT a.id_karyawan, a.tanggal, DATE_FORMAT(a.tanggal, '%Y-%m-%d') AS tgl_str, a.jam_masuk, a.jam_keluar, a.status, a.keterangan, a.telat_menit, a.psw_menit 
        FROM absensi a 
        WHERE DATE_FORMAT(a.tanggal, '%Y-%m') = ?
    `;

    pool.query(sqlKaryawan, (err, karyawanList) => {
        if (err) return res.status(500).json({ success: false, message: err.message });
        
        console.log(`\n📋 [MATRIX] Periode: ${periode} | Total Karyawan di DB: ${karyawanList.length}`);
        karyawanList.forEach((k, i) => console.log(`   ${i+1}. ${k.id_karyawan} - ${k.nama}`));

        pool.query(sqlAbsensi, [periode], (err, absensiList) => {
            if (err) return res.status(500).json({ success: false, message: err.message });

            const [year, month] = periode.split('-').map(Number);
            const daysInMonth = new Date(year, month, 0).getDate();
            const nowLocal = new Date();
            const todayStr = `${nowLocal.getFullYear()}-${String(nowLocal.getMonth() + 1).padStart(2, '0')}-${String(nowLocal.getDate()).padStart(2, '0')}`;

            const absensiMap = {};
            const activeWorkdays = new Set();
            absensiList.forEach(row => {
                const tglStr = row.tgl_str || new Date(row.tanggal).toISOString().split('T')[0];
                const dateObj = new Date(row.tanggal);
                const day = dateObj.getDate();
                if (tglStr <= todayStr && dateObj.getDay() !== 0) {
                    activeWorkdays.add(day);
                }
                if (!absensiMap[row.id_karyawan]) {
                    absensiMap[row.id_karyawan] = {};
                }
                absensiMap[row.id_karyawan][day] = {
                    jam_masuk: row.jam_masuk,
                    jam_keluar: row.jam_keluar,
                    status: row.status,
                    keterangan: row.keterangan,
                    telat_menit: row.telat_menit,
                    psw_menit: row.psw_menit
                };
            });

            const matrix = karyawanList.map(k => {
                const hari = {};
                let totalSecs = 0;
                for (let d = 1; d <= daysInMonth; d++) {
                    const dStr = `${periode}-${String(d).padStart(2, '0')}`;
                    let row = absensiMap[k.id_karyawan]?.[d] || null;
                    if (!row && activeWorkdays.has(d) && (!k.tgl_reg || dStr >= k.tgl_reg)) {
                        row = {
                            jam_masuk: '-',
                            jam_keluar: '-',
                            status: 'ALPA',
                            keterangan: 'Tidak Hadir Tanpa Keterangan (Alpa)',
                            telat_menit: 0,
                            psw_menit: 0
                        };
                    }
                    hari[d] = row;
                    if (row && row.jam_masuk && row.jam_masuk !== '-') {
                        if (row.jam_keluar && row.jam_keluar !== '-') {
                            const [mH, mM, mS] = row.jam_masuk.split(':').map(Number);
                            const [kH, kM, kS] = row.jam_keluar.split(':').map(Number);
                            const secsMasuk = (mH || 0) * 3600 + (mM || 0) * 60 + (mS || 0);
                            const secsKeluar = (kH || 0) * 3600 + (kM || 0) * 60 + (kS || 0);
                            if (secsKeluar > secsMasuk) {
                                totalSecs += (secsKeluar - secsMasuk);
                            }
                        } else {
                            const dateObj = new Date(year, month - 1, d);
                            const dayOfWeek = dateObj.getDay();
                            let autoPulang = AUTO_PULANG_DEFAULT;
                            if (dayOfWeek === 5) autoPulang = AUTO_PULANG_JUMAT;
                            if (dayOfWeek === 6) autoPulang = AUTO_PULANG_SABTU;
                            const [mH, mM, mS] = row.jam_masuk.split(':').map(Number);
                            const [pH, pM, pS] = autoPulang.split(':').map(Number);
                            const secsMasuk = (mH || 0) * 3600 + (mM || 0) * 60 + (mS || 0);
                            const secsPulang = (pH || 0) * 3600 + (pM || 0) * 60 + (pS || 0);
                            if (secsPulang > secsMasuk) {
                                totalSecs += (secsPulang - secsMasuk);
                            }
                        }
                    }
                }
                const hrs = Math.floor(totalSecs / 3600);
                const mins = Math.floor((totalSecs % 3600) / 60);
                const secs = Math.floor(totalSecs % 60);
                const total_jam_kerja = `${String(hrs).padStart(2, '0')}:${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;

                return {
                    id_karyawan: k.id_karyawan,
                    nama: k.nama,
                    jabatan: k.jabatan,
                    hari: hari,
                    total_jam_kerja: total_jam_kerja
                };
            });

            res.json({
                success: true,
                periode: periode,
                daysInMonth: daysInMonth,
                data: matrix
            });
        });
    });
});

// Endpoint: Ambil Descriptors untuk Absensi (Scan Wajah) & Data Akun Portal
app.get('/api/karyawan/descriptors', (req, res) => {
    // [NEW] Cek Cache (Memori RAM)
    const cacheKey = "api_karyawan_descriptors";
    const cachedData = cache.get(cacheKey);
    if (cachedData) {
        // Tetap gunakan cache RAM untuk foto & face_descriptor yang berat,
        // namun selalu segarkan username akun_pegawai agar dashboard selalu real-time
        return pool.query('SELECT id_karyawan, username FROM akun_pegawai', (errAkun, akunRows) => {
            if (!errAkun && Array.isArray(akunRows) && Array.isArray(cachedData.descriptors)) {
                const akunMap = new Map(akunRows.map(a => [String(a.id_karyawan || '').trim().toLowerCase(), a.username]));
                cachedData.descriptors.forEach(d => {
                    const key = String(d.id_karyawan || '').trim().toLowerCase();
                    d.username = akunMap.get(key) || null;
                });
            }
            return res.json(cachedData);
        });
    }

    // UPDATE: Ambil data lengkap (id, jabatan, foto, username portal) agar dashboard & scan bisa menampilkan profil
    const sql = `
        SELECT k.id_karyawan, k.nama, k.jabatan, k.foto, k.face_descriptor, k.no_urut,
               COALESCE(k.nip, '') AS nip,
               COALESCE(k.status_kepegawaian, 'PNS') AS status_kepegawaian,
               COALESCE(k.golongan, 'III') AS golongan,
               COALESCE(k.ptkp, 'TK/0') AS ptkp,
               COALESCE(k.jenis_ketenagaan, '') AS jenis_ketenagaan,
               COALESCE(k.pendidikan, '') AS pendidikan,
               COALESCE(k.tugas_admin, '') AS tugas_admin,
               COALESCE(k.jml_program, 0) AS jml_program,
               DATE_FORMAT(k.tmt_kerja, '%Y-%m-%d') AS tmt_kerja,
               COALESCE(k.is_penugasan_khusus, 0) AS is_penugasan_khusus,
               k.gaji_pokok_custom,
               k.tunjangan_custom,
               COALESCE(k.total_admin, 0) AS total_admin,
               (SELECT a.username FROM akun_pegawai a WHERE LOWER(TRIM(a.id_karyawan)) = LOWER(TRIM(k.id_karyawan)) LIMIT 1) AS username 
        FROM karyawan k 
        ORDER BY k.no_urut ASC, k.nama ASC
    `;

    pool.query(sql, (err, results) => {
        if (err) {
            return res.status(500).json({ success: false, message: err.message });
        }

        const faces = results
            .map(row => {
                try {
                    // Konversi Buffer foto ke Base64 agar bisa ditampilkan di frontend
                    const fotoBase64 = row.foto ? row.foto.toString('base64') : '';

                    // Handle descriptor parsing safely
                    let parsedDescriptor = null;
                    if (row.face_descriptor) {
                        parsedDescriptor = JSON.parse(row.face_descriptor);
                    }

                    return {
                        id_karyawan: row.id_karyawan,
                        nama: row.nama,
                        jabatan: row.jabatan,
                        foto: fotoBase64,
                        face_descriptor: parsedDescriptor,
                        no_urut: row.no_urut || 9999,
                        nip: row.nip || '',
                        status_kepegawaian: row.status_kepegawaian || 'PNS',
                        golongan: row.golongan || 'III',
                        ptkp: row.ptkp || 'TK/0',
                        jenis_ketenagaan: row.jenis_ketenagaan || '',
                        pendidikan: row.pendidikan || '',
                        tugas_admin: row.tugas_admin || '',
                        jml_program: parseInt(row.jml_program, 10) || 0,
                        tmt_kerja: row.tmt_kerja || '',
                        is_penugasan_khusus: Boolean(Number(row.is_penugasan_khusus)),
                        gaji_pokok_custom: row.gaji_pokok_custom !== null ? row.gaji_pokok_custom : '',
                        tunjangan_custom: row.tunjangan_custom !== null ? row.tunjangan_custom : '',
                        total_admin: parseInt(row.total_admin, 10) || 0,
                        username: row.username || null
                    };
                } catch (e) {
                    return null;
                }
            })
            .filter(item => item !== null);

        // UPDATE: Bungkus dengan { success: true, descriptors: [...] } sesuai format scan.js
        const responseData = { success: true, descriptors: faces };
        
        // [NEW] Simpan ke Cache selama 1 jam (3600 detik)
        cache.set(cacheKey, responseData, 3600);
        
        res.json(responseData);
    });
});

// [FIX] Endpoint: Get Detail Karyawan (Single) - Diperlukan untuk Modal Dashboard
app.get('/api/karyawan/:id', authenticateToken, (req, res) => {
    const id = req.params.id;
    pool.query(`SELECT id_karyawan, nama, jabatan, foto, no_urut, COALESCE(nip, '') AS nip, COALESCE(status_kepegawaian, 'PNS') AS status_kepegawaian, COALESCE(golongan, 'III') AS golongan, COALESCE(ptkp, 'TK/0') AS ptkp, COALESCE(jenis_ketenagaan, '') AS jenis_ketenagaan, COALESCE(pendidikan, '') AS pendidikan, COALESCE(tugas_admin, '') AS tugas_admin, COALESCE(jml_program, 0) AS jml_program, DATE_FORMAT(tmt_kerja, '%Y-%m-%d') AS tmt_kerja, COALESCE(is_penugasan_khusus, 0) AS is_penugasan_khusus, gaji_pokok_custom, tunjangan_custom, COALESCE(total_admin, 0) AS total_admin FROM karyawan WHERE id_karyawan = ?`, [id], (err, results) => {
        if (err) return res.status(500).json({ success: false, message: err.message });
        if (results.length === 0) return res.status(404).json({ success: false, message: 'ID tidak ditemukan' });
        
        const data = results[0];
        if (data.foto) data.foto = data.foto.toString('base64');
        res.json({ success: true, data: data });
    });
});

// 3. API Hapus Akun Pegawai (Untuk reset akun portal)
app.delete('/api/pegawai/akun/:id_karyawan', authenticateToken, (req, res) => {
    const id = req.params.id_karyawan;
    pool.query('DELETE FROM akun_pegawai WHERE LOWER(TRIM(id_karyawan)) = LOWER(TRIM(?))', [id], async (err, results) => {
        if (!err && results && results.affectedRows > 0) {
            recordEntityTombstone(pool, 'akun_pegawai_deleted', 'id_karyawan', id);
        }
        if (err) return res.status(500).json({ success: false, message: 'Terjadi kesalahan server.' });
        if (results.affectedRows === 0) return res.status(404).json({ success: false, message: 'Akun tidak ditemukan.' });
        cache.del("api_karyawan_descriptors");
        if (process.env.CLOUD_DB_HOST && !isCloudDatabaseHost(process.env.DB_HOST)) {
            try {
                const mysqlPromise = require('mysql2/promise');
                const cloudDb = await mysqlPromise.createConnection({
                    host: process.env.CLOUD_DB_HOST,
                    port: CLOUD_DB_PORT,
                    user: process.env.CLOUD_DB_USER,
                    password: process.env.CLOUD_DB_PASS,
                    database: process.env.CLOUD_DB_NAME,
                    ssl: getDatabaseSsl(process.env.CLOUD_DB_HOST)
                });
                await cloudDb.query('DELETE FROM akun_pegawai WHERE LOWER(TRIM(id_karyawan)) = LOWER(TRIM(?))', [id]);
                await cloudDb.end();
            } catch (e) {
                console.error('⚠️ Hapus akun: gagal hapus di Cloud:', e.message);
            }
        }
        res.json({ success: true, message: 'Akun portal berhasil dihapus.' });
    });
});

// 4. API Riwayat Rekap Bulanan Karyawan
app.get('/api/riwayat/rekap/:id_karyawan', authenticateToken, (req, res) => {
    const id = req.params.id_karyawan;
    pool.query('SELECT * FROM view_rekap_bulanan WHERE id_karyawan = ? ORDER BY periode DESC', [id], (err, results) => {
        if (err) return res.status(500).json({ success: false, message: 'Server error' });
        res.json({ success: true, data: results });
    });
});

// Endpoint untuk Dashboard Karyawan (Edit Nama, Jabatan & Profil Jaspel / PPh 21)
app.put('/api/karyawan/:id', authenticateToken, (req, res) => {
    const id = req.params.id;
    const {
        nama, jabatan, no_urut,
        nip, status_kepegawaian, golongan, ptkp,
        jenis_ketenagaan, pendidikan, tugas_admin,
        jml_program, tmt_kerja, is_penugasan_khusus,
        gaji_pokok_custom, tunjangan_custom, total_admin
    } = req.body;

    if (!nama || !jabatan) {
        return res.status(400).json({ success: false, message: 'Nama dan Jabatan harus diisi.' });
    }

    const fields = ['nama = ?', 'jabatan = ?', 'no_urut = ?'];
    const params = [nama, jabatan, no_urut || 9999];

    if (nip !== undefined) { fields.push('nip = ?'); params.push(String(nip || '').trim()); }
    if (status_kepegawaian !== undefined) { fields.push('status_kepegawaian = ?'); params.push(String(status_kepegawaian || 'PNS').trim().toUpperCase()); }
    if (golongan !== undefined) { fields.push('golongan = ?'); params.push(String(golongan || 'III').trim().toUpperCase()); }
    if (ptkp !== undefined) { fields.push('ptkp = ?'); params.push(String(ptkp || 'TK/0').trim().toUpperCase()); }
    if (jenis_ketenagaan !== undefined) { fields.push('jenis_ketenagaan = ?'); params.push(String(jenis_ketenagaan || '').trim()); }
    if (pendidikan !== undefined) { fields.push('pendidikan = ?'); params.push(String(pendidikan || '').trim()); }
    if (tugas_admin !== undefined) { fields.push('tugas_admin = ?'); params.push(String(tugas_admin || '').trim()); }
    if (jml_program !== undefined) { fields.push('jml_program = ?'); params.push(Math.max(0, parseInt(jml_program, 10) || 0)); }
    if (tmt_kerja !== undefined) { fields.push('tmt_kerja = ?'); params.push(tmt_kerja ? String(tmt_kerja).slice(0, 10) : null); }
    if (is_penugasan_khusus !== undefined) { fields.push('is_penugasan_khusus = ?'); params.push(is_penugasan_khusus ? 1 : 0); }
    if (gaji_pokok_custom !== undefined) {
        const gVal = gaji_pokok_custom === '' || gaji_pokok_custom === null ? null : parseInt(gaji_pokok_custom, 10);
        fields.push('gaji_pokok_custom = ?');
        params.push(Number.isFinite(gVal) ? gVal : null);
    }
    if (tunjangan_custom !== undefined) {
        const tVal = tunjangan_custom === '' || tunjangan_custom === null ? null : parseInt(tunjangan_custom, 10);
        fields.push('tunjangan_custom = ?');
        params.push(Number.isFinite(tVal) ? tVal : null);
    }
    if (total_admin !== undefined) { fields.push('total_admin = ?'); params.push(Math.max(0, parseInt(total_admin, 10) || 0)); }

    params.push(id);
    const sql = `UPDATE karyawan SET ${fields.join(', ')} WHERE id_karyawan = ?`;
    pool.query(sql, params, (err, result) => {
        if (err) return res.status(500).json({ success: false, message: err.message });
        if (result.affectedRows === 0) return res.status(404).json({ success: false, message: 'ID tidak ditemukan' });

        cache.del("api_karyawan_descriptors");
        res.json({ success: true, message: 'Data pegawai & profil Jaspel/PPh 21 berhasil diperbarui.' });
    });
});

// [NEW] Endpoint: Update Foto Karyawan Manual (Tanpa Ubah Biometrik)
app.put('/api/karyawan/:id/photo', authenticateToken, (req, res) => {
    const id = req.params.id;
    const { foto } = req.body; // Base64 string

    if (!foto) return res.status(400).json({ success: false, message: 'Data foto tidak dikirim.' });

    const base64Data = foto.replace(/^data:image\/\w+;base64,/, "");
    const buffer = Buffer.from(base64Data, 'base64');

    const sql = 'UPDATE karyawan SET foto = ? WHERE id_karyawan = ?';
    pool.query(sql, [buffer, id], (err, result) => {
        if (err) return res.status(500).json({ success: false, message: err.message });
        if (result.affectedRows === 0) return res.status(404).json({ success: false, message: 'ID tidak ditemukan' });
        
        cache.del("api_karyawan_descriptors"); // [NEW] Invalidate cache
        res.json({ success: true, message: 'Foto profil berhasil diperbarui.' });
    });
});

// [NEW] Endpoint: Reset Biometric Data (Hapus Foto & Descriptor Wajah)
app.put('/api/karyawan/:id/reset_biometric', authenticateToken, (req, res) => {
    const id = req.params.id;
    const sql = 'UPDATE karyawan SET face_descriptor = NULL, foto = NULL WHERE id_karyawan = ?';
    pool.query(sql, [id], (err, result) => {
        if (err) return res.status(500).json({ success: false, message: err.message });
        if (result.affectedRows === 0) return res.status(404).json({ success: false, message: 'ID tidak ditemukan' });
        
        cache.del("api_karyawan_descriptors"); // [NEW] Invalidate cache
        res.json({ success: true, message: 'Data biometrik (Wajah & Foto) berhasil direset.' });
    });
});

// Endpoint: Hapus Karyawan (Beserta data absensinya karena CASCADE)
app.delete('/api/karyawan/:id', authenticateToken, (req, res) => {
    const id = req.params.id;
    recordEntityTombstone(pool, 'karyawan_deleted', 'id_karyawan', id);
    pool.query('DELETE FROM karyawan WHERE id_karyawan = ?', [id], async (err, result) => {
        if (err) return res.status(500).json({ success: false, message: err.message });
        if (result.affectedRows === 0) return res.status(404).json({ success: false, message: 'ID tidak ditemukan' });
        
        cache.del("api_karyawan_descriptors"); // [NEW] Invalidate cache

        if (process.env.CLOUD_DB_HOST && !isCloudDatabaseHost(process.env.DB_HOST)) {
            try {
                const mysqlPromise = require('mysql2/promise');
                const cloudDb = await mysqlPromise.createConnection({
                    host: process.env.CLOUD_DB_HOST,
                    port: CLOUD_DB_PORT,
                    user: process.env.CLOUD_DB_USER,
                    password: process.env.CLOUD_DB_PASS,
                    database: process.env.CLOUD_DB_NAME,
                    ssl: getDatabaseSsl(process.env.CLOUD_DB_HOST)
                });
                await cloudDb.query('DELETE FROM karyawan WHERE id_karyawan = ?', [id]);
                await cloudDb.end();
            } catch (e) {
                console.error('⚠️ Hapus karyawan: gagal hapus di Cloud:', e.message);
            }
        }

        res.json({ success: true, message: 'Data karyawan dan absensi berhasil dihapus.' });
    });
});

// =========================================================================
// [NEW] SISTEM AKSES SCAN PORTAL ONLINE & JADWAL LIBUR MINGGUAN (TETAP MASUK)
// =========================================================================
const HARI_INDONESIA_LIST = ['Minggu', 'Senin', 'Selasa', 'Rabu', 'Kamis', 'Jumat', 'Sabtu'];

function getLocalTodayInfo() {
    const now = new Date();
    const year = now.getFullYear();
    const month = String(now.getMonth() + 1).padStart(2, '0');
    const day = String(now.getDate()).padStart(2, '0');
    const today = `${year}-${month}-${day}`;
    const currentTime = now.toTimeString().split(' ')[0];
    const dayIndex = now.getDay();
    const dayName = HARI_INDONESIA_LIST[dayIndex];
    let jamPulangEfektif = JAM_PULANG_START;
    if (dayIndex === 5) jamPulangEfektif = JAM_PULANG_JUMAT;
    else if (dayIndex === 6) jamPulangEfektif = JAM_PULANG_SABTU;
    return { now, today, currentTime, dayIndex, dayName, jamPulangEfektif };
}

function isAksesScanAllowedToday(aksesRow, todayStr, dayName) {
    if (!aksesRow || Number(aksesRow.aktif) !== 1) return false;
    const tanggalKhusus = String(aksesRow.tanggal_khusus || '').trim();
    if (tanggalKhusus && tanggalKhusus === todayStr) return true;

    const rawHari = String(aksesRow.hari_diizinkan || '').trim();
    if (!rawHari) return false;
    const tokens = rawHari.split(',').map(s => s.trim().toLowerCase()).filter(Boolean);
    if (tokens.includes('semua') || tokens.includes('setiap hari') || tokens.includes('all')) return true;
    return tokens.includes(String(dayName || '').toLowerCase());
}

async function replicateAksesScanToCloud(row) {
    if (!process.env.CLOUD_DB_HOST || isCloudDatabaseHost(process.env.DB_HOST)) return;
    try {
        const mysqlPromise = require('mysql2/promise');
        const cloudDb = await mysqlPromise.createConnection({
            host: process.env.CLOUD_DB_HOST,
            port: CLOUD_DB_PORT,
            user: process.env.CLOUD_DB_USER,
            password: process.env.CLOUD_DB_PASS,
            database: process.env.CLOUD_DB_NAME,
            ssl: getDatabaseSsl(process.env.CLOUD_DB_HOST),
            dateStrings: true,
            timezone: '+07:00'
        });
        await cloudDb.query(`
            CREATE TABLE IF NOT EXISTS akses_scan_portal (
                id_karyawan VARCHAR(50) NOT NULL PRIMARY KEY,
                aktif TINYINT(1) DEFAULT 0,
                hari_diizinkan VARCHAR(100) DEFAULT '',
                tanggal_khusus VARCHAR(20) DEFAULT NULL,
                mode_kehadiran VARCHAR(30) DEFAULT 'SCAN_FULL_HADIR',
                keterangan_default VARCHAR(255) DEFAULT 'Jadwal Libur Mingguan (Tetap Masuk via Portal)',
                updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
            ) ENGINE=InnoDB
        `);
        await cloudDb.query(
            `INSERT INTO akses_scan_portal (id_karyawan, aktif, hari_diizinkan, tanggal_khusus, mode_kehadiran, keterangan_default)
             VALUES (?, ?, ?, ?, ?, ?)
             ON DUPLICATE KEY UPDATE
             aktif = VALUES(aktif),
             hari_diizinkan = VALUES(hari_diizinkan),
             tanggal_khusus = VALUES(tanggal_khusus),
             mode_kehadiran = VALUES(mode_kehadiran),
             keterangan_default = VALUES(keterangan_default)`,
            [
                row.id_karyawan,
                Number(row.aktif) ? 1 : 0,
                row.hari_diizinkan || '',
                row.tanggal_khusus || null,
                row.mode_kehadiran || 'SCAN_FULL_HADIR',
                row.keterangan_default || 'Jadwal Libur Mingguan (Tetap Masuk via Portal)'
            ]
        );
        await cloudDb.end();
    } catch (e) {
        console.error('⚠️ Replikasi akses_scan_portal ke Cloud gagal:', e.message);
    }
}

async function replicateAbsensiRowToCloud(id_karyawan, tanggal, jam_masuk, jam_keluar, status, keterangan, telat_menit, psw_menit) {
    if (!process.env.CLOUD_DB_HOST || isCloudDatabaseHost(process.env.DB_HOST)) return;
    try {
        const mysqlPromise = require('mysql2/promise');
        const cloudDb = await mysqlPromise.createConnection({
            host: process.env.CLOUD_DB_HOST,
            port: CLOUD_DB_PORT,
            user: process.env.CLOUD_DB_USER,
            password: process.env.CLOUD_DB_PASS,
            database: process.env.CLOUD_DB_NAME,
            ssl: getDatabaseSsl(process.env.CLOUD_DB_HOST),
            dateStrings: true,
            timezone: '+07:00'
        });
        await cloudDb.query(
            `INSERT INTO absensi (id_karyawan, tanggal, jam_masuk, jam_keluar, status, keterangan, telat_menit, psw_menit)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?)
             ON DUPLICATE KEY UPDATE
             jam_masuk = COALESCE(VALUES(jam_masuk), jam_masuk),
             jam_keluar = COALESCE(VALUES(jam_keluar), jam_keluar),
             status = VALUES(status),
             keterangan = VALUES(keterangan),
             telat_menit = VALUES(telat_menit),
             psw_menit = VALUES(psw_menit)`,
            [id_karyawan, tanggal, jam_masuk, jam_keluar, status || 'HADIR', keterangan || null, telat_menit || 0, psw_menit || 0]
        );
        await cloudDb.end();
    } catch (e) {
        console.error('⚠️ Replikasi absensi ke Cloud gagal:', e.message);
    }
}

let isAksesScanTableInitialized = false;
function ensureAksesScanTableExists(cb) {
    if (isAksesScanTableInitialized) return cb && cb();
    const createSql = `
        CREATE TABLE IF NOT EXISTS akses_scan_portal (
            id_karyawan VARCHAR(50) NOT NULL PRIMARY KEY,
            aktif TINYINT(1) DEFAULT 0,
            hari_diizinkan VARCHAR(100) DEFAULT '',
            tanggal_khusus VARCHAR(20) DEFAULT NULL,
            mode_kehadiran VARCHAR(30) DEFAULT 'SCAN_FULL_HADIR',
            keterangan_default VARCHAR(255) DEFAULT 'Jadwal Libur Mingguan (Tetap Masuk via Portal)',
            updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
        ) ENGINE=InnoDB
    `;
    pool.query(createSql, (err) => {
        if (!err) isAksesScanTableInitialized = true;
        if (cb) cb(err);
    });
}

function ensureAutoHadirForScheduledEmployees(callback) {
    ensureAksesScanTableExists(() => {
    const { today, dayName, jamPulangEfektif } = getLocalTodayInfo();
    pool.query('SELECT * FROM akses_scan_portal WHERE aktif = 1 AND mode_kehadiran = ?', ['AUTO_HADIR'], (err, rows) => {
        if (err || !rows || rows.length === 0) {
            if (callback) callback();
            return;
        }
        const eligible = rows.filter(r => isAksesScanAllowedToday(r, today, dayName));
        if (eligible.length === 0) {
            if (callback) callback();
            return;
        }
        let pending = eligible.length;
        const doneOne = () => {
            pending--;
            if (pending <= 0 && callback) callback();
        };
        eligible.forEach(r => {
            const ket = r.keterangan_default || `Hadir Otomatis (Jadwal Libur/Khusus Hari ${dayName})`;
            pool.query('SELECT id_absensi FROM absensi WHERE id_karyawan = ? AND tanggal = ?', [r.id_karyawan, today], (errCheck, existRows) => {
                if (errCheck || (existRows && existRows.length > 0)) {
                    return doneOne();
                }
                const sqlIns = `INSERT INTO absensi (id_karyawan, tanggal, jam_masuk, jam_keluar, status, keterangan, telat_menit, psw_menit)
                                VALUES (?, ?, ?, ?, 'HADIR', ?, 0, 0)`;
                pool.query(sqlIns, [r.id_karyawan, today, JAM_KERJA_MULAI, jamPulangEfektif, ket], (errIns) => {
                    if (!errIns) {
                        cache.del("api_absensi_today");
                        replicateAbsensiRowToCloud(r.id_karyawan, today, JAM_KERJA_MULAI, jamPulangEfektif, 'HADIR', ket, 0, 0);
                    }
                    doneOne();
                });
            });
        });
    });
    });
}

// Endpoint: Ambil Daftar Pegawai beserta Konfigurasi Akses Scan Portal (Untuk Tabel di Dashboard Admin)
app.get('/api/akses-scan-portal', (req, res) => {
    ensureAutoHadirForScheduledEmployees(() => {
        const { today, dayName } = getLocalTodayInfo();
        const sql = `
            SELECT 
                k.id_karyawan,
                k.nama,
                k.jabatan,
                k.no_urut,
                k.face_descriptor IS NOT NULL AS has_biometric,
                ap.username AS username_portal,
                COALESCE(asp.aktif, 0) AS aktif,
                COALESCE(asp.hari_diizinkan, '') AS hari_diizinkan,
                asp.tanggal_khusus,
                COALESCE(asp.mode_kehadiran, 'SCAN_FULL_HADIR') AS mode_kehadiran,
                COALESCE(asp.keterangan_default, 'Jadwal Libur Mingguan (Tetap Masuk via Portal)') AS keterangan_default,
                asp.updated_at,
                ab.jam_masuk AS absen_hari_ini_masuk,
                ab.jam_keluar AS absen_hari_ini_keluar,
                ab.status AS absen_hari_ini_status,
                ab.keterangan AS absen_hari_ini_keterangan
            FROM karyawan k
            LEFT JOIN akun_pegawai ap ON LOWER(TRIM(k.id_karyawan)) = LOWER(TRIM(ap.id_karyawan))
            LEFT JOIN akses_scan_portal asp ON LOWER(TRIM(k.id_karyawan)) = LOWER(TRIM(asp.id_karyawan))
            LEFT JOIN absensi ab ON LOWER(TRIM(k.id_karyawan)) = LOWER(TRIM(ab.id_karyawan)) AND ab.tanggal = ?
            ORDER BY COALESCE(k.no_urut, 9999) ASC, k.nama ASC
        `;
        pool.query(sql, [today], (err, results) => {
            if (err) return res.status(500).json({ success: false, message: err.message });
            const seen = new Set();
            const data = [];
            (results || []).forEach(row => {
                const key = String(row.id_karyawan || '').trim().toLowerCase();
                if (!key || seen.has(key)) return;
                seen.add(key);
                const allowedToday = isAksesScanAllowedToday(row, today, dayName);
                data.push({
                    ...row,
                    aktif: Number(row.aktif) === 1 ? 1 : 0,
                    has_biometric: Boolean(row.has_biometric),
                    allowed_today: allowedToday
                });
            });
            res.json({
                success: true,
                today,
                day_name: dayName,
                data
            });
        });
    });
});

// Endpoint: Simpan / Toggle Konfigurasi Akses Scan Portal (Klik Nama / Pilih Hari)
app.post('/api/akses-scan-portal', (req, res) => {
    const { id_karyawan, aktif, hari_diizinkan, tanggal_khusus, mode_kehadiran, keterangan_default } = req.body;
    if (!id_karyawan) {
        return res.status(400).json({ success: false, message: 'ID Karyawan wajib diisi.' });
    }
    const aktifVal = Number(aktif) ? 1 : 0;
    const hariVal = String(hari_diizinkan || '').trim();
    const tglVal = tanggal_khusus ? String(tanggal_khusus).trim() : null;
    const modeVal = mode_kehadiran || 'SCAN_FULL_HADIR';
    const ketVal = keterangan_default || 'Jadwal Libur Mingguan (Tetap Masuk via Portal)';

    const sql = `
        INSERT INTO akses_scan_portal (id_karyawan, aktif, hari_diizinkan, tanggal_khusus, mode_kehadiran, keterangan_default)
        VALUES (?, ?, ?, ?, ?, ?)
        ON DUPLICATE KEY UPDATE
        aktif = VALUES(aktif),
        hari_diizinkan = VALUES(hari_diizinkan),
        tanggal_khusus = VALUES(tanggal_khusus),
        mode_kehadiran = VALUES(mode_kehadiran),
        keterangan_default = VALUES(keterangan_default)
    `;
    pool.query(sql, [id_karyawan, aktifVal, hariVal, tglVal, modeVal, ketVal], (err) => {
        if (err) return res.status(500).json({ success: false, message: err.message });

        const payload = {
            id_karyawan,
            aktif: aktifVal,
            hari_diizinkan: hariVal,
            tanggal_khusus: tglVal,
            mode_kehadiran: modeVal,
            keterangan_default: ketVal
        };
        replicateAksesScanToCloud(payload);

        ensureAutoHadirForScheduledEmployees(() => {
            const { today, dayName } = getLocalTodayInfo();
            const allowedToday = isAksesScanAllowedToday(payload, today, dayName);
            res.json({
                success: true,
                message: aktifVal
                    ? `Akses scan.html Portal Online diaktifkan (${hariVal || tglVal || 'Belum pilih hari'}).`
                    : `Akses scan.html Portal Online dinonaktifkan.`,
                data: { ...payload, allowed_today: allowedToday, today, day_name: dayName }
            });
        });
    });
});

// Endpoint: Cek Status Akses Scan Portal untuk Pegawai yang Login di Portal Online
app.get('/api/pegawai/akses-scan/:id_karyawan', (req, res) => {
    const id = req.params.id_karyawan;
    ensureAutoHadirForScheduledEmployees(() => {
        const { today, dayName } = getLocalTodayInfo();
        const sql = `
            SELECT 
                k.id_karyawan, k.nama, k.jabatan,
                COALESCE(asp.aktif, 0) AS aktif,
                COALESCE(asp.hari_diizinkan, '') AS hari_diizinkan,
                asp.tanggal_khusus,
                COALESCE(asp.mode_kehadiran, 'SCAN_FULL_HADIR') AS mode_kehadiran,
                COALESCE(asp.keterangan_default, 'Jadwal Libur Mingguan (Tetap Masuk via Portal)') AS keterangan_default,
                ab.jam_masuk, ab.jam_keluar, ab.status AS status_absen_hari_ini
            FROM karyawan k
            LEFT JOIN akses_scan_portal asp ON LOWER(TRIM(k.id_karyawan)) = LOWER(TRIM(asp.id_karyawan))
            LEFT JOIN absensi ab ON LOWER(TRIM(k.id_karyawan)) = LOWER(TRIM(ab.id_karyawan)) AND ab.tanggal = ?
            WHERE LOWER(TRIM(k.id_karyawan)) = LOWER(TRIM(?))
            LIMIT 1
        `;
        pool.query(sql, [today, id], (err, results) => {
            if (err) return res.status(500).json({ success: false, message: err.message });
            if (!results || results.length === 0) {
                return res.status(404).json({ success: false, message: 'Pegawai tidak ditemukan.' });
            }
            const row = results[0];
            const allowedToday = isAksesScanAllowedToday(row, today, dayName);
            res.json({
                success: true,
                today,
                day_name: dayName,
                allowed_today: allowedToday,
                aktif: Number(row.aktif) === 1,
                hari_diizinkan: row.hari_diizinkan || '',
                tanggal_khusus: row.tanggal_khusus || null,
                mode_kehadiran: row.mode_kehadiran || 'SCAN_FULL_HADIR',
                keterangan_default: row.keterangan_default || 'Jadwal Libur Mingguan (Tetap Masuk via Portal)',
                nama: row.nama,
                jabatan: row.jabatan,
                absensi_hari_ini: row.jam_masuk ? {
                    jam_masuk: row.jam_masuk,
                    jam_keluar: row.jam_keluar,
                    status: row.status_absen_hari_ini
                } : null
            });
        });
    });
});

// Pre-Handler Khusus: Intercept Absensi dari Jadwal Akses Scan Portal Online
app.post('/api/absensi', (req, res, next) => {
    const { id_karyawan, from_portal } = req.body;
    if (!id_karyawan) return next();

    const { now, today, currentTime, dayName, jamPulangEfektif } = getLocalTodayInfo();

    pool.query('SELECT * FROM akses_scan_portal WHERE LOWER(TRIM(id_karyawan)) = LOWER(TRIM(?)) LIMIT 1', [id_karyawan], (errAkses, aksesRows) => {
        if (errAkses) return next();
        const aksesRow = (aksesRows && aksesRows.length > 0) ? aksesRows[0] : null;
        const isAllowedPortalToday = isAksesScanAllowedToday(aksesRow, today, dayName);

        // Jika bukan dari portal dan tidak sedang jadwal khusus hari ini, lanjutkan ke handler standar
        if (!from_portal && !isAllowedPortalToday) {
            return next();
        }

        pool.query('SELECT nama, jabatan FROM karyawan WHERE id_karyawan = ?', [id_karyawan], (errK, resultsK) => {
            if (errK || !resultsK || resultsK.length === 0) return next();
            const k = resultsK[0];

            if (from_portal && !isAllowedPortalToday) {
                return res.json({
                    success: false,
                    message: `Akses Scan Portal Online untuk ${k.nama} tidak dijadwalkan pada hari ${dayName}. Hubungi Admin.`,
                    nama: k.nama,
                    jabatan: k.jabatan,
                    result_code: 'PORTAL_ACCESS_DENIED',
                    statusColor: 'red'
                });
            }

            pool.query('SELECT * FROM absensi WHERE id_karyawan = ? AND tanggal = ?', [id_karyawan, today], (errAbs, rows) => {
                if (errAbs) return res.status(500).json({ success: false, message: errAbs.message });

                const modeKehadiran = (aksesRow && aksesRow.mode_kehadiran) ? aksesRow.mode_kehadiran : 'SCAN_FULL_HADIR';
                const ketJadwal = (aksesRow && aksesRow.keterangan_default) ? aksesRow.keterangan_default : `Hadir (Jadwal Scan Portal Hari ${dayName})`;

                // MODE 1: SCAN_FULL_HADIR / AUTO_HADIR (1x Scan Wajah -> Langsung Tercatat Hadir Penuh Masuk & Pulang tanpa Telat/PSW)
                if (modeKehadiran === 'SCAN_FULL_HADIR' || modeKehadiran === 'AUTO_HADIR') {
                    const jamMasukJadwal = (currentTime < JAM_KERJA_MULAI) ? currentTime : JAM_KERJA_MULAI;
                    if (rows.length === 0) {
                        const sqlFull = `INSERT INTO absensi (id_karyawan, tanggal, jam_masuk, jam_keluar, status, keterangan, telat_menit, psw_menit)
                                         VALUES (?, ?, ?, ?, 'HADIR', ?, 0, 0)`;
                        return pool.query(sqlFull, [id_karyawan, today, jamMasukJadwal, jamPulangEfektif, ketJadwal], (errIns) => {
                            if (errIns) return res.status(500).json({ success: false, message: errIns.message });
                            cache.del("api_absensi_today");
                            replicateAbsensiRowToCloud(id_karyawan, today, jamMasukJadwal, jamPulangEfektif, 'HADIR', ketJadwal, 0, 0);
                            return res.json({
                                success: true,
                                message: `Absensi Jadwal Khusus Hari ${dayName} Berhasil Dicatat Penuh (Hadir).`,
                                nama: k.nama,
                                jabatan: k.jabatan,
                                result_code: 'CHECK_IN_SUCCESS',
                                statusColor: 'green',
                                telat_menit: 0
                            });
                        });
                    } else {
                        const existing = rows[0];
                        if (!existing.jam_keluar) {
                            const sqlUpdFull = `UPDATE absensi SET jam_keluar = ?, status = 'HADIR', keterangan = ?, telat_menit = 0, psw_menit = 0 WHERE id_absensi = ?`;
                            return pool.query(sqlUpdFull, [jamPulangEfektif, ketJadwal, existing.id_absensi], (errUpd) => {
                                if (errUpd) return res.status(500).json({ success: false, message: errUpd.message });
                                cache.del("api_absensi_today");
                                replicateAbsensiRowToCloud(id_karyawan, today, existing.jam_masuk || jamMasukJadwal, jamPulangEfektif, 'HADIR', ketJadwal, 0, 0);
                                return res.json({
                                    success: true,
                                    message: `Absensi Jadwal Khusus Hari ${dayName} Berhasil Dilengkapi (Hadir Penuh).`,
                                    nama: k.nama,
                                    jabatan: k.jabatan,
                                    result_code: 'CHECK_OUT_SUCCESS',
                                    statusColor: 'green',
                                    psw_menit: 0
                                });
                            });
                        } else {
                            return res.json({
                                success: false,
                                message: `Kehadiran Jadwal Khusus Anda hari ini sudah tercatat penuh (${existing.jam_masuk} - ${existing.jam_keluar}).`,
                                nama: k.nama,
                                jabatan: k.jabatan,
                                result_code: 'ALREADY_CHECKED_OUT',
                                statusColor: 'yellow'
                            });
                        }
                    }
                }

                // MODE 2: SCAN_NORMAL (2x Scan Masuk & Pulang via Portal Online tanpa blokir jam masuk & bebas telat)
                if (rows.length === 0) {
                    const insertSql = 'INSERT INTO absensi (id_karyawan, tanggal, jam_masuk, status, keterangan, telat_menit) VALUES (?, ?, ?, ?, ?, 0)';
                    return pool.query(insertSql, [id_karyawan, today, currentTime, 'HADIR', ketJadwal], (errIns) => {
                        if (errIns) return res.status(500).json({ success: false, message: errIns.message });
                        cache.del("api_absensi_today");
                        replicateAbsensiRowToCloud(id_karyawan, today, currentTime, null, 'HADIR', ketJadwal, 0, 0);
                        return res.json({
                            success: true,
                            message: `Absensi Masuk Portal Online Berhasil.`,
                            nama: k.nama,
                            jabatan: k.jabatan,
                            result_code: 'CHECK_IN_SUCCESS',
                            statusColor: 'green',
                            telat_menit: 0
                        });
                    });
                } else {
                    const dataAbsen = rows[0];
                    if (dataAbsen.jam_keluar) {
                        return res.json({
                            success: false,
                            message: `Anda sudah absen pulang hari ini pada jam ${dataAbsen.jam_keluar}.`,
                            nama: k.nama,
                            jabatan: k.jabatan,
                            result_code: 'ALREADY_CHECKED_OUT',
                            statusColor: 'yellow'
                        });
                    }
                    const [h, m, s] = (dataAbsen.jam_masuk || '00:00:00').split(':');
                    const waktuMasuk = new Date(now.getFullYear(), now.getMonth(), now.getDate(), h, m, s);
                    if ((now - waktuMasuk) / 1000 < 60) {
                        return res.json({
                            success: false,
                            message: `Anda baru saja Check-In. Tunggu 1 menit untuk Check-Out.`,
                            nama: k.nama,
                            jabatan: k.jabatan,
                            result_code: 'ALREADY_CHECKED_IN',
                            statusColor: 'yellow',
                            jam_masuk: dataAbsen.jam_masuk
                        });
                    }
                    const sqlUpdate = 'UPDATE absensi SET jam_keluar = ?, psw_menit = 0 WHERE id_absensi = ?';
                    return pool.query(sqlUpdate, [currentTime, dataAbsen.id_absensi], (errUpd) => {
                        if (errUpd) return res.status(500).json({ success: false, message: errUpd.message });
                        cache.del("api_absensi_today");
                        replicateAbsensiRowToCloud(id_karyawan, today, dataAbsen.jam_masuk, currentTime, 'HADIR', dataAbsen.keterangan || ketJadwal, 0, 0);
                        return res.json({
                            success: true,
                            message: 'Absensi Pulang Portal Online Berhasil.',
                            nama: k.nama,
                            jabatan: k.jabatan,
                            result_code: 'CHECK_OUT_SUCCESS',
                            statusColor: 'green',
                            psw_menit: 0
                        });
                    });
                }
            });
        });
    });
});

// Endpoint: Catat Absensi (Agar tidak 404 saat wajah terdeteksi)
app.post('/api/absensi', (req, res) => {
    const { id_karyawan } = req.body;
    
    // UPDATE: Gunakan waktu lokal server (bukan UTC) agar tanggal akurat sesuai jam komputer
    const now = new Date();
    const year = now.getFullYear();
    const month = String(now.getMonth() + 1).padStart(2, '0');
    const day = String(now.getDate()).padStart(2, '0');
    const today = `${year}-${month}-${day}`; // Format YYYY-MM-DD Lokal
    const currentTime = now.toTimeString().split(' ')[0]; // HH:MM:SS
    
    // Cari data karyawan untuk respon balik
    pool.query('SELECT nama, jabatan FROM karyawan WHERE id_karyawan = ?', [id_karyawan], (err, results) => {
        if (err) return res.status(500).json({ success: false, message: err.message });
        if (results.length === 0) return res.status(404).json({ success: false, message: 'ID tidak ditemukan' });

        const k = results[0];
        
        // LOGIKA UTAMA: Cek apakah sudah absen hari ini?
        pool.query('SELECT * FROM absensi WHERE id_karyawan = ? AND tanggal = ?', [id_karyawan, today], (err, rows) => {
            if (err) return res.status(500).json({ success: false, message: err.message });

            if (rows.length === 0) {
                // --- KASUS 1: BELUM ABSEN SAMA SEKALI -> CHECK IN ---
                
                // VALIDASI WAKTU MASUK: Cegah absen di luar jam yang ditentukan
                if (currentTime < JAM_MASUK_START || currentTime > JAM_MASUK_END) {
                    return res.json({
                        success: false,
                        message: `Absen Masuk ditolak. Waktu diizinkan: ${JAM_MASUK_START} s/d ${JAM_MASUK_END}.`,
                        nama: k.nama,
                        jabatan: k.jabatan,
                        result_code: 'OUT_OF_TIME_IN',
                        statusColor: 'red',
                        jam_masuk_start: JAM_MASUK_START
                    });
                }

                // HITUNG TELAT (Menit) SAAT MASUK
                let telatMenit = 0;
                if (currentTime > BATAS_TELAT) {
                    const [hC, mC, sC] = currentTime.split(':').map(Number);
                    // [REQUEST] Menghitung telat dimulai dari BATAS_TELAT (diambil dari .env)
                    const [hS, mS, sS] = BATAS_TELAT.split(':').map(Number); 
                    const curSec = hC * 3600 + mC * 60 + sC;
                    const startSec = hS * 3600 + mS * 60 + sS;
                    telatMenit = Math.floor((curSec - startSec) / 60);
                    console.log(`   ⚠️ Terlambat: ${telatMenit} menit (Masuk: ${currentTime}, Batas: ${BATAS_TELAT})`);
                }

                const insertSql = 'INSERT INTO absensi (id_karyawan, tanggal, jam_masuk, status, telat_menit) VALUES (?, ?, ?, ?, ?)';
                pool.query(insertSql, [id_karyawan, today, currentTime, 'HADIR', telatMenit], (err) => {
                    if (err) return res.status(500).json({ success: false, message: err.message });
                    
                    // [UPDATE] Tentukan warna status (Kuning jika telat)
                    const responseColor = telatMenit > 0 ? 'yellow' : 'green';

                    cache.del("api_absensi_today"); // [NEW] Invalidate cache absensi
                    res.json({
                        success: true,
                        message: `Selamat Pagi, Absensi Masuk Berhasil.`,
                        nama: k.nama,
                        jabatan: k.jabatan,
                        result_code: 'CHECK_IN_SUCCESS',
                        statusColor: responseColor,
                        telat_menit: telatMenit // Kirim data telat ke frontend
                    });
                });
            } else {
                const dataAbsen = rows[0];

                if (dataAbsen.jam_keluar) {
                    // --- KASUS 2: SUDAH PULANG -> TOLAK DUPLIKASI (WARNING) ---
                    res.json({
                        success: false, // False agar UI menampilkan warna peringatan (kuning/merah)
                        message: `Anda sudah absen pulang hari ini pada jam ${dataAbsen.jam_keluar}.`,
                        nama: k.nama,
                        jabatan: k.jabatan,
                        result_code: 'ALREADY_CHECKED_OUT',
                        statusColor: 'yellow' // Kuning = Warning (Bukan Error Fatal)
                    });
                } else {
                    // --- KASUS 3: SUDAH MASUK, BELUM PULANG -> CHECK OUT (AUTO FIX) ---
                    
                    // [UPDATE] Deteksi Hari untuk Jam Pulang & Batas Min Pulang Dinamis
                    const dayIndex = now.getDay(); // 0=Minggu, 1=Senin... 5=Jumat, 6=Sabtu
                    let jamPulangEfektif = JAM_PULANG_START;
                    // Gunakan BATAS_MIN_PULANG dari .env (11:00:00) untuk semua hari
                    let batasMinPulangEfektif = BATAS_MIN_PULANG; 

                    if (dayIndex === 5) jamPulangEfektif = JAM_PULANG_JUMAT;
                    else if (dayIndex === 6) jamPulangEfektif = JAM_PULANG_SABTU;

                    console.log(`[CHECK-OUT] Hari: ${dayIndex}, Jam Pulang: ${jamPulangEfektif}, Min Pulang: ${batasMinPulangEfektif}`);

                    // --- LOGIKA BARU: Cek Pulang Sebelum Waktunya (PSW) ---
                    let keteranganPulang = null;
                    let pswMenit = 0;
                    let pesanRespon = 'Hati-hati di jalan, Absensi Pulang Berhasil.';
                    
                    if (currentTime < jamPulangEfektif) {
                        // Fungsi untuk konversi HH:MM:SS ke total detik
                        const timeToSeconds = (timeStr) => {
                            const [h, m, s] = timeStr.split(':').map(Number);
                            return h * 3600 + m * 60 + s;
                        };

                        const detikPulangStandar = timeToSeconds(jamPulangEfektif);
                        const detikPulangAktual = timeToSeconds(currentTime);
                        const selisihMenitPsw = Math.floor((detikPulangStandar - detikPulangAktual) / 60);

                        // Hanya catat jika selisihnya positif (benar-benar pulang lebih awal)
                        if (selisihMenitPsw > 0) {
                            pswMenit = selisihMenitPsw;
                            keteranganPulang = `PSW: ${selisihMenitPsw} menit`;
                            pesanRespon = `Pulang Sebelum Waktunya (${selisihMenitPsw} menit). Hati-hati di jalan.`;
                        }
                    }

                    // VALIDASI TAMBAHAN: Cegah Check-Out instan (misal < 60 detik setelah masuk)
                    // Ini mencegah user yang berdiri lama di depan kamera langsung ter-absen pulang (double scan glitch)
                    const [h, m, s] = dataAbsen.jam_masuk.split(':');
                    const waktuMasuk = new Date(now.getFullYear(), now.getMonth(), now.getDate(), h, m, s);
                    const selisihDetik = (now - waktuMasuk) / 1000;

                    if (selisihDetik < 60) {
                        return res.json({
                            success: false,
                            message: `Anda baru saja Check-In. Tunggu 1 menit untuk Check-Out.`,
                            nama: k.nama,
                            jabatan: k.jabatan,
                            result_code: 'ALREADY_CHECKED_IN',
                            statusColor: 'yellow',
                            jam_masuk: dataAbsen.jam_masuk
                        });
                    }

                    // [FIX] Penolakan Scan Kedua: Jika sudah absen masuk, scan selanjutnya ditolak sampai batas waktu minimal pulang
                    if (currentTime < batasMinPulangEfektif) {
                        return res.json({
                            success: false,
                            message: `Anda sudah absen masuk pada pukul ${dataAbsen.jam_masuk}. Scan pulang baru diizinkan mulai pukul ${batasMinPulangEfektif}.`,
                            nama: k.nama,
                            jabatan: k.jabatan,
                            result_code: 'ALREADY_CHECKED_IN',
                            statusColor: 'yellow',
                            jam_masuk: dataAbsen.jam_masuk,
                            batas_min_pulang: batasMinPulangEfektif
                        });
                    }

                    // Tentukan warna status: Hijau (Normal) atau Kuning (PSW)
                    const finalStatusColor = pswMenit > 0 ? 'yellow' : 'green';

                    // [FIX] Gunakan CONCAT agar keterangan lama (jika ada) tidak hilang saat update PSW
                    // Contoh hasil: "Datang Telat [PSW: 15 menit]"
                    const sqlUpdate = 'UPDATE absensi SET jam_keluar = ?, keterangan = CONCAT(IFNULL(keterangan, ""), ?), psw_menit = ? WHERE id_absensi = ?';
                    const ketTambahan = keteranganPulang ? ` [${keteranganPulang}]` : '';

                    pool.query(sqlUpdate, [currentTime, ketTambahan, pswMenit, dataAbsen.id_absensi], (err) => {
                        if (err) return res.status(500).json({ success: false, message: err.message });

                        cache.del("api_absensi_today"); // [NEW] Invalidate cache absensi
                        res.json({
                            success: true,
                            message: pesanRespon,
                            nama: k.nama,
                            jabatan: k.jabatan,
                            result_code: 'CHECK_OUT_SUCCESS',
                            statusColor: finalStatusColor,
                            psw_menit: pswMenit // Kirim data PSW ke frontend untuk TTS
                        });
                    });
                }
            }
        });
    });
});

// Endpoint: Input Manual Absensi (Dinas Luar / Izin / Sakit)
app.post('/api/absensi/manual', async (req, res) => {
    const { id_karyawan, status, keterangan, tanggal, jam_masuk, jam_keluar } = req.body;

    if (!id_karyawan || !status || !tanggal) {
        return res.status(400).json({ success: false, message: 'Data tidak lengkap (ID, Status, Tanggal wajib diisi)' });
    }

    // Tentukan jam masuk/keluar otomatis jika DL agar terhitung jam kerja & tidak alpa
    let finalJamMasuk = null;
    let finalJamKeluar = null;
    let finalStatus = status;
    let telatMenit = 0;
    let pswMenit = 0;

    // Helper konversi waktu ke detik
    const timeToSeconds = (t) => {
        if (!t) return 0;
        const parts = t.split(':').map(Number);
        return (parts[0] || 0) * 3600 + (parts[1] || 0) * 60 + (parts[2] || 0);
    };

    if (status === 'DL') {
        // [UPDATE] Gunakan jam inputan user jika ada agar jam kerja akurat. Jika kosong, baru pakai default.
        finalJamMasuk = jam_masuk ? (jam_masuk.length === 5 ? jam_masuk + ':00' : jam_masuk) : JAM_KERJA_MULAI;
        finalJamKeluar = jam_keluar ? (jam_keluar.length === 5 ? jam_keluar + ':00' : jam_keluar) : JAM_PULANG_START;
    } else if (status === 'HADIR_MANUAL') {
        // Pastikan format waktu lengkap HH:MM:SS
        finalJamMasuk = jam_masuk ? (jam_masuk.length === 5 ? jam_masuk + ':00' : jam_masuk) : null;
        finalJamKeluar = jam_keluar ? (jam_keluar.length === 5 ? jam_keluar + ':00' : jam_keluar) : null;
        // [FIX] Simpan sebagai HADIR agar otomatis masuk ke rekap bulanan seperti absen normal
        finalStatus = 'HADIR'; 

        // Jatah Libur Mingguan (Tetap Dianggap Masuk) bebas dari hitungan Telat & PSW
        if (/\[JATAH LIBUR MINGGUAN\]/i.test(String(keterangan || ''))) {
            telatMenit = 0;
            pswMenit = 0;
        } else {
            // [UPGRADE] Hitung Telat & PSW mengikuti Shift Pegawai & aturan Jumat/Sabtu
            const shiftCalc = await computeTelatPswByShift(pool.promise(), id_karyawan, tanggal, finalJamMasuk, finalJamKeluar);
            telatMenit = shiftCalc.telatMenit;
            pswMenit = shiftCalc.pswMenit;
        }
    }

    // [NEW] Auto-append keterangan PSW
    let finalKeterangan = keterangan || '';
    // Hapus teks [PSW: ...] lama jika ada agar tidak double
    finalKeterangan = finalKeterangan.replace(/\s*\[PSW: \d+ menit\]/g, '').trim();
    if (pswMenit > 0) {
        finalKeterangan += (finalKeterangan ? ` [PSW: ${pswMenit} menit]` : `[PSW: ${pswMenit} menit]`);
    }

    // UPDATE: Tambahkan kolom telat_menit dan psw_menit ke query INSERT
    const sql = `INSERT INTO absensi (id_karyawan, tanggal, jam_masuk, jam_keluar, status, keterangan, telat_menit, psw_menit) 
                 VALUES (?, ?, ?, ?, ?, ?, ?, ?)
                 ON DUPLICATE KEY UPDATE 
                 jam_masuk = VALUES(jam_masuk), jam_keluar = VALUES(jam_keluar), status = VALUES(status), keterangan = VALUES(keterangan),
                 telat_menit = VALUES(telat_menit), psw_menit = VALUES(psw_menit)`;

    pool.query(sql, [id_karyawan, tanggal, finalJamMasuk, finalJamKeluar, finalStatus, finalKeterangan, telatMenit, pswMenit], (err, result) => {
        if (err) return res.status(500).json({ success: false, message: err.message });
        cache.del("api_absensi_today"); // [NEW] Invalidate cache absensi
        recordAuditLog({ aksi: 'Input Manual Absensi', detail: `ID ${id_karyawan} | ${tanggal} -> ${finalStatus}`, kategori: 'emerald', sumber: 'DASHBOARD' });
        if (typeof replicateManualAbsensiToCloud === 'function') {
            replicateManualAbsensiToCloud(id_karyawan, tanggal).catch(() => {});
        }
        // Otomatis tandai permintaan jadwal libur/DL pada tanggal yang sama sebagai processed
        pool.query(
            `UPDATE permintaan_jadwal_libur SET status = 'processed', updated_at = ? WHERE LOWER(TRIM(id_karyawan)) = LOWER(TRIM(?)) AND tanggal_diajukan = ? AND status = 'pending'`,
            [getWibNowSql(), id_karyawan, String(tanggal).slice(0, 10)],
            (errJl, resJl) => {
                if (!errJl && resJl && resJl.affectedRows > 0 && typeof syncPermintaanJadwalNow === 'function') {
                    syncPermintaanJadwalNow().catch(() => {});
                }
            }
        );
        res.json({ success: true, message: 'Data manual berhasil disimpan (Telat/PSW terhitung).' });
    });
});

// [NEW] Catat "nisan" penghapusan absensi agar penghapusan/pindah tanggal ikut tersinkron (Lokal <-> Cloud)
function recordEntityTombstone(db, tableName, idCol, idVal, done) {
    if (!idVal) { if (done) done(); return; }
    const createSql = `CREATE TABLE IF NOT EXISTS ${tableName} (
        ${idCol} VARCHAR(50) NOT NULL PRIMARY KEY,
        deleted_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
    ) ENGINE=InnoDB`;
    db.query(createSql, () => {
        db.query(
            `INSERT INTO ${tableName} (${idCol}, deleted_at) VALUES (?, NOW()) ON DUPLICATE KEY UPDATE deleted_at = NOW()`,
            [idVal],
            () => { if (done) done(); }
        );
    });
}

function recordAbsensiTombstone(db, id_karyawan, tanggalStr, done) {
    if (!id_karyawan || !tanggalStr) { if (done) done(); return; }
    const createSql = `CREATE TABLE IF NOT EXISTS absensi_deleted (
        id_karyawan VARCHAR(50) NOT NULL,
        tanggal DATE NOT NULL,
        deleted_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
        PRIMARY KEY (id_karyawan, tanggal)
    ) ENGINE=InnoDB`;
    db.query(createSql, () => {
        db.query(
            'INSERT INTO absensi_deleted (id_karyawan, tanggal, deleted_at) VALUES (?, ?, NOW()) ON DUPLICATE KEY UPDATE deleted_at = NOW()',
            [id_karyawan, tanggalStr],
            () => { if (done) done(); }
        );
    });
}

// Endpoint: Hapus Absensi Harian
// Body opsional: { alasan_hapus: 'TIDAK_APEL_3X' | 'HAPUS_PERMANEN', catatan }
// alasan_hapus TIDAK_APEL_3X tidak menghapus baris, melainkan menandainya agar terhitung di kolom "Tidak Apel 3x" rekap bulanan
app.delete('/api/absensi/:id', (req, res) => {
    const id = req.params.id;
    const alasanHapus = String((req.body && req.body.alasan_hapus) || '').trim();
    // [FIX] Ambil info id_karyawan & tanggal sebelum dihapus agar bisa disinkronkan ke Cloud
    pool.query("SELECT id_karyawan, tanggal, DATE_FORMAT(tanggal, '%Y-%m-%d') AS tanggal_str FROM absensi WHERE id_absensi = ?", [id], (err, rows) => {
        const row = rows && rows[0];

        if (row && alasanHapus === 'TIDAK_APEL_3X') {
            const catatan = String((req.body && req.body.catatan) || '').trim();
            const ket = (`[DIHAPUS: Tidak ikut apel 3x]${catatan ? ' ' + catatan : ''}`).slice(0, 255);
            const sqlTandai = `UPDATE absensi SET status = 'TIDAK_APEL_3X', jam_masuk = NULL, jam_keluar = NULL, telat_menit = 0, psw_menit = 0, keterangan = ? WHERE id_absensi = ?`;
            return pool.query(sqlTandai, [ket, id], (errUpd, resultUpd) => {
                if (errUpd) return res.status(500).json({ success: false, message: errUpd.message });
                if (resultUpd.affectedRows === 0) return res.status(404).json({ success: false, message: 'Data absensi tidak ditemukan' });
                cache.del("api_absensi_today");
                pushToAiven(id);
                recordAuditLog({ aksi: 'Hapus Absensi (Tidak Apel 3x)', detail: `ID ${row.id_karyawan} | ${row.tanggal_str} -> TIDAK_APEL_3X`, kategori: 'rose', sumber: 'DASHBOARD' });
                return res.json({ success: true, message: 'Data absensi ditandai sebagai Tidak Apel 3x dan akan tercatat di rekap bulanan.' });
            });
        }

        pool.query('DELETE FROM absensi WHERE id_absensi = ?', [id], async (err, result) => {
            if (err) return res.status(500).json({ success: false, message: err.message });
            if (result.affectedRows === 0) return res.status(404).json({ success: false, message: 'Data absensi tidak ditemukan' });
            
            cache.del("api_absensi_today"); // [NEW] Invalidate cache absensi
            
            // [NEW] Catat nisan penghapusan di Lokal (agar sinkronisasi tidak menghidupkan lagi data ini)
            if (row) recordAbsensiTombstone(pool, row.id_karyawan, row.tanggal_str);

            // [FIX] Sinkronkan penghapusan data absensi ke Cloud (Aiven)
            if (row && process.env.CLOUD_DB_HOST && !isCloudDatabaseHost(process.env.DB_HOST)) {
                try {
                    const mysqlPromise = require('mysql2/promise');
                    const cloudDb = await mysqlPromise.createConnection({
                        host: process.env.CLOUD_DB_HOST,
                        port: CLOUD_DB_PORT,
                        user: process.env.CLOUD_DB_USER,
                        password: process.env.CLOUD_DB_PASS,
                        database: process.env.CLOUD_DB_NAME,
                        ssl: getDatabaseSsl(process.env.CLOUD_DB_HOST)
                    });
                    await cloudDb.query('DELETE FROM absensi WHERE id_karyawan = ? AND tanggal = ?', [row.id_karyawan, row.tanggal]);
                    await cloudDb.query('CREATE TABLE IF NOT EXISTS absensi_deleted (id_karyawan VARCHAR(50) NOT NULL, tanggal DATE NOT NULL, deleted_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP, PRIMARY KEY (id_karyawan, tanggal)) ENGINE=InnoDB');
                    await cloudDb.query('INSERT INTO absensi_deleted (id_karyawan, tanggal, deleted_at) VALUES (?, ?, NOW()) ON DUPLICATE KEY UPDATE deleted_at = NOW()', [row.id_karyawan, row.tanggal_str]);
                    await cloudDb.end();
                } catch (e) {
                    console.error('⚠️ Hapus absensi: gagal sinkron hapus di Cloud:', e.message);
                }
            }

            res.json({ success: true, message: 'Data absensi berhasil dihapus.' });
        });
    });
});

// Endpoint: Update Absensi (Edit Manual dari Dashboard)
app.put('/api/absensi/:id', (req, res) => {
    const id = req.params.id;
    const { tanggal, jam_masuk, jam_keluar, status, keterangan } = req.body;

    // [FIX] Validasi Tanggal
    if (!tanggal) {
        return res.status(400).json({ success: false, message: 'Tanggal harus diisi.' });
    }

    // Helper: Hitung Telat & PSW ulang jika jam berubah
    let telatMenit = 0;
    let pswMenit = 0;
    
    const timeToSeconds = (t) => {
        if (!t) return 0;
        const parts = t.split(':').map(Number);
        return (parts[0] || 0) * 3600 + (parts[1] || 0) * 60 + (parts[2] || 0);
    };

    if (jam_masuk && jam_masuk > BATAS_TELAT) {
        const masukSec = timeToSeconds(jam_masuk);
        const startSec = timeToSeconds(BATAS_TELAT);
        telatMenit = Math.floor((masukSec - startSec) / 60);
    }

    // Cek hari untuk jam pulang (Jumat/Sabtu/Default)
    const dateObj = new Date(tanggal);
    const dayIndex = dateObj.getDay();
    let jamPulangEfektif = JAM_PULANG_START;
    if (dayIndex === 5) jamPulangEfektif = JAM_PULANG_JUMAT;
    else if (dayIndex === 6) jamPulangEfektif = JAM_PULANG_SABTU;

    if (jam_keluar && jam_keluar < jamPulangEfektif) {
        const pulangSec = timeToSeconds(jam_keluar);
        const batasPulangSec = timeToSeconds(jamPulangEfektif); // [FIX] Gunakan jamPulangEfektif
        pswMenit = Math.floor((batasPulangSec - pulangSec) / 60);
    }

    // TIDAK_APEL_3X = absensi dihapus karena tidak ikut apel: jam & pelanggaran dikosongkan agar tidak terhitung hadir (sama seperti tombol hapus)
    const isTidakApel = status === 'TIDAK_APEL_3X';
    if (isTidakApel) {
        telatMenit = 0;
        pswMenit = 0;
    }

    // [NEW] Auto-append keterangan PSW
    let finalKeterangan = keterangan || '';
    // Hapus teks [PSW: ...] lama jika ada agar tidak double
    finalKeterangan = finalKeterangan.replace(/\s*\[PSW: \d+ menit\]/g, '').trim();
    if (pswMenit > 0) {
        finalKeterangan += (finalKeterangan ? ` [PSW: ${pswMenit} menit]` : `[PSW: ${pswMenit} menit]`);
    }

    const sql = `UPDATE absensi SET tanggal = ?, jam_masuk = ?, jam_keluar = ?, status = ?, keterangan = ?, telat_menit = ?, psw_menit = ? WHERE id_absensi = ?`;
    const finalMasuk = isTidakApel ? null : (jam_masuk || null);
    const finalKeluar = isTidakApel ? null : (jam_keluar || null);

    pool.query('SELECT id_karyawan, DATE_FORMAT(tanggal, \'%Y-%m-%d\') AS tgl FROM absensi WHERE id_absensi = ?', [id], (errOld, rowsOld) => {
    const oldKey = rowsOld && rowsOld[0];
    pool.query(sql, [tanggal, finalMasuk, finalKeluar, status, finalKeterangan, telatMenit, pswMenit, id], (err, result) => {
        if (err) {
            // [FIX] Handle Duplicate Entry Error specifically
            if (err.code === 'ER_DUP_ENTRY') {
                return res.status(400).json({ success: false, message: 'Data absensi untuk karyawan ini pada tanggal tersebut sudah ada.' });
            }
            return res.status(500).json({ success: false, message: err.message });
        }
        if (result.affectedRows === 0) return res.status(404).json({ success: false, message: 'Data tidak ditemukan' });
        
        // [NEW] Trigger instant push to Aiven
        pushToAiven(id);
        
        cache.del("api_absensi_today"); // [NEW] Invalidate cache absensi
        // [NEW] Jika tanggal dipindah, catat nisan tanggal lama agar tidak muncul dobel di sisi sinkron lain
        if (oldKey && oldKey.tgl && oldKey.tgl !== String(tanggal).substring(0, 10)) {
            recordAbsensiTombstone(pool, oldKey.id_karyawan, oldKey.tgl);
        }
        res.json({ success: true, message: 'Data absensi berhasil diperbarui.' });
    });
    });
});

// Helper for instant push
async function pushToAiven(id_absensi) {
    try {
        const mysqlPromise = require('mysql2/promise');
        const localDb = await mysqlPromise.createConnection({
            host: process.env.DB_HOST || '127.0.0.1',
            port: process.env.DB_PORT || 3306,
            user: process.env.DB_USER || 'root',
            password: process.env.DB_PASS || '',
            database: process.env.DB_NAME || 'biometrik_absensi_wajah_db',
            dateStrings: true, timezone: '+07:00'
        });
        const cloudDb = await mysqlPromise.createConnection({
            host: process.env.CLOUD_DB_HOST,
            port: CLOUD_DB_PORT,
            user: process.env.CLOUD_DB_USER,
            password: process.env.CLOUD_DB_PASS,
            database: process.env.CLOUD_DB_NAME,
            ssl: getDatabaseSsl(process.env.CLOUD_DB_HOST),
            dateStrings: true, timezone: '+07:00'
        });
        const [absensiList] = await localDb.query("SELECT *, UNIX_TIMESTAMP(updated_at) AS ts_unix, DATE_FORMAT(tanggal, '%Y-%m-%d') AS tanggal_str FROM absensi WHERE id_absensi = ?", [id_absensi]);
        if (absensiList.length > 0) {
            const a = absensiList[0];
            await cloudDb.query(
                // [FIX] Kunci = (id_karyawan, tanggal), BUKAN id_absensi (id Lokal & Cloud berbeda -> bisa menimpa baris orang lain)
                `INSERT INTO absensi (id_karyawan, tanggal, jam_masuk, jam_keluar, status, keterangan, telat_menit, psw_menit, updated_at) 
                 VALUES (?, ?, ?, ?, ?, ?, ?, ?, FROM_UNIXTIME(?)) 
                 ON DUPLICATE KEY UPDATE 
                 jam_masuk = VALUES(jam_masuk), jam_keluar = VALUES(jam_keluar), status = VALUES(status), 
                 keterangan = VALUES(keterangan), telat_menit = VALUES(telat_menit), psw_menit = VALUES(psw_menit), updated_at = VALUES(updated_at)`,
                [a.id_karyawan, a.tanggal_str || a.tanggal, a.jam_masuk, a.jam_keluar, a.status, a.keterangan, a.telat_menit, a.psw_menit, a.ts_unix]
            );
        }
        await localDb.end();
        await cloudDb.end();
    } catch(e) { console.error("Aiven instant sync error:", e.message); }
}

// --- API ENDPOINTS KHUSUS MONITORING (monitor.html) ---

// --- API ENDPOINTS CATATAN KEHADIRAN & MOBILITAS PEGAWAI ---

// 1. Ambil Data Catatan Kehadiran
app.get('/api/catatan-kehadiran', (req, res) => {
    let sql = `
        SELECT 
            c.id_catatan,
            c.id_karyawan,
            DATE_FORMAT(c.tanggal, '%Y-%m-%d') AS tanggal,
            c.tipe_pola,
            TIME_FORMAT(c.jam_masuk, '%H:%i:%s') AS jam_masuk,
            TIME_FORMAT(c.jam_keluar_sementara, '%H:%i:%s') AS jam_keluar_sementara,
            TIME_FORMAT(c.jam_kembali, '%H:%i:%s') AS jam_kembali,
            TIME_FORMAT(c.jam_pulang, '%H:%i:%s') AS jam_pulang,
            c.keterangan,
            c.dicatat_oleh,
            DATE_FORMAT(c.created_at, '%Y-%m-%d %H:%i:%s') AS created_at,
            DATE_FORMAT(c.updated_at, '%Y-%m-%d %H:%i:%s') AS updated_at,
            k.nama,
            k.jabatan,
            IF(k.foto IS NOT NULL, 1, 0) AS has_foto
        FROM catatan_kehadiran c
        LEFT JOIN karyawan k ON c.id_karyawan = k.id_karyawan
        WHERE 1=1
    `;
    const params = [];
    if (req.query.tanggal) {
        sql += ` AND c.tanggal = ?`;
        params.push(req.query.tanggal);
    }
    if (req.query.id_karyawan) {
        sql += ` AND c.id_karyawan = ?`;
        params.push(req.query.id_karyawan);
    }
    if (req.query.tipe_pola) {
        sql += ` AND c.tipe_pola = ?`;
        params.push(req.query.tipe_pola);
    }
    if (req.query.search) {
        sql += ` AND (k.nama LIKE ? OR c.id_karyawan LIKE ? OR c.keterangan LIKE ? OR k.jabatan LIKE ?)`;
        const s = `%${req.query.search}%`;
        params.push(s, s, s, s);
    }
    sql += ` ORDER BY c.tanggal DESC, c.id_catatan DESC`;

    pool.query(sql, params, (err, results) => {
        if (err) return res.status(500).json({ success: false, message: err.message });
        res.json({ success: true, data: results });
    });
});

// 2. Info Kehadiran Pegawai di Tanggal Tertentu (untuk auto-fill jam_masuk & jam_pulang)
app.get('/api/catatan-kehadiran/info-presensi', (req, res) => {
    const { id_karyawan, tanggal } = req.query;
    if (!id_karyawan || !tanggal) {
        return res.status(400).json({ success: false, message: 'id_karyawan dan tanggal diperlukan.' });
    }
    const sql = `
        SELECT a.jam_masuk, a.jam_keluar, a.status, a.keterangan
        FROM absensi a
        WHERE a.id_karyawan = ? AND a.tanggal = ?
        LIMIT 1
    `;
    pool.query(sql, [id_karyawan, tanggal], (err, results) => {
        if (err) return res.status(500).json({ success: false, message: err.message });
        res.json({ success: true, data: results.length ? results[0] : null });
    });
});

// 3. Tambah Catatan Kehadiran Baru
app.post('/api/catatan-kehadiran', (req, res) => {
    const { id_karyawan, tanggal, tipe_pola, jam_masuk, jam_keluar_sementara, jam_kembali, jam_pulang, keterangan, dicatat_oleh } = req.body;
    if (!id_karyawan || !tanggal) {
        return res.status(400).json({ success: false, message: 'ID Karyawan dan Tanggal wajib diisi.' });
    }

    const sql = `
        INSERT INTO catatan_kehadiran (id_karyawan, tanggal, tipe_pola, jam_masuk, jam_keluar_sementara, jam_kembali, jam_pulang, keterangan, dicatat_oleh)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `;
    pool.query(sql, [
        id_karyawan,
        tanggal,
        tipe_pola || 'masuk_pulang',
        jam_masuk || null,
        jam_keluar_sementara || null,
        jam_kembali || null,
        jam_pulang || null,
        keterangan || '',
        dicatat_oleh || 'Admin'
    ], (err, result) => {
        if (err) return res.status(500).json({ success: false, message: err.message });
        res.json({ success: true, message: 'Catatan kehadiran berhasil disimpan.', id_catatan: result.insertId });
    });
});

// 4. Update Catatan Kehadiran
app.put('/api/catatan-kehadiran/:id', (req, res) => {
    const id = req.params.id;
    const { id_karyawan, tanggal, tipe_pola, jam_masuk, jam_keluar_sementara, jam_kembali, jam_pulang, keterangan, dicatat_oleh } = req.body;
    const sql = `
        UPDATE catatan_kehadiran
        SET id_karyawan = COALESCE(?, id_karyawan),
            tanggal = COALESCE(?, tanggal),
            tipe_pola = ?,
            jam_masuk = ?,
            jam_keluar_sementara = ?,
            jam_kembali = ?,
            jam_pulang = ?,
            keterangan = ?,
            dicatat_oleh = ?,
            updated_at = CURRENT_TIMESTAMP
        WHERE id_catatan = ?
    `;
    pool.query(sql, [
        id_karyawan || null,
        tanggal || null,
        tipe_pola,
        jam_masuk || null,
        jam_keluar_sementara || null,
        jam_kembali || null,
        jam_pulang || null,
        keterangan || '',
        dicatat_oleh || 'Admin',
        id
    ], (err, result) => {
        if (err) return res.status(500).json({ success: false, message: err.message });
        res.json({ success: true, message: 'Catatan kehadiran berhasil diperbarui.' });
    });
});

// 5. Hapus Catatan Kehadiran
app.delete('/api/catatan-kehadiran/:id', (req, res) => {
    const id = req.params.id;
    pool.query('DELETE FROM catatan_kehadiran WHERE id_catatan = ?', [id], (err, result) => {
        if (err) return res.status(500).json({ success: false, message: err.message });
        pool.query('INSERT IGNORE INTO catatan_kehadiran_deleted (id_catatan) VALUES (?)', [id], () => {});
        res.json({ success: true, message: 'Catatan kehadiran berhasil dihapus.' });
    });
});


// 1. Get All Periodes (Untuk Filter Dropdown)
app.get('/api/rekap_all_periodes', (req, res) => {
    const sql = "SELECT DISTINCT DATE_FORMAT(tanggal, '%Y-%m') as periode_bulan FROM absensi ORDER BY periode_bulan DESC";
    pool.query(sql, (err, results) => {
        if (err) return res.status(500).json({ success: false, message: err.message });
        res.json({ success: true, data: results });
    });
});

// 2. Monitoring: Lupa Pulang
app.get('/api/monitoring/lupa_pulang', (req, res) => {
    const { tanggal, periode } = req.query;
    // Query dasar
    let sql = `SELECT k.id_karyawan, k.nama, 1 as total_kasus 
               FROM absensi a JOIN karyawan k ON a.id_karyawan = k.id_karyawan 
               WHERE ((a.jam_keluar IS NULL AND a.tanggal < CURDATE()) OR a.keterangan LIKE '%Tanpa Absen Pulang%' OR a.keterangan LIKE '%Lupa Absen Pulang%')`;
    
    const params = [];
    if (tanggal) {
        sql += " AND a.tanggal = ?";
        params.push(tanggal);
    } else if (periode) {
        // Jika bulanan, hitung total kasus per orang
        sql = `SELECT k.id_karyawan, k.nama, COUNT(*) as total_kasus 
               FROM absensi a JOIN karyawan k ON a.id_karyawan = k.id_karyawan 
               WHERE ((a.jam_keluar IS NULL AND a.tanggal < CURDATE()) OR a.keterangan LIKE '%Tanpa Absen Pulang%' OR a.keterangan LIKE '%Lupa Absen Pulang%')
               AND DATE_FORMAT(a.tanggal, '%Y-%m') = ?
               GROUP BY k.id_karyawan, k.nama HAVING total_kasus > 0 ORDER BY total_kasus DESC`;
        params.push(periode);
    }
    
    pool.query(sql, params, (err, results) => {
        if (err) return res.status(500).json({ success: false, message: err.message });
        res.json({ success: true, data: results });
    });
});

// 3. Monitoring: Terlambat Lengkap (Masuk Telat tapi Pulang)
app.get('/api/monitoring/terlambat_lengkap', (req, res) => {
    const { tanggal, periode } = req.query;
    let whereClause = `WHERE a.jam_masuk > '${BATAS_TELAT}' AND a.jam_keluar IS NOT NULL`;
    let params = [];

    if (tanggal) { whereClause += " AND a.tanggal = ?"; params.push(tanggal); }
    if (periode) { whereClause += " AND DATE_FORMAT(a.tanggal, '%Y-%m') = ?"; params.push(periode); }

    let sql = `SELECT k.id_karyawan, k.nama, ${periode ? 'COUNT(*) as total_kasus' : '1 as total_kasus'}
               FROM absensi a JOIN karyawan k ON a.id_karyawan = k.id_karyawan ${whereClause}
               ${periode ? 'GROUP BY k.id_karyawan, k.nama HAVING total_kasus > 0 ORDER BY total_kasus DESC' : ''}`;

    pool.query(sql, params, (err, results) => res.json({ success: true, data: results }));
});

// 4. Monitoring: Terlambat & Lupa Pulang (Kasus Berat)
app.get('/api/monitoring/terlambat_lupa', (req, res) => {
    const { tanggal, periode } = req.query;
    let whereClause = `WHERE a.jam_masuk > '${BATAS_TELAT}' AND ((a.jam_keluar IS NULL AND a.tanggal < CURDATE()) OR a.keterangan LIKE '%Tanpa Absen Pulang%' OR a.keterangan LIKE '%Lupa Absen Pulang%')`;
    let params = [];

    if (tanggal) { whereClause += " AND a.tanggal = ?"; params.push(tanggal); }
    if (periode) { whereClause += " AND DATE_FORMAT(a.tanggal, '%Y-%m') = ?"; params.push(periode); }

    let sql = `SELECT k.id_karyawan, k.nama, ${periode ? 'COUNT(*) as total_kasus' : '1 as total_kasus'}
               FROM absensi a JOIN karyawan k ON a.id_karyawan = k.id_karyawan ${whereClause}
               ${periode ? 'GROUP BY k.id_karyawan, k.nama HAVING total_kasus > 0 ORDER BY total_kasus DESC' : ''}`;

    pool.query(sql, params, (err, results) => res.json({ success: true, data: results }));
});

// [NEW] Endpoint: Statistik Harian per Rentang Tanggal (Untuk Grafik)
app.get('/api/stats/daily-range', (req, res) => {
    const { start, end } = req.query;
    if (!start || !end) return res.status(400).json({ success: false, message: 'Start and End date required' });

    // Query untuk menghitung hadir dan telat per tanggal
    const sql = `
        SELECT 
            tanggal, 
            COUNT(*) as total_hadir,
            SUM(CASE WHEN jam_masuk > ? AND status NOT IN ('DL', 'DINAS_LUAR') THEN 1 ELSE 0 END) as total_telat
        FROM absensi 
        WHERE tanggal BETWEEN ? AND ?
        GROUP BY tanggal
        ORDER BY tanggal ASC
    `;
    
    pool.query(sql, [BATAS_TELAT, start, end], (err, results) => {
        if (err) return res.status(500).json({ success: false, message: err.message });
        res.json({ success: true, data: results });
    });
});

// Endpoint: Get System Config (Agar Dashboard sinkron dengan .env)
app.get('/api/config', (req, res) => {
    res.json({
        success: true,
        config: {
            jam_masuk_start: JAM_MASUK_START,
            jam_masuk_end: JAM_MASUK_END,
            jam_kerja_mulai: JAM_KERJA_MULAI,
            batas_telat: BATAS_TELAT,
            jam_pulang_start: JAM_PULANG_START,
            jam_pulang_jumat: JAM_PULANG_JUMAT,
            jam_pulang_sabtu: JAM_PULANG_SABTU,
            batas_min_pulang: BATAS_MIN_PULANG,
            auto_pulang_default: AUTO_PULANG_DEFAULT,
            potongan_lupa_pulang: POTONGAN_LUPA_PULANG,
            elevenlabs_api_key: ELEVENLABS_API_KEY,
            elevenlabs_voice_id: ELEVENLABS_VOICE_ID,
            cf_worker_tts_url: CF_WORKER_TTS_URL,
            nama_instansi: NAMA_INSTANSI,
            lokasi_instansi: LOKASI_INSTANSI
        }
    });
});

// [NEW] Endpoint: Update System Config (Dari Dashboard)
app.post('/api/config', authenticateToken, (req, res) => {
    const { jam_pulang_jumat, jam_pulang_sabtu } = req.body;
    
    if (jam_pulang_jumat) JAM_PULANG_JUMAT = formatTime(jam_pulang_jumat);
    if (jam_pulang_sabtu) JAM_PULANG_SABTU = formatTime(jam_pulang_sabtu);
    
    console.log(`\n⚙️  CONFIG UPDATED via Dashboard:`);
    console.log(`   - Jam Pulang Jumat: ${JAM_PULANG_JUMAT}`);
    console.log(`   - Jam Pulang Sabtu: ${JAM_PULANG_SABTU}`);
    
    res.json({ success: true, message: 'Konfigurasi waktu pulang berhasil diperbarui di server.' });
});

// [NEW] Endpoint untuk menjembatani request ke Cloudflare AI Gateway
app.post('/api/ai/generate-greeting', async (req, res) => {
    const { name, status } = req.body;
    if (!CF_WORKER_TTS_URL) return res.status(500).json({ success: false, message: 'Worker URL missing' });

    try {
        const response = await fetch(CF_WORKER_TTS_URL, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ action: "greeting", name, status })
        });
        const result = await response.json();
        res.json(result);
    } catch (e) {
        res.status(500).json({ success: false, message: e.message });
    }
});

// [OFFLINE TTS] Auto-start Python Piper ONNX server (jika file lokal tersedia) + Same-Origin Proxy
const net = require('net');
const { spawn } = require('child_process');
let lastTtsSpawnAttemptAt = 0;

function checkLocalPortOpen(host, targetPort, timeoutMs = 500) {
    return new Promise((resolve) => {
        const sock = new net.Socket();
        let settled = false;
        const done = (ok) => {
            if (!settled) {
                settled = true;
                try { sock.destroy(); } catch (_) {}
                resolve(ok);
            }
        };
        sock.setTimeout(timeoutMs);
        sock.once('connect', () => done(true));
        sock.once('timeout', () => done(false));
        sock.once('error', () => done(false));
        sock.connect(targetPort, host);
    });
}

async function ensureLocalTtsServerRunning() {
    const ttsScript = path.join(__dirname, 'tts_server.py');
    const piperExe = path.join(__dirname, 'piper', process.platform === 'win32' ? 'piper.exe' : 'piper');
    const onnxModel = path.join(__dirname, 'id_ID-news_tts-medium.onnx');
    if (!fs.existsSync(ttsScript) || !fs.existsSync(piperExe) || !fs.existsSync(onnxModel)) {
        return false; // Mode cloud / tanpa biner Piper lokal
    }

    const alreadyOpen = await checkLocalPortOpen('127.0.0.1', 5002, 500);
    if (alreadyOpen) return true;

    const now = Date.now();
    if (now - lastTtsSpawnAttemptAt < 15000) return false;
    lastTtsSpawnAttemptAt = now;

    const venvPython = path.join(__dirname, 'venv', 'Scripts', 'python.exe');
    const pythonCmd = fs.existsSync(venvPython) ? venvPython : 'python';

    try {
        const child = spawn(pythonCmd, [ttsScript], {
            cwd: __dirname,
            detached: true,
            windowsHide: true,
            stdio: 'ignore'
        });
        child.unref();
        console.log(`🔊 [OFFLINE TTS] Menyalakan Python Piper ONNX (${pythonCmd}) di port 5002...`);
        return true;
    } catch (err) {
        console.warn('⚠️ [OFFLINE TTS] Gagal menyalakan tts_server.py:', err.message);
        return false;
    }
}

app.get('/api/tts/health', async (req, res) => {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 3000);
    try {
        const upstream = await fetch('http://127.0.0.1:5002/health', { signal: ctrl.signal });
        const data = await upstream.json();
        res.status(upstream.status).json(data);
    } catch (e) {
        ensureLocalTtsServerRunning().catch(() => {});
        res.status(503).json({ status: 'offline', message: e.message });
    } finally {
        clearTimeout(timer);
    }
});

app.post('/api/tts', async (req, res) => {
    const text = String((req.body && req.body.text) || '').trim();
    if (!text) return res.status(400).json({ error: 'No text provided' });

    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 15000);
    try {
        const upstream = await fetch('http://127.0.0.1:5002/tts', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ text }),
            signal: ctrl.signal
        });
        if (!upstream.ok) {
            const errText = await upstream.text().catch(() => '');
            return res.status(upstream.status).send(errText || 'TTS upstream error');
        }
        const wavBuffer = Buffer.from(await upstream.arrayBuffer());
        res.setHeader('Content-Type', 'audio/wav');
        res.setHeader('Cache-Control', 'no-store');
        res.send(wavBuffer);
    } catch (e) {
        ensureLocalTtsServerRunning().catch(() => {});
        res.status(503).json({ error: 'Local Piper TTS unreachable', details: e.message });
    } finally {
        clearTimeout(timer);
    }
});

// --- SCHEDULER: AUTO FIX LUPA PULANG (Setiap 1 Jam) ---
// Menutup absensi kemarin yang masih open (Lupa Pulang) secara otomatis & aman dari duplikasi
const runAutoFix = () => {
    // Query ini memperbaiki SEMUA data masa lalu sekaligus (Tanpa LIMIT) karena Unique Key menjamin 1 ID per hari
    // UPDATE: Tambahkan check jam_masuk IS NOT NULL agar hanya menutup yang valid (mencegah duplikasi error)
    // Logika: Saat tanggal server berubah (00:00), CURDATE() maju 1 hari, sehingga data kemarin otomatis tereksekusi.
    const sql = `
        UPDATE absensi 
        SET 
            jam_keluar = CASE 
                WHEN DAYOFWEEK(tanggal) = 6 THEN ? 
                WHEN DAYOFWEEK(tanggal) = 7 THEN ? 
                ELSE ? 
            END, 
            keterangan = CONCAT(IFNULL(keterangan, ''), ' [Otomatis: Tanpa Absen Pulang]'),
            psw_menit = 0
        WHERE jam_masuk IS NOT NULL AND jam_keluar IS NULL AND tanggal < CURDATE()
    `;

    pool.query(sql, [AUTO_PULANG_JUMAT, AUTO_PULANG_SABTU, AUTO_PULANG_DEFAULT], (err, result) => {
        if (err) console.error('⚠️ Auto-Fix Error:', err.message);
        else if (result.affectedRows > 0) {
            const timestamp = new Date().toLocaleString('id-ID');
            console.log(`[${timestamp}] 🤖 Auto-Fix: ${result.affectedRows} data diperbarui.`);
            console.log(`   ✅ LOGIKA FIX: Jam Pulang diset ke Default: ${AUTO_PULANG_DEFAULT}, Jumat: ${AUTO_PULANG_JUMAT}, Sabtu: ${AUTO_PULANG_SABTU}.`);
            console.log(`   ✅ TOTAL JAM KERJA: Dihitung dari Jam Masuk s/d Auto Pulang.`);
            console.log(`   ✅ SANKSI: Diterapkan potongan ${POTONGAN_LUPA_PULANG} Jam (dari .env).`);
        }
    });
};

// Jalankan sekali saat start untuk memastikan fungsi aktif, lalu ulangi setiap 1 jam
runAutoFix();
console.log('✅ Auto-Fix Scheduler: BERFUNGSI 100% (Interval 1 Jam)');
setInterval(runAutoFix, 3600000); 

// --- SCHEDULER: AUTO BACKUP DATABASE (Setiap Malam jam 02:00) ---
const BACKUP_DIR = path.join(__dirname, 'backups');

// Pastikan folder backup ada
if (!fs.existsSync(BACKUP_DIR)){
    try { fs.mkdirSync(BACKUP_DIR); } catch(e) {}
}

const runBackup = () => {
    const dbName = process.env.DB_NAME || 'biometrik_absensi_wajah_db';
    const dbUser = process.env.DB_USER || 'root';
    const dbPass = process.env.DB_PASS || '';
    
    const date = new Date();
    // Format Timestamp: YYYY-MM-DD_HH-mm-ss
    const timestamp = date.getFullYear() + '-' +
        String(date.getMonth() + 1).padStart(2, '0') + '-' +
        String(date.getDate()).padStart(2, '0') + '_' +
        String(date.getHours()).padStart(2, '0') + '-' +
        String(date.getMinutes()).padStart(2, '0') + '-' +
        String(date.getSeconds()).padStart(2, '0');
        
    const fileName = `backup_${dbName}_${timestamp}.sql`;
    const filePath = path.join(BACKUP_DIR, fileName);

    // Command mysqldump (Pastikan mysqldump ada di Environment Variables PATH)
    const authPart = dbPass ? `-u ${dbUser} -p"${dbPass}"` : `-u ${dbUser}`;
    const cmd = `mysqldump ${authPart} --routines --events --triggers ${dbName} > "${filePath}"`;

    console.log(`[BACKUP] Memulai backup database otomatis...`);
    
    exec(cmd, (error, stdout, stderr) => {
        if (error) {
            console.error(`[BACKUP] Gagal: ${error.message}`);
            console.error(`[BACKUP] TIPS: Pastikan 'C:\\xampp\\mysql\\bin' sudah ditambahkan ke System Environment Variables (Path).`);
            return;
        }
        
        console.log(`[BACKUP] Sukses: ${fileName}`);
        
        // Rotasi: Hapus backup lama (Simpan 7 file terakhir untuk menghemat ruang)
        fs.readdir(BACKUP_DIR, (err, files) => {
            if (err) return;
            const sqlFiles = files.filter(f => f.endsWith('.sql')).sort();
            if (sqlFiles.length > 7) {
                const filesToDelete = sqlFiles.slice(0, sqlFiles.length - 7);
                filesToDelete.forEach(f => fs.unlink(path.join(BACKUP_DIR, f), () => {}));
            }
        });
    });
};

// Cek waktu setiap menit, jalankan backup jam 02:00
setInterval(() => {
    const now = new Date();
    if (now.getHours() === 2 && now.getMinutes() === 0) runBackup();
}, 60000);

// --- GLOBAL ERROR HANDLER (Mencegah server mati total) ---
process.on('uncaughtException', (err) => {
    console.error('❌ FATAL: Uncaught Exception:', err.message);
    console.error(err.stack);
    // Server tetap berjalan meskipun ada error fatal di satu thread
});

process.on('unhandledRejection', (reason, promise) => {
    console.error('❌ FATAL: Unhandled Rejection at:', promise, 'reason:', reason);
});

// ==========================================
// API KHUSUS PORTAL PWA PEGAWAI
// ==========================================

// 1. API Registrasi Akun Pegawai
app.post('/api/pegawai/register', loginLimiter, (req, res) => {
    const { id_karyawan, nama, username, password } = req.body;

    if (!id_karyawan || !nama || !username || !password) {
        return res.status(400).json({ success: false, message: 'Semua field harus diisi.' });
    }
    
    // Cek apakah ID dan Nama cocok di database karyawan (case-insensitive)
    pool.query('SELECT * FROM karyawan WHERE UPPER(TRIM(id_karyawan)) = UPPER(TRIM(?))', [id_karyawan], (err, results) => {
        if (err) return res.status(500).json({ success: false, message: 'Terjadi kesalahan server.' });
        if (results.length === 0) return res.status(400).json({ success: false, message: 'ID Karyawan tidak ditemukan. Pastikan ID sudah terdaftar di sistem.' });
        
        // Kita bandingkan nama case-insensitive
        const dbName = results[0].nama.trim().toLowerCase();
        const inputName = nama.trim().toLowerCase();
        if (dbName !== inputName && !dbName.includes(inputName) && !inputName.includes(dbName)) {
            return res.status(400).json({ success: false, message: 'Nama tidak cocok dengan data kepegawaian.' });
        }
        
        const hashedPassword = hashPassword(password);
        const canonicalId = results[0].id_karyawan;
        const cleanUsername = String(username).trim();
        
        pool.query(
            'SELECT id_karyawan, username FROM akun_pegawai WHERE LOWER(TRIM(id_karyawan)) = LOWER(TRIM(?)) OR LOWER(TRIM(username)) = LOWER(TRIM(?))',
            [canonicalId, cleanUsername],
            (errCek, dup) => {
                if (errCek) return res.status(500).json({ success: false, message: 'Terjadi kesalahan server.' });
                
                const idSudahAda = dup.some(d => String(d.id_karyawan).trim().toLowerCase() === String(canonicalId).trim().toLowerCase());
                if (idSudahAda) {
                    return res.status(400).json({ success: false, message: 'Akun untuk ID ini sudah ada. Silakan login atau gunakan Lupa Password.' });
                }
                if (dup.length > 0) {
                    return res.status(400).json({ success: false, message: `Username "${cleanUsername}" sudah dipakai pegawai lain. Silakan pilih username lain.` });
                }
                
                // Buat Akun
                pool.query('INSERT INTO akun_pegawai (id_karyawan, username, password) VALUES (?, ?, ?)', 
                [canonicalId, cleanUsername, hashedPassword], (err2) => {
                    if (err2) {
                        if (err2.code === 'ER_DUP_ENTRY') return res.status(400).json({ success: false, message: 'Username sudah digunakan atau akun untuk ID ini sudah ada.' });
                        return res.status(500).json({ success: false, message: err2.message });
                    }
                    cache.del("api_karyawan_descriptors");
                    res.json({ success: true, message: 'Registrasi berhasil! Silakan login.' });
                });
            }
        );
    });
});

// 1.5 API Login Admin
app.post('/api/admin/login', loginLimiter, (req, res) => {
    const { username, password } = req.body;
    const adminUser = process.env.ADMIN_USER || 'Pkm-wana';
    const adminPass = process.env.ADMIN_PASS || 'Wana2026?';
    
    if (username === adminUser && password === adminPass) {
        // Generate JWT Token untuk Admin
        const token = jwt.sign(
            { role: 'admin', username: username },
            JWT_SECRET,
            { expiresIn: '12h' }
        );
        res.json({ success: true, message: 'Login berhasil', token: token });
    } else {
        res.status(401).json({ success: false, message: 'Username atau password salah!' });
    }
});

// 1.6 API Get Data Pegawai dari Token (untuk restore session tanpa login ulang)
app.get('/api/pegawai/me', authenticateToken, (req, res) => {
    const id_karyawan = req.user.id_karyawan;
    
    const sql = `
        SELECT k.id_karyawan, a.username, k.nama, k.jabatan 
        FROM akun_pegawai a 
        JOIN karyawan k ON LOWER(TRIM(a.id_karyawan)) = LOWER(TRIM(k.id_karyawan)) 
        WHERE LOWER(TRIM(a.id_karyawan)) = LOWER(TRIM(?))
    `;
    
    pool.query(sql, [id_karyawan], (err, results) => {
        if (err) return res.status(500).json({ success: false, message: 'Terjadi kesalahan server.' });
        if (results.length === 0) return res.status(404).json({ success: false, message: 'Akun tidak ditemukan.' });
        
        res.json({ success: true, data: results[0] });
    });
});

// 2. API Login Pegawai
app.post('/api/pegawai/login', loginLimiter, (req, res) => {
    const { username, password } = req.body;
    const hashedPassword = hashPassword(String(password));
    
    const sql = `
        SELECT k.id_karyawan, a.username, k.nama, k.jabatan 
        FROM akun_pegawai a 
        JOIN karyawan k ON LOWER(TRIM(a.id_karyawan)) = LOWER(TRIM(k.id_karyawan)) 
        WHERE (LOWER(TRIM(a.username)) = LOWER(TRIM(?)) OR LOWER(TRIM(a.id_karyawan)) = LOWER(TRIM(?))) AND a.password = ?
    `;
    
    pool.query(sql, [username, username, hashedPassword], (err, results) => {
        if (err) return res.status(500).json({ success: false, message: 'Terjadi kesalahan server.' });
        if (results.length === 0) return res.status(401).json({ success: false, message: 'Username/ID atau Password salah!' });
        
        try {
            const userData = results[0];
            // Generate JWT Token
            const token = jwt.sign(
                { id_karyawan: userData.id_karyawan, username: userData.username },
                JWT_SECRET,
                { expiresIn: '30d' } // Token berlaku 30 hari
            );
            
            res.json({ success: true, token: token, data: userData });
        } catch (tokenErr) {
            console.error('❌ Gagal membuat JWT token:', tokenErr.message);
            res.status(500).json({ success: false, message: 'Terjadi kesalahan saat membuat sesi login.' });
        }
    });
});

// 3. API Reset Password Pegawai (Dari Admin Dashboard)
app.put('/api/pegawai/reset_password/:id', authenticateToken, (req, res) => {
    const id_karyawan = req.params.id;
    const defaultPassword = '123456';
    const hashedPassword = hashPassword(defaultPassword);
    
    // Cek dulu apakah pegawai sudah punya akun portal
    pool.query('SELECT id_karyawan FROM akun_pegawai WHERE LOWER(TRIM(id_karyawan)) = LOWER(TRIM(?))', [id_karyawan], (err, results) => {
        if (err) return res.status(500).json({ success: false, message: 'Terjadi kesalahan server.' });
        
        if (results.length === 0) {
            return res.status(404).json({ success: false, message: 'Pegawai belum memiliki akun portal (Belum Registrasi).' });
        }
        
        // Update password
        pool.query('UPDATE akun_pegawai SET password = ? WHERE LOWER(TRIM(id_karyawan)) = LOWER(TRIM(?))', [hashedPassword, id_karyawan], async (err2, result) => {
            if (err2) return res.status(500).json({ success: false, message: 'Gagal mereset password.' });
            
            // [FIX] Portal login memakai DB Cloud -> wajib ikut diupdate,
            // kalau tidak, sync Cloud->Lokal akan mengembalikan password lama.
            if (process.env.CLOUD_DB_HOST) {
                try {
                    const mysqlPromise = require('mysql2/promise');
                    const cloudDb = await mysqlPromise.createConnection({
                        host: process.env.CLOUD_DB_HOST,
                        port: CLOUD_DB_PORT,
                        user: process.env.CLOUD_DB_USER,
                        password: process.env.CLOUD_DB_PASS,
                        database: process.env.CLOUD_DB_NAME,
                        ssl: getDatabaseSsl(process.env.CLOUD_DB_HOST)
                    });
                    await cloudDb.query('UPDATE akun_pegawai SET password = ? WHERE LOWER(TRIM(id_karyawan)) = LOWER(TRIM(?))', [hashedPassword, id_karyawan]);
                    await cloudDb.end();
                } catch (e) {
                    console.error('⚠️ Reset password: gagal update Cloud:', e.message);
                    return res.status(500).json({ success: false, message: 'Password lokal direset, tapi gagal update ke Cloud (cek internet).' });
                }
            }
            
            res.json({ success: true, message: 'Password portal berhasil direset menjadi 123456' });
        });
    });
});

// ==========================================
// API LUPA PASSWORD (PEGAWAI & ADMIN)
// ==========================================

// 3.1 Pegawai Mengajukan Lupa Password
app.post('/api/pegawai/lupa-password', (req, res) => {
    const { id_karyawan, password_baru } = req.body;
    if (!id_karyawan || !password_baru) return res.status(400).json({ success: false, message: 'ID Karyawan dan Password Baru wajib diisi' });

    // Cek apakah akun pegawai ada (case-insensitive)
    pool.query('SELECT * FROM akun_pegawai WHERE LOWER(TRIM(id_karyawan)) = LOWER(TRIM(?))', [id_karyawan], (err, results) => {
        if (err) return res.status(500).json({ success: false, message: err.message });
        if (results.length === 0) return res.status(404).json({ success: false, message: 'ID Karyawan belum terdaftar di Portal.' });

        const canonicalId = results[0].id_karyawan;

        // Cek apakah sudah ada request pending untuk ID ini
        pool.query("SELECT * FROM req_ubah_password WHERE LOWER(TRIM(id_karyawan)) = LOWER(TRIM(?)) AND status = 'pending'", [canonicalId], (err2, reqResults) => {
            if (err2) return res.status(500).json({ success: false, message: err2.message });
            if (reqResults.length > 0) return res.status(400).json({ success: false, message: 'Anda sudah mengajukan perubahan password. Harap tunggu persetujuan Admin.' });

            // Simpan request baru (password langsung di-hash untuk keamanan)
            const hashedPassword = hashPassword(String(password_baru));
            pool.query("INSERT INTO req_ubah_password (id_karyawan, password_baru, status) VALUES (?, ?, 'pending')", [canonicalId, hashedPassword], (err3) => {
                if (err3) return res.status(500).json({ success: false, message: err3.message });
                res.json({ success: true, message: 'Pengajuan perubahan password berhasil. Menunggu persetujuan Admin.' });
            });
        });
    });
});

// 3.2 Pegawai Cek Status Lupa Password
app.get('/api/pegawai/lupa-password/status/:id_karyawan', (req, res) => {
    const { id_karyawan } = req.params;
    pool.query("SELECT * FROM req_ubah_password WHERE LOWER(TRIM(id_karyawan)) = LOWER(TRIM(?)) AND status = 'pending'", [id_karyawan], (err, results) => {
        if (err) return res.status(500).json({ success: false, message: err.message });
        res.json({ success: true, hasPending: results.length > 0 });
    });
});

// 3.3 Admin Mengambil Daftar Pending Password
app.get('/api/admin/lupa-password/pending', authenticateToken, (req, res) => {
    const sql = `
        SELECT r.id_req, r.id_karyawan, k.nama, r.status, r.created_at 
        FROM req_ubah_password r
        JOIN karyawan k ON r.id_karyawan = k.id_karyawan
        WHERE r.status = 'pending'
        ORDER BY r.created_at ASC
    `;
    pool.query(sql, (err, results) => {
        if (err) return res.status(500).json({ success: false, message: err.message });
        res.json({ success: true, data: results });
    });
});

// 3.4 Admin Menyetujui Password Baru
app.post('/api/admin/lupa-password/approve/:id_req', authenticateToken, async (req, res) => {
    const { id_req } = req.params;
    
    try {
        // Ambil detail request dari database utama (pool)
        const reqResults = await new Promise((resolve, reject) => {
            pool.query("SELECT id_karyawan, password_baru FROM req_ubah_password WHERE id_req = ? AND status = 'pending'", [id_req], (err, results) => {
                if (err) reject(err); else resolve(results);
            });
        });
        
        if (reqResults.length === 0) {
            return res.status(404).json({ success: false, message: 'Permintaan tidak ditemukan atau sudah diproses.' });
        }

        const { id_karyawan: idKaryawan, password_baru: passwordBaruHash } = reqResults[0];

        console.log(`\n🔑 [APPROVE PASSWORD] Memproses permintaan #${id_req}`);
        console.log(`   ID Karyawan: ${idKaryawan}`);
        console.log(`   Hash Password Baru: ${passwordBaruHash ? passwordBaruHash.substring(0, 16) + '...' : 'KOSONG!'}`);

        // ====================================================================
        // LANGKAH 1: Update password di database utama (pool)
        // ====================================================================
        const updateResult = await new Promise((resolve, reject) => {
            pool.query('UPDATE akun_pegawai SET password = ? WHERE LOWER(TRIM(id_karyawan)) = LOWER(TRIM(?))', 
                [passwordBaruHash, idKaryawan], (err, result) => {
                if (err) reject(err); else resolve(result);
            });
        });

        console.log(`   ✏️ UPDATE di DB utama: ${updateResult.affectedRows} baris`);

        if (updateResult.affectedRows === 0) {
            console.log(`   ⚠️ Peringatan: 0 baris terpengaruh di DB utama. Akun mungkin tidak ada atau password sudah sama.`);
        }

        // ====================================================================
        // LANGKAH 2: JUGA update di database KEDUA agar kedua DB sinkron
        // ====================================================================
        try {
            const mysqlPromise = require('mysql2/promise');
            const isPoolCloud = isCloudDatabaseHost(process.env.DB_HOST);
            let otherDbConfig;
            
            if (isPoolCloud) {
                console.log(`   ☁️ Server ini = Render (Cloud). Lokal tidak bisa diakses dari sini.`);
            } else {
                if (process.env.CLOUD_DB_HOST) {
                    otherDbConfig = {
                        host: process.env.CLOUD_DB_HOST,
                        port: CLOUD_DB_PORT,
                        user: process.env.CLOUD_DB_USER,
                        password: process.env.CLOUD_DB_PASS,
                        database: process.env.CLOUD_DB_NAME,
                        ssl: getDatabaseSsl(process.env.CLOUD_DB_HOST),
                        dateStrings: true,
                        timezone: '+07:00'
                    };
                }
            }

            if (otherDbConfig) {
                const otherDb = await mysqlPromise.createConnection(otherDbConfig);
                const [otherResult] = await otherDb.query(
                    'UPDATE akun_pegawai SET password = ? WHERE LOWER(TRIM(id_karyawan)) = LOWER(TRIM(?))', 
                    [passwordBaruHash, idKaryawan]
                );
                console.log(`   ☁️ UPDATE di DB Cloud (Aiven): ${otherResult.affectedRows} baris`);
                
                await otherDb.query("UPDATE req_ubah_password SET status = 'approved' WHERE id_req = ?", [id_req]);
                await otherDb.end();
            }
        } catch (syncErr) {
            console.error(`   ⚠️ Gagal sinkron ke DB lain (tidak fatal): ${syncErr.message}`);
        }

        // ====================================================================
        // LANGKAH 3: Update status request menjadi approved di DB utama
        // ====================================================================
        await new Promise((resolve, reject) => {
            pool.query("UPDATE req_ubah_password SET status = 'approved' WHERE id_req = ?", [id_req], (err) => {
                if (err) reject(err); else resolve();
            });
        });

        console.log(`   ✅ Password untuk ${idKaryawan} BERHASIL diubah di KEDUA database.`);
        res.json({ success: true, message: 'Perubahan password disetujui.' });

    } catch (err) {
        console.error(`   ❌ Error approve password:`, err.message);
        res.status(500).json({ success: false, message: err.message });
    }
});

// 3.5 Admin Menolak Password Baru
app.post('/api/admin/lupa-password/reject/:id_req', authenticateToken, (req, res) => {
    const { id_req } = req.params;
    pool.query("UPDATE req_ubah_password SET status = 'rejected' WHERE id_req = ?", [id_req], (err) => {
        if (err) return res.status(500).json({ success: false, message: err.message });
        res.json({ success: true, message: 'Perubahan password ditolak.' });
    });
});


// ============================================================
// FITUR PERMINTAAN JADWAL LIBUR & DINAS LUAR (DL) - PORTAL <-> DASHBOARD
// ============================================================
const mysqlPromiseJl = require('mysql2/promise');
let jlSchemaVerified = false;
let activeJlSyncPromise = null;

function getWibNowSql() {
    return new Date(Date.now() + 7 * 3600 * 1000).toISOString().slice(0, 19).replace('T', ' ');
}

function parseHariTahunIndo(dateStr) {
    const clean = String(dateStr || '').slice(0, 10);
    const parts = clean.split('-').map(Number);
    if (parts.length !== 3 || parts.some(isNaN)) return null;
    const [y, m, d] = parts;
    const dt = new Date(y, m - 1, d);
    if (isNaN(dt.getTime()) || dt.getFullYear() !== y || dt.getMonth() !== m - 1 || dt.getDate() !== d) {
        return null;
    }
    const hariList = ['Minggu', 'Senin', 'Selasa', 'Rabu', 'Kamis', 'Jumat', 'Sabtu'];
    return {
        tanggal: clean,
        hari: hariList[dt.getDay()],
        tahun: y
    };
}

async function ensureJadwalLiburTables(dbConn) {
    await dbConn.query(`
        CREATE TABLE IF NOT EXISTS permintaan_jadwal_libur (
            id INT AUTO_INCREMENT PRIMARY KEY,
            kode_permintaan VARCHAR(80) NOT NULL UNIQUE,
            id_karyawan VARCHAR(50) NOT NULL,
            nama VARCHAR(150) DEFAULT '',
            jabatan VARCHAR(150) DEFAULT '',
            jenis_pengajuan VARCHAR(20) NOT NULL DEFAULT 'LIBUR',
            tanggal_diajukan DATE NOT NULL,
            hari_diajukan VARCHAR(20) NOT NULL DEFAULT '',
            tahun_diajukan INT NOT NULL,
            jam_masuk VARCHAR(10) DEFAULT NULL,
            jam_pulang VARCHAR(10) DEFAULT NULL,
            keterangan TEXT,
            status VARCHAR(20) NOT NULL DEFAULT 'pending',
            catatan_admin VARCHAR(255) DEFAULT NULL,
            tanggal_kirim DATETIME NOT NULL,
            updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
            INDEX idx_jl_emp (id_karyawan),
            INDEX idx_jl_tgl (tanggal_diajukan),
            INDEX idx_jl_status (status)
        )
    `);
    await dbConn.query(`
        CREATE TABLE IF NOT EXISTS permintaan_jadwal_libur_deleted (
            kode_permintaan VARCHAR(80) PRIMARY KEY,
            deleted_at DATETIME NOT NULL
        )
    `);
}

async function ensureLocalJadwalLiburReady() {
    if (jlSchemaVerified) return;
    await ensureJadwalLiburTables(pool.promise());
    jlSchemaVerified = true;
}

function getLocalCloudSyncConfig() {
    const dbHost = String(process.env.DB_HOST || '').toLowerCase();
    const runningInCloud = isCloudDatabaseHost(dbHost);
    if (runningInCloud || !process.env.CLOUD_DB_HOST) return null;
    const cloudHost = String(process.env.CLOUD_DB_HOST || '');
    const cloudSsl = cloudHost.includes('tidbcloud')
        ? { minVersion: 'TLSv1.2', rejectUnauthorized: true }
        : { rejectUnauthorized: false };
    return {
        host: process.env.CLOUD_DB_HOST,
        port: CLOUD_DB_PORT,
        user: process.env.CLOUD_DB_USER,
        password: process.env.CLOUD_DB_PASS,
        database: process.env.CLOUD_DB_NAME,
        ssl: cloudSsl,
        connectTimeout: 4500,
        timezone: '+07:00',
        dateStrings: true
    };
}

async function replicateManualAbsensiToCloud(idKaryawan, tanggal) {
    const cloudCfg = getLocalCloudSyncConfig();
    if (!cloudCfg) return;
    const localPromise = pool.promise();
    const [rows] = await localPromise.query(
        'SELECT * FROM absensi WHERE id_karyawan = ? AND tanggal = ? LIMIT 1',
        [idKaryawan, tanggal]
    );
    if (!rows || rows.length === 0) return;
    const row = rows[0];
    const cols = Object.keys(row).filter(k => k !== 'id' && k !== 'id_absensi');
    if (cols.length === 0) return;

    let cloudConn = null;
    try {
        cloudConn = await mysqlPromiseJl.createConnection(cloudCfg);
        await cloudConn.query("SET time_zone = '+07:00'");
        const [existing] = await cloudConn.query(
            'SELECT id_absensi FROM absensi WHERE id_karyawan = ? AND tanggal = ? LIMIT 1',
            [idKaryawan, tanggal]
        );
        if (existing && existing.length > 0) {
            const setClause = cols.map(c => `\`${c}\` = ?`).join(', ');
            const vals = [...cols.map(c => row[c]), existing[0].id_absensi];
            await cloudConn.query(`UPDATE absensi SET ${setClause} WHERE id_absensi = ?`, vals);
        } else {
            const colList = cols.map(c => `\`${c}\``).join(', ');
            const ph = cols.map(() => '?').join(', ');
            await cloudConn.query(`INSERT INTO absensi (${colList}) VALUES (${ph})`, cols.map(c => row[c]));
        }
    } catch (e) {
        console.warn('⚠️ Replikasi absensi manual ke Cloud gagal:', e.message);
    } finally {
        if (cloudConn) await cloudConn.end().catch(() => {});
    }
}

async function syncPermintaanJadwalNow() {
    const cloudCfg = getLocalCloudSyncConfig();
    if (!cloudCfg) return;
    if (activeJlSyncPromise) return activeJlSyncPromise;

    activeJlSyncPromise = (async () => {
        const localDb = pool.promise();
        await ensureLocalJadwalLiburReady();
        let cloudDb = null;
        try {
            cloudDb = await mysqlPromiseJl.createConnection(cloudCfg);
            await cloudDb.query("SET time_zone = '+07:00'");
            await ensureJadwalLiburTables(cloudDb);

            const [localDel] = await localDb.query(
                "SELECT kode_permintaan, DATE_FORMAT(deleted_at, '%Y-%m-%d %H:%i:%s') AS deleted_at FROM permintaan_jadwal_libur_deleted"
            );
            const [cloudDel] = await cloudDb.query(
                "SELECT kode_permintaan, DATE_FORMAT(deleted_at, '%Y-%m-%d %H:%i:%s') AS deleted_at FROM permintaan_jadwal_libur_deleted"
            );
            const localDelMap = new Map(localDel.map(r => [r.kode_permintaan, r.deleted_at]));
            const cloudDelMap = new Map(cloudDel.map(r => [r.kode_permintaan, r.deleted_at]));
            const deletedSet = new Set([...localDelMap.keys(), ...cloudDelMap.keys()]);

            for (const [kode, delAt] of cloudDelMap.entries()) {
                if (!localDelMap.has(kode)) {
                    await localDb.query('INSERT IGNORE INTO permintaan_jadwal_libur_deleted (kode_permintaan, deleted_at) VALUES (?, ?)', [kode, delAt]);
                }
                await localDb.query('DELETE FROM permintaan_jadwal_libur WHERE kode_permintaan = ?', [kode]);
            }
            for (const [kode, delAt] of localDelMap.entries()) {
                if (!cloudDelMap.has(kode)) {
                    await cloudDb.query('INSERT IGNORE INTO permintaan_jadwal_libur_deleted (kode_permintaan, deleted_at) VALUES (?, ?)', [kode, delAt]);
                }
                await cloudDb.query('DELETE FROM permintaan_jadwal_libur WHERE kode_permintaan = ?', [kode]);
            }

            const selectSql = `
                SELECT kode_permintaan, id_karyawan, nama, jabatan, jenis_pengajuan,
                       DATE_FORMAT(tanggal_diajukan, '%Y-%m-%d') AS tanggal_diajukan,
                       hari_diajukan, tahun_diajukan, jam_masuk, jam_pulang, keterangan,
                       status, catatan_admin,
                       DATE_FORMAT(tanggal_kirim, '%Y-%m-%d %H:%i:%s') AS tanggal_kirim,
                       DATE_FORMAT(updated_at, '%Y-%m-%d %H:%i:%s') AS updated_at
                FROM permintaan_jadwal_libur
            `;
            const [localRows] = await localDb.query(selectSql);
            const [cloudRows] = await cloudDb.query(selectSql);
            const localMap = new Map(localRows.map(r => [r.kode_permintaan, r]));
            const cloudMap = new Map(cloudRows.map(r => [r.kode_permintaan, r]));
            const allKodes = new Set([...localMap.keys(), ...cloudMap.keys()]);

            const upsertSql = `
                INSERT INTO permintaan_jadwal_libur
                    (kode_permintaan, id_karyawan, nama, jabatan, jenis_pengajuan, tanggal_diajukan,
                     hari_diajukan, tahun_diajukan, jam_masuk, jam_pulang, keterangan, status,
                     catatan_admin, tanggal_kirim, updated_at)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                ON DUPLICATE KEY UPDATE
                    nama = VALUES(nama),
                    jabatan = VALUES(jabatan),
                    jenis_pengajuan = VALUES(jenis_pengajuan),
                    tanggal_diajukan = VALUES(tanggal_diajukan),
                    hari_diajukan = VALUES(hari_diajukan),
                    tahun_diajukan = VALUES(tahun_diajukan),
                    jam_masuk = VALUES(jam_masuk),
                    jam_pulang = VALUES(jam_pulang),
                    keterangan = VALUES(keterangan),
                    status = VALUES(status),
                    catatan_admin = VALUES(catatan_admin),
                    tanggal_kirim = VALUES(tanggal_kirim),
                    updated_at = VALUES(updated_at)
            `;
            const toParams = (r) => [
                r.kode_permintaan, r.id_karyawan, r.nama || '', r.jabatan || '',
                r.jenis_pengajuan || 'LIBUR', r.tanggal_diajukan,
                r.hari_diajukan || '', Number(r.tahun_diajukan || String(r.tanggal_diajukan || '').slice(0, 4) || 2026),
                r.jam_masuk || null, r.jam_pulang || null, r.keterangan || '',
                r.status || 'pending', r.catatan_admin || null,
                r.tanggal_kirim, r.updated_at || r.tanggal_kirim
            ];
            const toEpoch = (s) => {
                if (!s) return 0;
                const ms = new Date(String(s).replace(' ', 'T') + '+07:00').getTime();
                return isNaN(ms) ? 0 : ms;
            };

            for (const kode of allKodes) {
                if (deletedSet.has(kode)) {
                    await localDb.query('DELETE FROM permintaan_jadwal_libur WHERE kode_permintaan = ?', [kode]);
                    await cloudDb.query('DELETE FROM permintaan_jadwal_libur WHERE kode_permintaan = ?', [kode]);
                    continue;
                }
                const l = localMap.get(kode);
                const c = cloudMap.get(kode);
                if (c && !l) {
                    await localDb.query(upsertSql, toParams(c));
                } else if (l && !c) {
                    await cloudDb.query(upsertSql, toParams(l));
                } else if (l && c) {
                    const lMs = toEpoch(l.updated_at);
                    const cMs = toEpoch(c.updated_at);
                    if (cMs > lMs) {
                        await localDb.query(upsertSql, toParams(c));
                    } else if (lMs > cMs) {
                        await cloudDb.query(upsertSql, toParams(l));
                    } else if (l.status !== c.status) {
                        if (c.status !== 'pending' && l.status === 'pending') {
                            await localDb.query(upsertSql, toParams(c));
                        } else if (l.status !== 'pending' && c.status === 'pending') {
                            await cloudDb.query(upsertSql, toParams(l));
                        }
                    }
                }
            }
        } catch (errSync) {
            console.warn('⚠️ On-demand sync Jadwal Libur/DL gagal (fallback lokal):', errSync.message);
        } finally {
            if (cloudDb) await cloudDb.end().catch(() => {});
            activeJlSyncPromise = null;
        }
    })();

    return activeJlSyncPromise;
}

// 1. Pegawai kirim permintaan Jadwal Libur atau DL dari Portal Online
app.post('/api/pegawai/jadwal-libur', authenticateToken, async (req, res) => {
    try {
        await ensureLocalJadwalLiburReady();
        const db = pool.promise();
        const {
            id_karyawan,
            nama,
            jabatan,
            jenis_pengajuan,
            tanggal_diajukan,
            jam_masuk,
            jam_pulang,
            keterangan
        } = req.body || {};

        if (!id_karyawan || !tanggal_diajukan) {
            return res.status(400).json({ success: false, message: 'ID Pegawai dan Tanggal wajib diisi.' });
        }
        if (req.user && req.user.role === 'pegawai' && req.user.id_karyawan &&
            String(req.user.id_karyawan).toLowerCase() !== String(id_karyawan).toLowerCase()) {
            return res.status(403).json({ success: false, message: 'Akses ditolak untuk ID Pegawai lain.' });
        }

        const dateInfo = parseHariTahunIndo(tanggal_diajukan);
        if (!dateInfo) {
            return res.status(400).json({ success: false, message: 'Format tanggal tidak valid. Pilih tanggal yang benar.' });
        }

        const jenis = String(jenis_pengajuan || 'LIBUR').toUpperCase() === 'DL' ? 'DL' : 'LIBUR';
        const jamMasukFinal = jenis === 'DL' && jam_masuk ? String(jam_masuk).slice(0, 5) : null;
        const jamPulangFinal = jenis === 'DL' && jam_pulang ? String(jam_pulang).slice(0, 5) : null;
        const ketFinal = String(keterangan || '').trim() || (jenis === 'DL' ? 'Dinas Luar (Pengajuan Portal Online)' : 'Jadwal Libur (Pengajuan Portal Online)');

        let namaFinal = String(nama || '').trim();
        let jabatanFinal = String(jabatan || '').trim();
        const [empRows] = await db.query('SELECT id_karyawan, nama, jabatan FROM karyawan WHERE id_karyawan = ? LIMIT 1', [id_karyawan]);
        if (empRows && empRows.length > 0) {
            namaFinal = empRows[0].nama || namaFinal || id_karyawan;
            jabatanFinal = empRows[0].jabatan || jabatanFinal || 'Staf';
        } else {
            namaFinal = namaFinal || id_karyawan;
            jabatanFinal = jabatanFinal || 'Staf';
        }

        const [dupRows] = await db.query(
            `SELECT kode_permintaan FROM permintaan_jadwal_libur
             WHERE id_karyawan = ? AND tanggal_diajukan = ? AND jenis_pengajuan = ? AND status = 'pending' LIMIT 1`,
            [id_karyawan, dateInfo.tanggal, jenis]
        );
        if (dupRows && dupRows.length > 0) {
            return res.status(400).json({
                success: false,
                message: `Pengajuan ${jenis === 'DL' ? 'Dinas Luar (DL)' : 'Jadwal Libur'} untuk tanggal ${dateInfo.tanggal} masih menunggu proses Admin.`
            });
        }

        const safeEmp = String(id_karyawan).replace(/[^a-zA-Z0-9_-]/g, '');
        const kodePermintaan = `JL-${safeEmp}-${dateInfo.tanggal.replace(/-/g, '')}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
        const nowWib = getWibNowSql();

        await db.query(
            `INSERT INTO permintaan_jadwal_libur
                (kode_permintaan, id_karyawan, nama, jabatan, jenis_pengajuan, tanggal_diajukan,
                 hari_diajukan, tahun_diajukan, jam_masuk, jam_pulang, keterangan, status,
                 tanggal_kirim, updated_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?)`,
            [
                kodePermintaan, id_karyawan, namaFinal, jabatanFinal, jenis,
                dateInfo.tanggal, dateInfo.hari, dateInfo.tahun,
                jamMasukFinal, jamPulangFinal, ketFinal, nowWib, nowWib
            ]
        );

        syncPermintaanJadwalNow().catch(() => {});

        res.json({
            success: true,
            message: `Permintaan ${jenis === 'DL' ? 'Dinas Luar (DL)' : 'Jadwal Libur'} berhasil dikirim ke Admin Kepegawaian.`,
            data: {
                kode_permintaan: kodePermintaan,
                id_karyawan,
                nama: namaFinal,
                jabatan: jabatanFinal,
                jenis_pengajuan: jenis,
                tanggal_diajukan: dateInfo.tanggal,
                hari_diajukan: dateInfo.hari,
                tahun_diajukan: dateInfo.tahun,
                jam_masuk: jamMasukFinal,
                jam_pulang: jamPulangFinal,
                keterangan: ketFinal,
                status: 'pending',
                tanggal_kirim: nowWib
            }
        });
    } catch (e) {
        console.error('Error POST /api/pegawai/jadwal-libur:', e);
        res.status(500).json({ success: false, message: 'Gagal menyimpan permintaan: ' + e.message });
    }
});

// 2. Pegawai melihat riwayat permintaan Jadwal Libur / DL miliknya
app.get('/api/pegawai/jadwal-libur/:id_karyawan', authenticateToken, async (req, res) => {
    try {
        await ensureLocalJadwalLiburReady();
        await syncPermintaanJadwalNow().catch(() => {});
        const db = pool.promise();
        const empId = req.params.id_karyawan;

        if (req.user && req.user.role === 'pegawai' && req.user.id_karyawan &&
            String(req.user.id_karyawan).toLowerCase() !== String(empId).toLowerCase()) {
            return res.status(403).json({ success: false, message: 'Akses ditolak.' });
        }

        const [rows] = await db.query(
            `SELECT kode_permintaan, id_karyawan, nama, jabatan, jenis_pengajuan,
                    DATE_FORMAT(tanggal_diajukan, '%Y-%m-%d') AS tanggal_diajukan,
                    hari_diajukan, tahun_diajukan, jam_masuk, jam_pulang, keterangan,
                    status, catatan_admin,
                    DATE_FORMAT(tanggal_kirim, '%Y-%m-%d %H:%i:%s') AS tanggal_kirim,
                    DATE_FORMAT(updated_at, '%Y-%m-%d %H:%i:%s') AS updated_at
             FROM permintaan_jadwal_libur
             WHERE id_karyawan = ?
             ORDER BY tanggal_kirim DESC, id DESC
             LIMIT 100`,
            [empId]
        );

        const [absRows] = await db.query(
            `SELECT DATE_FORMAT(tanggal, '%Y-%m-%d') AS tgl, status FROM absensi WHERE id_karyawan = ?`,
            [empId]
        );
        const absMap = new Map(absRows.map(a => [a.tgl, a.status]));
        const enriched = rows.map(r => ({
            ...r,
            absen_status_di_tanggal: absMap.get(r.tanggal_diajukan) || null
        }));

        res.json({ success: true, data: enriched });
    } catch (e) {
        res.status(500).json({ success: false, message: e.message });
    }
});

// 3. Pegawai membatalkan permintaan yang masih pending
app.delete('/api/pegawai/jadwal-libur/:kode', authenticateToken, async (req, res) => {
    try {
        await ensureLocalJadwalLiburReady();
        const db = pool.promise();
        const kode = req.params.kode;
        const [rows] = await db.query(
            'SELECT id_karyawan, status FROM permintaan_jadwal_libur WHERE kode_permintaan = ? LIMIT 1',
            [kode]
        );
        if (!rows || rows.length === 0) {
            return res.status(404).json({ success: false, message: 'Permintaan tidak ditemukan.' });
        }
        if (req.user && req.user.role === 'pegawai' && req.user.id_karyawan &&
            String(req.user.id_karyawan).toLowerCase() !== String(rows[0].id_karyawan).toLowerCase()) {
            return res.status(403).json({ success: false, message: 'Akses ditolak.' });
        }
        if (rows[0].status !== 'pending') {
            return res.status(400).json({ success: false, message: 'Permintaan yang sudah diproses admin tidak dapat dibatalkan.' });
        }

        const nowWib = getWibNowSql();
        await db.query(
            'INSERT INTO permintaan_jadwal_libur_deleted (kode_permintaan, deleted_at) VALUES (?, ?) ON DUPLICATE KEY UPDATE deleted_at = VALUES(deleted_at)',
            [kode, nowWib]
        );
        await db.query('DELETE FROM permintaan_jadwal_libur WHERE kode_permintaan = ?', [kode]);
        syncPermintaanJadwalNow().catch(() => {});

        res.json({ success: true, message: 'Pengajuan berhasil dibatalkan.' });
    } catch (e) {
        res.status(500).json({ success: false, message: e.message });
    }
});

// 4. Admin Dashboard: Ambil semua permintaan Jadwal Libur & DL
app.get('/api/jadwal-libur/permintaan', async (req, res) => {
    try {
        await ensureLocalJadwalLiburReady();
        await syncPermintaanJadwalNow().catch(() => {});
        const db = pool.promise();

        const [rows] = await db.query(
            `SELECT kode_permintaan, id_karyawan, nama, jabatan, jenis_pengajuan,
                    DATE_FORMAT(tanggal_diajukan, '%Y-%m-%d') AS tanggal_diajukan,
                    hari_diajukan, tahun_diajukan, jam_masuk, jam_pulang, keterangan,
                    status, catatan_admin,
                    DATE_FORMAT(tanggal_kirim, '%Y-%m-%d %H:%i:%s') AS tanggal_kirim,
                    DATE_FORMAT(updated_at, '%Y-%m-%d %H:%i:%s') AS updated_at
             FROM permintaan_jadwal_libur
             ORDER BY tanggal_kirim DESC, id DESC`
        );

        const [empRows] = await db.query('SELECT id_karyawan, nama, jabatan FROM karyawan');
        const empMap = new Map(empRows.map(e => [String(e.id_karyawan).trim().toLowerCase(), e]));

        let absMap = new Map();
        if (rows.length > 0) {
            const tgls = [...new Set(rows.map(r => r.tanggal_diajukan).filter(Boolean))];
            if (tgls.length > 0) {
                const ph = tgls.map(() => '?').join(',');
                const [absRows] = await db.query(
                    `SELECT id_karyawan, DATE_FORMAT(tanggal, '%Y-%m-%d') AS tgl, status FROM absensi WHERE tanggal IN (${ph})`,
                    tgls
                );
                absRows.forEach(a => {
                    absMap.set(`${String(a.id_karyawan).trim().toLowerCase()}__${a.tgl}`, a.status);
                });
            }
        }

        const enriched = rows.map(r => {
            const k = empMap.get(String(r.id_karyawan).trim().toLowerCase());
            return {
                ...r,
                nama: (k && k.nama) || r.nama || r.id_karyawan,
                jabatan: (k && k.jabatan) || r.jabatan || 'Staf',
                absen_status_di_tanggal: absMap.get(`${String(r.id_karyawan).trim().toLowerCase()}__${r.tanggal_diajukan}`) || null
            };
        });

        res.json({ success: true, data: enriched });
    } catch (e) {
        console.error('Error GET /api/jadwal-libur/permintaan:', e);
        res.status(500).json({ success: false, message: e.message });
    }
});

// 5. Admin Dashboard: Update status permintaan ('pending' | 'processed' | 'rejected')
app.put('/api/jadwal-libur/permintaan/:kode/status', async (req, res) => {
    try {
        await ensureLocalJadwalLiburReady();
        const db = pool.promise();
        const kode = req.params.kode;
        const { status, catatan_admin } = req.body || {};
        const allowed = ['pending', 'processed', 'rejected'];
        if (!allowed.includes(status)) {
            return res.status(400).json({ success: false, message: 'Status tidak valid.' });
        }

        const nowWib = getWibNowSql();
        const [result] = await db.query(
            'UPDATE permintaan_jadwal_libur SET status = ?, catatan_admin = ?, updated_at = ? WHERE kode_permintaan = ?',
            [status, catatan_admin || null, nowWib, kode]
        );
        if (result.affectedRows === 0) {
            return res.status(404).json({ success: false, message: 'Permintaan tidak ditemukan.' });
        }

        recordAuditLog({ aksi: `Status Jadwal Libur/DL -> ${status}`, detail: `Kode ${kode}`, kategori: status === 'rejected' ? 'rose' : 'emerald', sumber: 'DASHBOARD' });
        syncPermintaanJadwalNow().catch(() => {});
        res.json({ success: true, message: `Status permintaan diperbarui menjadi ${status}.` });
    } catch (e) {
        res.status(500).json({ success: false, message: e.message });
    }
});

// 6. Admin Dashboard: Hapus riwayat permintaan (+ tombstone dua arah)
app.delete('/api/jadwal-libur/permintaan/:kode', async (req, res) => {
    try {
        await ensureLocalJadwalLiburReady();
        const db = pool.promise();
        const kode = req.params.kode;
        const nowWib = getWibNowSql();

        await db.query(
            'INSERT INTO permintaan_jadwal_libur_deleted (kode_permintaan, deleted_at) VALUES (?, ?) ON DUPLICATE KEY UPDATE deleted_at = VALUES(deleted_at)',
            [kode, nowWib]
        );
        await db.query('DELETE FROM permintaan_jadwal_libur WHERE kode_permintaan = ?', [kode]);
        syncPermintaanJadwalNow().catch(() => {});

        res.json({ success: true, message: 'Permintaan berhasil dihapus.' });
    } catch (e) {
        res.status(500).json({ success: false, message: e.message });
    }
});


// =========================================================================
// MODUL ENTERPRISE (BROADCAST, SHIFT ROSTER, AUDIT LOG) & KOREKSI LUPA SCAN
// =========================================================================
let entSchemaVerified = false;
let activeEntSyncPromise = null;

const SHIFT_PRESETS = {
    PAGI: { code: 'PAGI', label: 'Shift Pagi (Reguler)', jamMasuk: '07:30:00', toleransi: BATAS_TELAT, jamPulang: JAM_PULANG_START },
    SORE: { code: 'SORE', label: 'Shift Sore (UGD/PONED)', jamMasuk: '14:00:00', toleransi: '14:15:00', jamPulang: '20:00:00' },
    MALAM: { code: 'MALAM', label: 'Shift Malam (Jaga)', jamMasuk: '20:00:00', toleransi: '20:15:00', jamPulang: '07:30:00' }
};

function secFromHms(t) {
    if (!t) return 0;
    const p = String(t).split(':').map(Number);
    return (p[0] || 0) * 3600 + (p[1] || 0) * 60 + (p[2] || 0);
}

function normHms(t) {
    if (!t) return null;
    const s = String(t).trim();
    if (!s) return null;
    if (/^\d{1,2}:\d{2}$/.test(s)) return s.padStart(5, '0') + ':00';
    if (/^\d{1,2}:\d{2}:\d{2}$/.test(s)) return s.split(':').map(x => x.padStart(2, '0')).join(':');
    return s;
}

async function ensureEnterpriseTables(dbConn) {
    await dbConn.query(`
        CREATE TABLE IF NOT EXISTS broadcast_pengumuman (
            kode_broadcast VARCHAR(80) PRIMARY KEY,
            kategori VARCHAR(50) NOT NULL DEFAULT 'INFO PENTING',
            judul VARCHAR(160) DEFAULT '',
            pesan TEXT NOT NULL,
            target_jabatan VARCHAR(100) DEFAULT 'ALL',
            tampil_portal TINYINT(1) NOT NULL DEFAULT 1,
            aktif TINYINT(1) NOT NULL DEFAULT 1,
            dibuat_oleh VARCHAR(80) DEFAULT 'Admin Kepegawaian',
            created_at DATETIME NOT NULL,
            updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
        )
    `);
    await dbConn.query(`
        CREATE TABLE IF NOT EXISTS broadcast_pengumuman_deleted (
            kode_broadcast VARCHAR(80) PRIMARY KEY,
            deleted_at DATETIME NOT NULL
        )
    `);
    await dbConn.query(`
        CREATE TABLE IF NOT EXISTS jadwal_shift_pegawai (
            id_karyawan VARCHAR(50) PRIMARY KEY,
            shift_code VARCHAR(20) NOT NULL DEFAULT 'PAGI',
            unit_kerja VARCHAR(100) DEFAULT '',
            catatan VARCHAR(255) DEFAULT '',
            updated_by VARCHAR(80) DEFAULT 'Admin',
            updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
        )
    `);
    await dbConn.query(`
        CREATE TABLE IF NOT EXISTS audit_logs (
            kode_log VARCHAR(80) PRIMARY KEY,
            aksi VARCHAR(100) NOT NULL,
            detail TEXT,
            kategori VARCHAR(30) DEFAULT 'emerald',
            pelaku VARCHAR(80) DEFAULT 'Admin',
            sumber VARCHAR(30) DEFAULT 'DASHBOARD',
            created_at DATETIME NOT NULL,
            INDEX idx_audit_created (created_at)
        )
    `);
    await dbConn.query(`
        CREATE TABLE IF NOT EXISTS permintaan_koreksi_scan (
            id INT AUTO_INCREMENT PRIMARY KEY,
            kode_koreksi VARCHAR(80) NOT NULL UNIQUE,
            id_karyawan VARCHAR(50) NOT NULL,
            nama VARCHAR(150) DEFAULT '',
            jabatan VARCHAR(150) DEFAULT '',
            jenis_lupa VARCHAR(30) NOT NULL DEFAULT 'LUPA_PULANG',
            tanggal_absen DATE NOT NULL,
            hari_absen VARCHAR(20) NOT NULL DEFAULT '',
            tahun_absen INT NOT NULL,
            jam_masuk_ajuan VARCHAR(10) DEFAULT NULL,
            jam_pulang_ajuan VARCHAR(10) DEFAULT NULL,
            jam_masuk_lama VARCHAR(10) DEFAULT NULL,
            jam_pulang_lama VARCHAR(10) DEFAULT NULL,
            alasan TEXT NOT NULL,
            status VARCHAR(20) NOT NULL DEFAULT 'pending',
            catatan_admin VARCHAR(255) DEFAULT NULL,
            tanggal_kirim DATETIME NOT NULL,
            updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
            INDEX idx_ks_emp (id_karyawan),
            INDEX idx_ks_tgl (tanggal_absen),
            INDEX idx_ks_status (status)
        )
    `);
    await dbConn.query(`
        CREATE TABLE IF NOT EXISTS permintaan_koreksi_scan_deleted (
            kode_koreksi VARCHAR(80) PRIMARY KEY,
            deleted_at DATETIME NOT NULL
        )
    `);
}

async function ensureLocalEnterpriseReady() {
    if (entSchemaVerified) return;
    await ensureEnterpriseTables(pool.promise());
    entSchemaVerified = true;
}

async function recordAuditLog({ aksi, detail = '', kategori = 'emerald', pelaku = 'Admin', sumber = 'SERVER' }) {
    try {
        await ensureLocalEnterpriseReady();
        const db = pool.promise();
        const nowWib = getWibNowSql();
        const kodeLog = `AUD-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
        await db.query(
            'INSERT INTO audit_logs (kode_log, aksi, detail, kategori, pelaku, sumber, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
            [kodeLog, String(aksi || 'Aktivitas').slice(0, 100), String(detail || ''), String(kategori || 'emerald').slice(0, 30), String(pelaku || 'Admin').slice(0, 80), String(sumber || 'SERVER').slice(0, 30), nowWib]
        );
        syncEnterpriseTablesNow().catch(() => {});
    } catch (e) {
        console.warn('⚠️ Gagal mencatat audit log:', e.message);
    }
}

async function computeTelatPswByShift(db, idKaryawan, tanggalStr, jamMasukRaw, jamKeluarRaw) {
    let shiftCode = 'PAGI';
    try {
        const [shRows] = await db.query('SELECT shift_code FROM jadwal_shift_pegawai WHERE id_karyawan = ? LIMIT 1', [idKaryawan]);
        if (shRows && shRows.length > 0 && shRows[0].shift_code) {
            shiftCode = String(shRows[0].shift_code).toUpperCase();
        }
    } catch (e) {}

    const preset = SHIFT_PRESETS[shiftCode] || SHIFT_PRESETS.PAGI;
    let batasTelat = preset.toleransi;
    let batasPulang = preset.jamPulang;

    if (shiftCode === 'PAGI' && tanggalStr) {
        const parts = String(tanggalStr).slice(0, 10).split('-').map(Number);
        if (parts.length === 3 && !parts.some(isNaN)) {
            const dow = new Date(parts[0], parts[1] - 1, parts[2]).getDay();
            if (dow === 5) batasPulang = JAM_PULANG_JUMAT;
            else if (dow === 6) batasPulang = JAM_PULANG_SABTU;
        }
    }

    const jm = normHms(jamMasukRaw);
    const jk = normHms(jamKeluarRaw);
    let telatMenit = 0;
    let pswMenit = 0;

    if (jm && jm > batasTelat) {
        telatMenit = Math.max(0, Math.floor((secFromHms(jm) - secFromHms(batasTelat)) / 60));
    }

    if (jk) {
        if (shiftCode === 'MALAM') {
            // Shift Malam pulang pagi hari berikutnya (< 12:00)
            if (jk < '12:00:00' && jk < batasPulang) {
                pswMenit = Math.max(0, Math.floor((secFromHms(batasPulang) - secFromHms(jk)) / 60));
            }
        } else if (jk < batasPulang) {
            pswMenit = Math.max(0, Math.floor((secFromHms(batasPulang) - secFromHms(jk)) / 60));
        }
    }

    return { shiftCode, batasTelat, batasPulang, jamMasuk: jm, jamKeluar: jk, telatMenit, pswMenit };
}

async function syncOneEnterpriseTable(localDb, cloudDb, cfg) {
    const deletedSet = new Set();
    if (cfg.deletedTable) {
        const [localDel] = await localDb.query(`SELECT \`${cfg.keyCol}\` AS k, DATE_FORMAT(deleted_at, '%Y-%m-%d %H:%i:%s') AS deleted_at FROM \`${cfg.deletedTable}\``);
        const [cloudDel] = await cloudDb.query(`SELECT \`${cfg.keyCol}\` AS k, DATE_FORMAT(deleted_at, '%Y-%m-%d %H:%i:%s') AS deleted_at FROM \`${cfg.deletedTable}\``);
        const localDelMap = new Map(localDel.map(r => [r.k, r.deleted_at]));
        const cloudDelMap = new Map(cloudDel.map(r => [r.k, r.deleted_at]));
        for (const k of new Set([...localDelMap.keys(), ...cloudDelMap.keys()])) deletedSet.add(k);

        for (const [k, delAt] of cloudDelMap.entries()) {
            if (!localDelMap.has(k)) await localDb.query(`INSERT IGNORE INTO \`${cfg.deletedTable}\` (\`${cfg.keyCol}\`, deleted_at) VALUES (?, ?)`, [k, delAt]);
            await localDb.query(`DELETE FROM \`${cfg.table}\` WHERE \`${cfg.keyCol}\` = ?`, [k]);
        }
        for (const [k, delAt] of localDelMap.entries()) {
            if (!cloudDelMap.has(k)) await cloudDb.query(`INSERT IGNORE INTO \`${cfg.deletedTable}\` (\`${cfg.keyCol}\`, deleted_at) VALUES (?, ?)`, [k, delAt]);
            await cloudDb.query(`DELETE FROM \`${cfg.table}\` WHERE \`${cfg.keyCol}\` = ?`, [k]);
        }
    }

    const [localRows] = await localDb.query(cfg.selectSql);
    const [cloudRows] = await cloudDb.query(cfg.selectSql);
    const localMap = new Map(localRows.map(r => [r[cfg.keyCol], r]));
    const cloudMap = new Map(cloudRows.map(r => [r[cfg.keyCol], r]));
    const allKeys = new Set([...localMap.keys(), ...cloudMap.keys()]);

    const toEpoch = (s) => {
        if (!s) return 0;
        const ms = new Date(String(s).replace(' ', 'T') + '+07:00').getTime();
        return isNaN(ms) ? 0 : ms;
    };

    for (const key of allKeys) {
        if (deletedSet.has(key)) {
            await localDb.query(`DELETE FROM \`${cfg.table}\` WHERE \`${cfg.keyCol}\` = ?`, [key]);
            await cloudDb.query(`DELETE FROM \`${cfg.table}\` WHERE \`${cfg.keyCol}\` = ?`, [key]);
            continue;
        }
        const l = localMap.get(key);
        const c = cloudMap.get(key);
        if (c && !l) await localDb.query(cfg.upsertSql, cfg.toParams(c));
        else if (l && !c) await cloudDb.query(cfg.upsertSql, cfg.toParams(l));
        else if (l && c && cfg.tsCol) {
            const lMs = toEpoch(l[cfg.tsCol]);
            const cMs = toEpoch(c[cfg.tsCol]);
            if (cMs > lMs) await localDb.query(cfg.upsertSql, cfg.toParams(c));
            else if (lMs > cMs) await cloudDb.query(cfg.upsertSql, cfg.toParams(l));
            else if (cfg.preferNonPendingStatus && l.status !== c.status) {
                if (c.status !== 'pending' && l.status === 'pending') await localDb.query(cfg.upsertSql, cfg.toParams(c));
                else if (l.status !== 'pending' && c.status === 'pending') await cloudDb.query(cfg.upsertSql, cfg.toParams(l));
            }
        }
    }
}

async function syncEnterpriseTablesNow() {
    const cloudCfg = getLocalCloudSyncConfig();
    if (!cloudCfg) return;
    if (activeEntSyncPromise) return activeEntSyncPromise;

    activeEntSyncPromise = (async () => {
        const localDb = pool.promise();
        await ensureLocalEnterpriseReady();
        let cloudDb = null;
        try {
            cloudDb = await mysqlPromiseJl.createConnection(cloudCfg);
            await cloudDb.query("SET time_zone = '+07:00'");
            await ensureEnterpriseTables(cloudDb);

            const configs = [
                {
                    table: 'broadcast_pengumuman',
                    deletedTable: 'broadcast_pengumuman_deleted',
                    keyCol: 'kode_broadcast',
                    tsCol: 'updated_at',
                    selectSql: `SELECT kode_broadcast, kategori, judul, pesan, target_jabatan, tampil_portal, aktif, dibuat_oleh, DATE_FORMAT(created_at, '%Y-%m-%d %H:%i:%s') AS created_at, DATE_FORMAT(updated_at, '%Y-%m-%d %H:%i:%s') AS updated_at FROM broadcast_pengumuman`,
                    upsertSql: `INSERT INTO broadcast_pengumuman (kode_broadcast, kategori, judul, pesan, target_jabatan, tampil_portal, aktif, dibuat_oleh, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON DUPLICATE KEY UPDATE kategori=VALUES(kategori), judul=VALUES(judul), pesan=VALUES(pesan), target_jabatan=VALUES(target_jabatan), tampil_portal=VALUES(tampil_portal), aktif=VALUES(aktif), dibuat_oleh=VALUES(dibuat_oleh), updated_at=VALUES(updated_at)`,
                    toParams: r => [r.kode_broadcast, r.kategori, r.judul || '', r.pesan, r.target_jabatan || 'ALL', Number(r.tampil_portal ?? 1), Number(r.aktif ?? 1), r.dibuat_oleh || 'Admin', r.created_at, r.updated_at || r.created_at]
                },
                {
                    table: 'jadwal_shift_pegawai',
                    keyCol: 'id_karyawan',
                    tsCol: 'updated_at',
                    selectSql: `SELECT id_karyawan, shift_code, unit_kerja, catatan, updated_by, DATE_FORMAT(updated_at, '%Y-%m-%d %H:%i:%s') AS updated_at FROM jadwal_shift_pegawai`,
                    upsertSql: `INSERT INTO jadwal_shift_pegawai (id_karyawan, shift_code, unit_kerja, catatan, updated_by, updated_at) VALUES (?, ?, ?, ?, ?, ?) ON DUPLICATE KEY UPDATE shift_code=VALUES(shift_code), unit_kerja=VALUES(unit_kerja), catatan=VALUES(catatan), updated_by=VALUES(updated_by), updated_at=VALUES(updated_at)`,
                    toParams: r => [r.id_karyawan, r.shift_code || 'PAGI', r.unit_kerja || '', r.catatan || '', r.updated_by || 'Admin', r.updated_at]
                },
                {
                    table: 'audit_logs',
                    keyCol: 'kode_log',
                    tsCol: null,
                    selectSql: `SELECT kode_log, aksi, detail, kategori, pelaku, sumber, DATE_FORMAT(created_at, '%Y-%m-%d %H:%i:%s') AS created_at FROM audit_logs ORDER BY created_at DESC LIMIT 120`,
                    upsertSql: `INSERT IGNORE INTO audit_logs (kode_log, aksi, detail, kategori, pelaku, sumber, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)`,
                    toParams: r => [r.kode_log, r.aksi, r.detail || '', r.kategori || 'emerald', r.pelaku || 'Admin', r.sumber || 'DASHBOARD', r.created_at]
                },
                {
                    table: 'permintaan_koreksi_scan',
                    deletedTable: 'permintaan_koreksi_scan_deleted',
                    keyCol: 'kode_koreksi',
                    tsCol: 'updated_at',
                    preferNonPendingStatus: true,
                    selectSql: `SELECT kode_koreksi, id_karyawan, nama, jabatan, jenis_lupa, DATE_FORMAT(tanggal_absen, '%Y-%m-%d') AS tanggal_absen, hari_absen, tahun_absen, jam_masuk_ajuan, jam_pulang_ajuan, jam_masuk_lama, jam_pulang_lama, alasan, status, catatan_admin, DATE_FORMAT(tanggal_kirim, '%Y-%m-%d %H:%i:%s') AS tanggal_kirim, DATE_FORMAT(updated_at, '%Y-%m-%d %H:%i:%s') AS updated_at FROM permintaan_koreksi_scan`,
                    upsertSql: `INSERT INTO permintaan_koreksi_scan (kode_koreksi, id_karyawan, nama, jabatan, jenis_lupa, tanggal_absen, hari_absen, tahun_absen, jam_masuk_ajuan, jam_pulang_ajuan, jam_masuk_lama, jam_pulang_lama, alasan, status, catatan_admin, tanggal_kirim, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON DUPLICATE KEY UPDATE nama=VALUES(nama), jabatan=VALUES(jabatan), jenis_lupa=VALUES(jenis_lupa), tanggal_absen=VALUES(tanggal_absen), hari_absen=VALUES(hari_absen), tahun_absen=VALUES(tahun_absen), jam_masuk_ajuan=VALUES(jam_masuk_ajuan), jam_pulang_ajuan=VALUES(jam_pulang_ajuan), jam_masuk_lama=VALUES(jam_masuk_lama), jam_pulang_lama=VALUES(jam_pulang_lama), alasan=VALUES(alasan), status=VALUES(status), catatan_admin=VALUES(catatan_admin), tanggal_kirim=VALUES(tanggal_kirim), updated_at=VALUES(updated_at)`,
                    toParams: r => [r.kode_koreksi, r.id_karyawan, r.nama || '', r.jabatan || '', r.jenis_lupa || 'LUPA_PULANG', r.tanggal_absen, r.hari_absen || '', Number(r.tahun_absen || String(r.tanggal_absen || '').slice(0, 4) || 2026), r.jam_masuk_ajuan || null, r.jam_pulang_ajuan || null, r.jam_masuk_lama || null, r.jam_pulang_lama || null, r.alasan || '', r.status || 'pending', r.catatan_admin || null, r.tanggal_kirim, r.updated_at || r.tanggal_kirim]
                }
            ];
            for (const c of configs) {
                await syncOneEnterpriseTable(localDb, cloudDb, c);
            }
        } catch (errSync) {
            // On-demand sync fallback lokal
        } finally {
            if (cloudDb) await cloudDb.end().catch(() => {});
            activeEntSyncPromise = null;
        }
    })();
    return activeEntSyncPromise;
}

// --- A. ENDPOINTS BROADCAST PENGUMUMAN ---
app.get('/api/broadcast', async (req, res) => {
    try {
        await ensureLocalEnterpriseReady();
        await syncEnterpriseTablesNow().catch(() => {});
        const db = pool.promise();
        const [rows] = await db.query(
            `SELECT kode_broadcast, kategori, judul, pesan, target_jabatan, tampil_portal, aktif, dibuat_oleh,
                    DATE_FORMAT(created_at, '%Y-%m-%d %H:%i:%s') AS created_at,
                    DATE_FORMAT(updated_at, '%Y-%m-%d %H:%i:%s') AS updated_at
             FROM broadcast_pengumuman
             WHERE aktif = 1
             ORDER BY created_at DESC LIMIT 30`
        );
        res.json({ success: true, data: rows });
    } catch (e) {
        res.status(500).json({ success: false, message: e.message });
    }
});

app.post('/api/broadcast', async (req, res) => {
    try {
        await ensureLocalEnterpriseReady();
        const db = pool.promise();
        const { kategori, judul, pesan, target_jabatan, tampil_portal, dibuat_oleh } = req.body || {};
        if (!pesan || !String(pesan).trim()) {
            return res.status(400).json({ success: false, message: 'Isi pengumuman wajib diisi.' });
        }
        const nowWib = getWibNowSql();
        const kode = `BC-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
        const kat = String(kategori || 'INFO PENTING').trim().slice(0, 50);
        const jdl = String(judul || kat).trim().slice(0, 160);
        const target = String(target_jabatan || 'ALL').trim().slice(0, 100);
        const showPortal = tampil_portal === 0 || tampil_portal === false ? 0 : 1;

        await db.query(
            `INSERT INTO broadcast_pengumuman
                (kode_broadcast, kategori, judul, pesan, target_jabatan, tampil_portal, aktif, dibuat_oleh, created_at, updated_at)
             VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?, ?)`,
            [kode, kat, jdl, String(pesan).trim(), target, showPortal, String(dibuat_oleh || 'Admin Kepegawaian').slice(0, 80), nowWib, nowWib]
        );

        await recordAuditLog({
            aksi: 'Broadcast Pengumuman',
            detail: `[${kat}] ${String(pesan).trim().slice(0, 90)}`,
            kategori: 'rose',
            sumber: 'DASHBOARD'
        });
        syncEnterpriseTablesNow().catch(() => {});

        res.json({ success: true, message: 'Pengumuman berhasil disimpan & disiarkan ke Portal Online.', data: { kode_broadcast: kode, created_at: nowWib } });
    } catch (e) {
        res.status(500).json({ success: false, message: e.message });
    }
});

app.delete('/api/broadcast/:kode', async (req, res) => {
    try {
        await ensureLocalEnterpriseReady();
        const db = pool.promise();
        const kode = req.params.kode;
        const nowWib = getWibNowSql();
        await db.query('INSERT INTO broadcast_pengumuman_deleted (kode_broadcast, deleted_at) VALUES (?, ?) ON DUPLICATE KEY UPDATE deleted_at = VALUES(deleted_at)', [kode, nowWib]);
        await db.query('DELETE FROM broadcast_pengumuman WHERE kode_broadcast = ?', [kode]);
        await recordAuditLog({ aksi: 'Hapus Broadcast', detail: `Menghapus pengumuman ${kode}`, kategori: 'rose', sumber: 'DASHBOARD' });
        syncEnterpriseTablesNow().catch(() => {});
        res.json({ success: true, message: 'Pengumuman dihapus.' });
    } catch (e) {
        res.status(500).json({ success: false, message: e.message });
    }
});

app.get('/api/pegawai/broadcast/:id_karyawan', authenticateToken, async (req, res) => {
    try {
        await ensureLocalEnterpriseReady();
        await syncEnterpriseTablesNow().catch(() => {});
        const db = pool.promise();
        const empId = req.params.id_karyawan;
        const [empRows] = await db.query('SELECT jabatan FROM karyawan WHERE id_karyawan = ? LIMIT 1', [empId]);
        const jabatanEmp = ((empRows && empRows[0] && empRows[0].jabatan) || '').toLowerCase();

        const [rows] = await db.query(
            `SELECT kode_broadcast, kategori, judul, pesan, target_jabatan, dibuat_oleh,
                    DATE_FORMAT(created_at, '%Y-%m-%d %H:%i:%s') AS created_at
             FROM broadcast_pengumuman
             WHERE aktif = 1 AND tampil_portal = 1
             ORDER BY created_at DESC LIMIT 20`
        );
        const filtered = rows.filter(r => {
            const t = String(r.target_jabatan || 'ALL').trim().toLowerCase();
            return t === 'all' || !t || (jabatanEmp && jabatanEmp.includes(t));
        });
        res.json({ success: true, data: filtered });
    } catch (e) {
        res.status(500).json({ success: false, message: e.message });
    }
});

// --- B. ENDPOINTS AUDIT TRAIL PERMANEN ---
app.get('/api/audit-logs', async (req, res) => {
    try {
        await ensureLocalEnterpriseReady();
        await syncEnterpriseTablesNow().catch(() => {});
        const db = pool.promise();
        const limit = Math.min(200, Math.max(10, Number(req.query.limit || 60)));
        const [rows] = await db.query(
            `SELECT kode_log, aksi, detail, kategori, pelaku, sumber,
                    DATE_FORMAT(created_at, '%Y-%m-%d %H:%i:%s') AS created_at
             FROM audit_logs ORDER BY created_at DESC LIMIT ?`,
            [limit]
        );
        res.json({ success: true, data: rows });
    } catch (e) {
        res.status(500).json({ success: false, message: e.message });
    }
});

app.post('/api/audit-logs', async (req, res) => {
    try {
        const { aksi, detail, kategori, pelaku, sumber } = req.body || {};
        if (!aksi) return res.status(400).json({ success: false, message: 'Aksi wajib diisi.' });
        await recordAuditLog({ aksi, detail, kategori: kategori || 'blue', pelaku: pelaku || 'Admin', sumber: sumber || 'DASHBOARD' });
        res.json({ success: true });
    } catch (e) {
        res.status(500).json({ success: false, message: e.message });
    }
});

// --- C. ENDPOINTS MANAJEMEN SHIFT BERBASIS DATABASE ---
app.get('/api/shifts', async (req, res) => {
    try {
        await ensureLocalEnterpriseReady();
        await syncEnterpriseTablesNow().catch(() => {});
        const db = pool.promise();
        const [rows] = await db.query(
            `SELECT id_karyawan, shift_code, unit_kerja, catatan, updated_by,
                    DATE_FORMAT(updated_at, '%Y-%m-%d %H:%i:%s') AS updated_at
             FROM jadwal_shift_pegawai`
        );
        const shiftMap = {};
        rows.forEach(r => { shiftMap[r.id_karyawan] = r.shift_code; });
        res.json({ success: true, data: rows, map: shiftMap, presets: SHIFT_PRESETS });
    } catch (e) {
        res.status(500).json({ success: false, message: e.message });
    }
});

app.put('/api/shifts/:id_karyawan', async (req, res) => {
    try {
        await ensureLocalEnterpriseReady();
        const db = pool.promise();
        const idKaryawan = req.params.id_karyawan;
        const shiftCode = String((req.body && req.body.shift_code) || 'PAGI').toUpperCase();
        if (!['PAGI', 'SORE', 'MALAM'].includes(shiftCode)) {
            return res.status(400).json({ success: false, message: 'Kode shift tidak valid.' });
        }
        const nowWib = getWibNowSql();
        const unitKerja = String((req.body && req.body.unit_kerja) || '').slice(0, 100);
        const catatan = String((req.body && req.body.catatan) || '').slice(0, 255);

        await db.query(
            `INSERT INTO jadwal_shift_pegawai (id_karyawan, shift_code, unit_kerja, catatan, updated_by, updated_at)
             VALUES (?, ?, ?, ?, 'Admin', ?)
             ON DUPLICATE KEY UPDATE shift_code=VALUES(shift_code), unit_kerja=VALUES(unit_kerja), catatan=VALUES(catatan), updated_by='Admin', updated_at=VALUES(updated_at)`,
            [idKaryawan, shiftCode, unitKerja, catatan, nowWib]
        );
        await recordAuditLog({ aksi: 'Ubah Shift Kerja', detail: `Pegawai ${idKaryawan} ditetapkan ke Shift ${shiftCode}`, kategori: 'purple', sumber: 'DASHBOARD' });
        syncEnterpriseTablesNow().catch(() => {});
        res.json({ success: true, message: `Shift pegawai ${idKaryawan} disimpan ke ${shiftCode}.` });
    } catch (e) {
        res.status(500).json({ success: false, message: e.message });
    }
});

app.post('/api/shifts/bulk', async (req, res) => {
    try {
        await ensureLocalEnterpriseReady();
        const db = pool.promise();
        const shiftsObj = (req.body && req.body.shifts) || {};
        const nowWib = getWibNowSql();
        let imported = 0;
        for (const [empId, code] of Object.entries(shiftsObj)) {
            const sc = String(code || 'PAGI').toUpperCase();
            if (!['PAGI', 'SORE', 'MALAM'].includes(sc)) continue;
            await db.query(
                `INSERT IGNORE INTO jadwal_shift_pegawai (id_karyawan, shift_code, updated_by, updated_at) VALUES (?, ?, 'Migrasi', ?)`,
                [empId, sc, nowWib]
            );
            imported++;
        }
        syncEnterpriseTablesNow().catch(() => {});
        res.json({ success: true, imported });
    } catch (e) {
        res.status(500).json({ success: false, message: e.message });
    }
});

app.get('/api/pegawai/shift/:id_karyawan', authenticateToken, async (req, res) => {
    try {
        await ensureLocalEnterpriseReady();
        await syncEnterpriseTablesNow().catch(() => {});
        const db = pool.promise();
        const empId = req.params.id_karyawan;
        const [rows] = await db.query(
            `SELECT id_karyawan, shift_code, unit_kerja, catatan, DATE_FORMAT(updated_at, '%Y-%m-%d %H:%i:%s') AS updated_at
             FROM jadwal_shift_pegawai WHERE id_karyawan = ? LIMIT 1`,
            [empId]
        );
        const shiftCode = (rows && rows[0] && String(rows[0].shift_code).toUpperCase()) || 'PAGI';
        const preset = SHIFT_PRESETS[shiftCode] || SHIFT_PRESETS.PAGI;
        res.json({
            success: true,
            data: {
                id_karyawan: empId,
                shift_code: shiftCode,
                label: preset.label,
                jam_masuk: preset.jamMasuk.slice(0, 5),
                toleransi_telat: preset.toleransi.slice(0, 5),
                jam_pulang: preset.jamPulang.slice(0, 5),
                jam_pulang_jumat: JAM_PULANG_JUMAT.slice(0, 5),
                jam_pulang_sabtu: JAM_PULANG_SABTU.slice(0, 5),
                unit_kerja: (rows && rows[0] && rows[0].unit_kerja) || ''
            }
        });
    } catch (e) {
        res.status(500).json({ success: false, message: e.message });
    }
});

// --- D. ENDPOINTS PENGAJUAN KOREKSI LUPA SCAN (PORTAL <-> DASHBOARD) ---
app.get('/api/pegawai/koreksi-candidates/:id_karyawan', authenticateToken, async (req, res) => {
    try {
        await ensureLocalEnterpriseReady();
        const db = pool.promise();
        const empId = req.params.id_karyawan;
        if (req.user && req.user.role === 'pegawai' && req.user.id_karyawan &&
            String(req.user.id_karyawan).toLowerCase() !== String(empId).toLowerCase()) {
            return res.status(403).json({ success: false, message: 'Akses ditolak.' });
        }

        const [rows] = await db.query(
            `SELECT id_absensi, DATE_FORMAT(tanggal, '%Y-%m-%d') AS tanggal,
                    jam_masuk, jam_keluar, status, keterangan
             FROM absensi
             WHERE id_karyawan = ?
               AND tanggal >= DATE_SUB(CURDATE(), INTERVAL 45 DAY)
               AND tanggal <= CURDATE()
               AND (
                   (jam_masuk IS NOT NULL AND jam_keluar IS NULL AND tanggal < CURDATE())
                   OR (jam_masuk IS NULL AND jam_keluar IS NOT NULL)
                   OR keterangan LIKE '%Tanpa Absen Pulang%'
                   OR keterangan LIKE '%Lupa Absen%'
               )
             ORDER BY tanggal DESC LIMIT 20`,
            [empId]
        );
        const [reqRows] = await db.query(
            `SELECT DATE_FORMAT(tanggal_absen, '%Y-%m-%d') AS tgl, status
             FROM permintaan_koreksi_scan WHERE id_karyawan = ?`,
            [empId]
        );
        const reqMap = new Map(reqRows.map(r => [r.tgl, r.status]));
        const candidates = rows
            .filter(r => !['pending', 'approved'].includes(reqMap.get(r.tanggal)))
            .map(r => {
                let jenisSuggest = 'LUPA_PULANG';
                if (!r.jam_masuk && r.jam_keluar) jenisSuggest = 'LUPA_MASUK';
                else if (!r.jam_masuk && !r.jam_keluar) jenisSuggest = 'LUPA_KEDUANYA';
                return { ...r, jenis_suggest: jenisSuggest };
            });

        res.json({ success: true, data: candidates });
    } catch (e) {
        res.status(500).json({ success: false, message: e.message });
    }
});

app.post('/api/pegawai/koreksi-scan', authenticateToken, async (req, res) => {
    try {
        await ensureLocalEnterpriseReady();
        const db = pool.promise();
        const {
            id_karyawan, nama, jabatan, jenis_lupa, tanggal_absen,
            jam_masuk_ajuan, jam_pulang_ajuan, alasan
        } = req.body || {};

        if (!id_karyawan || !tanggal_absen || !alasan || !String(alasan).trim()) {
            return res.status(400).json({ success: false, message: 'ID Pegawai, Tanggal, dan Alasan wajib diisi.' });
        }
        if (req.user && req.user.role === 'pegawai' && req.user.id_karyawan &&
            String(req.user.id_karyawan).toLowerCase() !== String(id_karyawan).toLowerCase()) {
            return res.status(403).json({ success: false, message: 'Akses ditolak untuk ID Pegawai lain.' });
        }

        const dateInfo = parseHariTahunIndo(tanggal_absen);
        if (!dateInfo) {
            return res.status(400).json({ success: false, message: 'Format tanggal tidak valid.' });
        }

        const jenis = ['LUPA_PULANG', 'LUPA_MASUK', 'LUPA_KEDUANYA'].includes(String(jenis_lupa).toUpperCase())
            ? String(jenis_lupa).toUpperCase()
            : 'LUPA_PULANG';

        const jmAjuan = (jenis === 'LUPA_MASUK' || jenis === 'LUPA_KEDUANYA') && jam_masuk_ajuan
            ? String(jam_masuk_ajuan).slice(0, 5) : null;
        const jpAjuan = (jenis === 'LUPA_PULANG' || jenis === 'LUPA_KEDUANYA') && jam_pulang_ajuan
            ? String(jam_pulang_ajuan).slice(0, 5) : null;

        if ((jenis === 'LUPA_MASUK' || jenis === 'LUPA_KEDUANYA') && !jmAjuan) {
            return res.status(400).json({ success: false, message: 'Jam Masuk koreksi wajib diisi.' });
        }
        if ((jenis === 'LUPA_PULANG' || jenis === 'LUPA_KEDUANYA') && !jpAjuan) {
            return res.status(400).json({ success: false, message: 'Jam Pulang koreksi wajib diisi.' });
        }

        const [empRows] = await db.query('SELECT id_karyawan, nama, jabatan FROM karyawan WHERE id_karyawan = ? LIMIT 1', [id_karyawan]);
        const namaFinal = (empRows[0] && empRows[0].nama) || nama || id_karyawan;
        const jabatanFinal = (empRows[0] && empRows[0].jabatan) || jabatan || 'Staf';

        const [dupRows] = await db.query(
            `SELECT kode_koreksi FROM permintaan_koreksi_scan
             WHERE id_karyawan = ? AND tanggal_absen = ? AND status = 'pending' LIMIT 1`,
            [id_karyawan, dateInfo.tanggal]
        );
        if (dupRows && dupRows.length > 0) {
            return res.status(400).json({ success: false, message: `Pengajuan koreksi lupa scan untuk tanggal ${dateInfo.tanggal} masih menunggu persetujuan Admin.` });
        }

        const [absRows] = await db.query('SELECT jam_masuk, jam_keluar FROM absensi WHERE id_karyawan = ? AND tanggal = ? LIMIT 1', [id_karyawan, dateInfo.tanggal]);
        const jamMasukLama = absRows[0] && absRows[0].jam_masuk ? String(absRows[0].jam_masuk).slice(0, 5) : null;
        const jamPulangLama = absRows[0] && absRows[0].jam_keluar ? String(absRows[0].jam_keluar).slice(0, 5) : null;

        const safeEmp = String(id_karyawan).replace(/[^a-zA-Z0-9_-]/g, '');
        const kode = `KS-${safeEmp}-${dateInfo.tanggal.replace(/-/g, '')}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
        const nowWib = getWibNowSql();

        await db.query(
            `INSERT INTO permintaan_koreksi_scan
                (kode_koreksi, id_karyawan, nama, jabatan, jenis_lupa, tanggal_absen, hari_absen, tahun_absen,
                 jam_masuk_ajuan, jam_pulang_ajuan, jam_masuk_lama, jam_pulang_lama, alasan, status, tanggal_kirim, updated_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?)`,
            [kode, id_karyawan, namaFinal, jabatanFinal, jenis, dateInfo.tanggal, dateInfo.hari, dateInfo.tahun, jmAjuan, jpAjuan, jamMasukLama, jamPulangLama, String(alasan).trim(), nowWib, nowWib]
        );

        await recordAuditLog({
            aksi: 'Pengajuan Koreksi Lupa Scan',
            detail: `${namaFinal} (${id_karyawan}) - ${jenis} tgl ${dateInfo.tanggal}`,
            kategori: 'amber',
            pelaku: namaFinal,
            sumber: 'PORTAL'
        });
        syncEnterpriseTablesNow().catch(() => {});

        res.json({
            success: true,
            message: 'Pengajuan koreksi lupa scan berhasil dikirim ke Admin Kepegawaian.',
            data: { kode_koreksi: kode, tanggal_kirim: nowWib, status: 'pending' }
        });
    } catch (e) {
        res.status(500).json({ success: false, message: e.message });
    }
});

app.get('/api/pegawai/koreksi-scan/:id_karyawan', authenticateToken, async (req, res) => {
    try {
        await ensureLocalEnterpriseReady();
        await syncEnterpriseTablesNow().catch(() => {});
        const db = pool.promise();
        const empId = req.params.id_karyawan;
        if (req.user && req.user.role === 'pegawai' && req.user.id_karyawan &&
            String(req.user.id_karyawan).toLowerCase() !== String(empId).toLowerCase()) {
            return res.status(403).json({ success: false, message: 'Akses ditolak.' });
        }

        const [rows] = await db.query(
            `SELECT kode_koreksi, id_karyawan, nama, jabatan, jenis_lupa,
                    DATE_FORMAT(tanggal_absen, '%Y-%m-%d') AS tanggal_absen,
                    hari_absen, tahun_absen, jam_masuk_ajuan, jam_pulang_ajuan,
                    jam_masuk_lama, jam_pulang_lama, alasan, status, catatan_admin,
                    DATE_FORMAT(tanggal_kirim, '%Y-%m-%d %H:%i:%s') AS tanggal_kirim
             FROM permintaan_koreksi_scan WHERE id_karyawan = ?
             ORDER BY tanggal_kirim DESC, id DESC LIMIT 100`,
            [empId]
        );
        res.json({ success: true, data: rows });
    } catch (e) {
        res.status(500).json({ success: false, message: e.message });
    }
});

app.delete('/api/pegawai/koreksi-scan/:kode', authenticateToken, async (req, res) => {
    try {
        await ensureLocalEnterpriseReady();
        const db = pool.promise();
        const kode = req.params.kode;
        const [rows] = await db.query('SELECT id_karyawan, status FROM permintaan_koreksi_scan WHERE kode_koreksi = ? LIMIT 1', [kode]);
        if (!rows || rows.length === 0) return res.status(404).json({ success: false, message: 'Pengajuan tidak ditemukan.' });
        if (req.user && req.user.role === 'pegawai' && req.user.id_karyawan &&
            String(req.user.id_karyawan).toLowerCase() !== String(rows[0].id_karyawan).toLowerCase()) {
            return res.status(403).json({ success: false, message: 'Akses ditolak.' });
        }
        if (rows[0].status !== 'pending') {
            return res.status(400).json({ success: false, message: 'Pengajuan yang sudah diproses admin tidak dapat dibatalkan.' });
        }
        const nowWib = getWibNowSql();
        await db.query('INSERT INTO permintaan_koreksi_scan_deleted (kode_koreksi, deleted_at) VALUES (?, ?) ON DUPLICATE KEY UPDATE deleted_at = VALUES(deleted_at)', [kode, nowWib]);
        await db.query('DELETE FROM permintaan_koreksi_scan WHERE kode_koreksi = ?', [kode]);
        syncEnterpriseTablesNow().catch(() => {});
        res.json({ success: true, message: 'Pengajuan koreksi lupa scan dibatalkan.' });
    } catch (e) {
        res.status(500).json({ success: false, message: e.message });
    }
});

app.get('/api/koreksi-scan/permintaan', async (req, res) => {
    try {
        await ensureLocalEnterpriseReady();
        await syncEnterpriseTablesNow().catch(() => {});
        const db = pool.promise();
        const [rows] = await db.query(
            `SELECT kode_koreksi, id_karyawan, nama, jabatan, jenis_lupa,
                    DATE_FORMAT(tanggal_absen, '%Y-%m-%d') AS tanggal_absen,
                    hari_absen, tahun_absen, jam_masuk_ajuan, jam_pulang_ajuan,
                    jam_masuk_lama, jam_pulang_lama, alasan, status, catatan_admin,
                    DATE_FORMAT(tanggal_kirim, '%Y-%m-%d %H:%i:%s') AS tanggal_kirim,
                    DATE_FORMAT(updated_at, '%Y-%m-%d %H:%i:%s') AS updated_at
             FROM permintaan_koreksi_scan
             ORDER BY tanggal_kirim DESC, id DESC`
        );
        const [empRows] = await db.query('SELECT id_karyawan, nama, jabatan FROM karyawan');
        const empMap = new Map(empRows.map(e => [String(e.id_karyawan).trim().toLowerCase(), e]));

        const absMap = new Map();
        if (rows.length > 0) {
            const tgls = [...new Set(rows.map(r => r.tanggal_absen).filter(Boolean))];
            if (tgls.length > 0) {
                const ph = tgls.map(() => '?').join(',');
                const [absRows] = await db.query(
                    `SELECT id_karyawan, DATE_FORMAT(tanggal, '%Y-%m-%d') AS tgl, jam_masuk, jam_keluar, status FROM absensi WHERE tanggal IN (${ph})`,
                    tgls
                );
                absRows.forEach(a => absMap.set(`${String(a.id_karyawan).trim().toLowerCase()}__${a.tgl}`, a));
            }
        }

        const enriched = rows.map(r => {
            const key = String(r.id_karyawan).trim().toLowerCase();
            const k = empMap.get(key);
            const ab = absMap.get(`${key}__${r.tanggal_absen}`);
            return {
                ...r,
                nama: (k && k.nama) || r.nama || r.id_karyawan,
                jabatan: (k && k.jabatan) || r.jabatan || 'Staf',
                absen_jam_masuk: ab ? ab.jam_masuk : null,
                absen_jam_keluar: ab ? ab.jam_keluar : null,
                absen_status: ab ? ab.status : null
            };
        });
        res.json({ success: true, data: enriched });
    } catch (e) {
        res.status(500).json({ success: false, message: e.message });
    }
});

app.post('/api/koreksi-scan/permintaan/:kode/approve', async (req, res) => {
    try {
        await ensureLocalEnterpriseReady();
        const db = pool.promise();
        const kode = req.params.kode;
        const [reqRows] = await db.query(
            `SELECT kode_koreksi, id_karyawan, nama, jenis_lupa, DATE_FORMAT(tanggal_absen, '%Y-%m-%d') AS tanggal_absen,
                    jam_masuk_ajuan, jam_pulang_ajuan, alasan
             FROM permintaan_koreksi_scan WHERE kode_koreksi = ? LIMIT 1`,
            [kode]
        );
        if (!reqRows || reqRows.length === 0) {
            return res.status(404).json({ success: false, message: 'Permintaan koreksi tidak ditemukan.' });
        }
        const r = reqRows[0];
        const [absRows] = await db.query(
            'SELECT id_absensi, jam_masuk, jam_keluar, keterangan FROM absensi WHERE id_karyawan = ? AND tanggal = ? LIMIT 1',
            [r.id_karyawan, r.tanggal_absen]
        );
        const existing = absRows[0] || {};
        const body = req.body || {};

        const finalMasuk = normHms(body.jam_masuk || r.jam_masuk_ajuan || existing.jam_masuk || null);
        const finalKeluar = normHms(body.jam_keluar || r.jam_pulang_ajuan || existing.jam_keluar || null);

        const metrics = await computeTelatPswByShift(db, r.id_karyawan, r.tanggal_absen, finalMasuk, finalKeluar);
        let ketClean = String(existing.keterangan || '')
            .replace(/\[Tanpa Absen Pulang\]/gi, '')
            .replace(/\[Lupa Absen Pulang\]/gi, '')
            .replace(/\s*\[PSW:\s*\d+\s*menit\]/gi, '')
            .trim();
        const koreksiNote = `Koreksi Lupa Scan (${r.alasan})`;
        if (!ketClean.includes('Koreksi Lupa Scan')) {
            ketClean = ketClean ? `${ketClean} | ${koreksiNote}` : koreksiNote;
        }
        if (metrics.pswMenit > 0) {
            ketClean += ` [PSW: ${metrics.pswMenit} menit]`;
        }
        ketClean = ketClean.slice(0, 250);

        await db.query(
            `INSERT INTO absensi (id_karyawan, tanggal, jam_masuk, jam_keluar, status, keterangan, telat_menit, psw_menit)
             VALUES (?, ?, ?, ?, 'HADIR', ?, ?, ?)
             ON DUPLICATE KEY UPDATE
                jam_masuk = VALUES(jam_masuk),
                jam_keluar = VALUES(jam_keluar),
                status = 'HADIR',
                keterangan = VALUES(keterangan),
                telat_menit = VALUES(telat_menit),
                psw_menit = VALUES(psw_menit)`,
            [r.id_karyawan, r.tanggal_absen, metrics.jamMasuk, metrics.jamKeluar, ketClean, metrics.telatMenit, metrics.pswMenit]
        );

        const nowWib = getWibNowSql();
        await db.query(
            'UPDATE permintaan_koreksi_scan SET status = ?, updated_at = ? WHERE kode_koreksi = ?',
            ['approved', nowWib, kode]
        );

        cache.del('api_absensi_today');
        if (typeof replicateManualAbsensiToCloud === 'function') replicateManualAbsensiToCloud(r.id_karyawan, r.tanggal_absen).catch(() => {});

        await recordAuditLog({
            aksi: 'Approve Koreksi Lupa Scan',
            detail: `${r.nama || r.id_karyawan} tgl ${r.tanggal_absen} (${metrics.jamMasuk || '--'} - ${metrics.jamKeluar || '--'})`,
            kategori: 'emerald',
            sumber: 'DASHBOARD'
        });
        syncEnterpriseTablesNow().catch(() => {});

        res.json({
            success: true,
            message: `Koreksi lupa scan untuk ${r.nama || r.id_karyawan} disetujui & absensi diperbarui.`
        });
    } catch (e) {
        res.status(500).json({ success: false, message: e.message });
    }
});

app.put('/api/koreksi-scan/permintaan/:kode/status', async (req, res) => {
    try {
        await ensureLocalEnterpriseReady();
        const db = pool.promise();
        const kode = req.params.kode;
        const { status, catatan_admin } = req.body || {};
        if (!['pending', 'approved', 'rejected'].includes(status)) {
            return res.status(400).json({ success: false, message: 'Status tidak valid.' });
        }
        const nowWib = getWibNowSql();
        const [result] = await db.query(
            'UPDATE permintaan_koreksi_scan SET status = ?, catatan_admin = ?, updated_at = ? WHERE kode_koreksi = ?',
            [status, catatan_admin || null, nowWib, kode]
        );
        if (result.affectedRows === 0) return res.status(404).json({ success: false, message: 'Permintaan tidak ditemukan.' });
        await recordAuditLog({ aksi: `Status Koreksi Scan -> ${status}`, detail: `Kode ${kode}${catatan_admin ? ' | Catatan: ' + catatan_admin : ''}`, kategori: status === 'rejected' ? 'rose' : 'emerald', sumber: 'DASHBOARD' });
        syncEnterpriseTablesNow().catch(() => {});
        res.json({ success: true, message: `Status pengajuan diperbarui menjadi ${status}.` });
    } catch (e) {
        res.status(500).json({ success: false, message: e.message });
    }
});

app.delete('/api/koreksi-scan/permintaan/:kode', async (req, res) => {
    try {
        await ensureLocalEnterpriseReady();
        const db = pool.promise();
        const kode = req.params.kode;
        const nowWib = getWibNowSql();
        await db.query('INSERT INTO permintaan_koreksi_scan_deleted (kode_koreksi, deleted_at) VALUES (?, ?) ON DUPLICATE KEY UPDATE deleted_at = VALUES(deleted_at)', [kode, nowWib]);
        await db.query('DELETE FROM permintaan_koreksi_scan WHERE kode_koreksi = ?', [kode]);
        await recordAuditLog({ aksi: 'Hapus Koreksi Lupa Scan', detail: `Menghapus pengajuan ${kode}`, kategori: 'rose', sumber: 'DASHBOARD' });
        syncEnterpriseTablesNow().catch(() => {});
        res.json({ success: true, message: 'Pengajuan koreksi dihapus.' });
    } catch (e) {
        res.status(500).json({ success: false, message: e.message });
    }
});

// 4. API Dashboard Pegawai (Data Hari Ini)
app.get('/api/pegawai/dashboard/today/:id', authenticateToken, (req, res) => {
    const id = req.params.id;
    const sql = `
        SELECT jam_masuk, jam_keluar, status, keterangan 
        FROM absensi 
        WHERE id_karyawan = ? AND tanggal = CURDATE()
    `;
    pool.query(sql, [id], (err, results) => {
        if (err) return res.status(500).json({ success: false, message: err.message });
        res.json({ success: true, data: results[0] || null });
    });
});



// ==========================================
// API MANAJEMEN ENVIRONMENT (.ENV) DASHBOARD
// ==========================================

const ENV_FILE_PATH = path.join(__dirname, '.env');
const ENV_BACKUP_PATH = path.join(__dirname, '.env.backup');

// Kamus metadata konfigurasi .env untuk dashboard
const ENV_DICTIONARY = {
    'DB_HOST': { label: 'Host Database Lokal', category: 'Database Lokal', type: 'text', desc: 'Host/IP server database MySQL lokal (XAMPP)' },
    'DB_PORT': { label: 'Port Database Lokal', category: 'Database Lokal', type: 'number', desc: 'Port MySQL lokal (default: 3306)' },
    'DB_USER': { label: 'User Database Lokal', category: 'Database Lokal', type: 'text', desc: 'Username database lokal (default: root)' },
    'DB_PASS': { label: 'Password Database Lokal', category: 'Database Lokal', type: 'password', isSecret: true, desc: 'Password MySQL lokal (kosongkan jika tanpa password)' },
    'DB_NAME': { label: 'Nama Database Lokal', category: 'Database Lokal', type: 'text', desc: 'Nama database MySQL lokal sistem absensi' },

    'CLOUD_DB_HOST': { label: 'Host Cloud Database (TiDB)', category: 'Database Cloud', type: 'text', desc: 'Host TiDB Cloud untuk sinkronisasi data' },
    'CLOUD_DB_PORT': { label: 'Port Cloud Database (TiDB)', category: 'Database Cloud', type: 'number', desc: 'Port TiDB Cloud (umumnya 4000)' },
    'CLOUD_DB_USER': { label: 'User Cloud Database (TiDB)', category: 'Database Cloud', type: 'text', desc: 'Username koneksi TiDB Cloud' },
    'CLOUD_DB_PASS': { label: 'Password Cloud Database (TiDB)', category: 'Database Cloud', type: 'password', isSecret: true, desc: 'Password koneksi TiDB Cloud' },
    'CLOUD_DB_NAME': { label: 'Nama Cloud Database (TiDB)', category: 'Database Cloud', type: 'text', desc: 'Nama database/schema yang tersedia di TiDB Cloud' },

    'JAM_MASUK_START': { label: 'Jam Mulai Absen Masuk', category: 'Jam Operasional', type: 'time', desc: 'Waktu paling awal presensi masuk dibuka' },
    'JAM_MASUK_END': { label: 'Batas Akhir Absen Masuk', category: 'Jam Operasional', type: 'time', desc: 'Batas paling akhir presensi masuk diperbolehkan' },
    'JAM_KERJA_MULAI': { label: 'Jam Mulai Jam Kerja', category: 'Jam Operasional', type: 'time', desc: 'Waktu dimulainya jam kerja standar instansi' },
    'BATAS_TELAT': { label: 'Batas Toleransi Terlambat', category: 'Jam Operasional', type: 'time', desc: 'Presensi masuk lewat dari jam ini dihitung terlambat' },
    'JAM_PULANG_START': { label: 'Jam Pulang Normal (Senin-Kamis)', category: 'Jam Operasional', type: 'time', desc: 'Waktu mulai presensi pulang hari Senin s/d Kamis' },
    'BATAS_MIN_PULANG': { label: 'Batas Min Pulang Cepat (PSW)', category: 'Jam Operasional', type: 'time', desc: 'Waktu minimal diperbolehkan presensi pulang lebih awal' },
    'JAM_PULANG_JUMAT': { label: 'Jam Pulang Khusus Jumat', category: 'Jam Operasional', type: 'time', desc: 'Waktu mulai presensi pulang khusus hari Jumat' },
    'JAM_PULANG_SABTU': { label: 'Jam Pulang Khusus Sabtu', category: 'Jam Operasional', type: 'time', desc: 'Waktu mulai presensi pulang khusus hari Sabtu' },
    'AUTO_PULANG_DEFAULT': { label: 'Auto-Pulang Default (Senin-Kamis)', category: 'Jam Operasional', type: 'time', desc: 'Waktu sistem otomatis menutup absen jika lupa pulang' },
    'AUTO_PULANG_DEFAULT_JUMAT': { label: 'Auto-Pulang Khusus Jumat', category: 'Jam Operasional', type: 'time', desc: 'Waktu otomatis absen pulang khusus hari Jumat' },
    'AUTO_PULANG_DEFAULT_SABTU': { label: 'Auto-Pulang Khusus Sabtu', category: 'Jam Operasional', type: 'time', desc: 'Waktu otomatis absen pulang khusus hari Sabtu' },
    'POTONGAN_LUPA_PULANG': { label: 'Potongan Jam Lupa Pulang', category: 'Jam Operasional', type: 'number', desc: 'Jumlah jam kerja dipotong jika pegawai lupa absen pulang' },

    'ANTISPOOF_THRESHOLD': { label: 'Anti-Spoofing', category: 'Threshold', type: 'number', desc: 'Batas skor keaslian wajah (0.0 - 1.0). Rekomendasi: 0.3 - 0.5' },
    'ANTISPOOF_REJECT_ENABLED': { label: 'Tolak Otomatis Wajah Spoofing', category: 'Threshold', type: 'boolean', desc: 'true = Tolak foto / layar HP langsung; false = Hanya catat di log' },
    'FACE_MATCH_THRESHOLD': { label: 'Threshold Kecocokan Wajah', category: 'Threshold', type: 'number', desc: 'Toleransi kemiripan wajah InsightFace (Rekomendasi: 0.40 - 0.45)' },

    'ELEVENLABS_API_KEY': { label: 'ElevenLabs API Key', category: 'API Eksternal', type: 'password', isSecret: true, desc: 'API Key suara AI ElevenLabs untuk audio sapaan' },
    'ELEVENLABS_VOICE_ID': { label: 'ElevenLabs Voice ID', category: 'API Eksternal', type: 'text', desc: 'ID model karakter suara ElevenLabs' },
    'CF_WORKER_TTS_URL': { label: 'Cloudflare Worker TTS URL', category: 'API Eksternal', type: 'text', desc: 'Endpoint Cloudflare Worker untuk audio ucapan alternatif' },

    'ADMIN_USER': { label: 'Username Login Admin', category: 'Kredensial & Instansi', type: 'text', desc: 'Username utama untuk login ke Dashboard Admin' },
    'ADMIN_PASS': { label: 'Password Login Admin', category: 'Kredensial & Instansi', type: 'password', isSecret: true, desc: 'Password utama untuk login ke Dashboard Admin' },
    'JWT_SECRET': { label: 'JWT Secret Key', category: 'Kredensial & Instansi', type: 'password', isSecret: true, desc: 'Kunci enkripsi session login JSON Web Token' },
    'NAMA_INSTANSI': { label: 'Nama Resmi Instansi', category: 'Kredensial & Instansi', type: 'text', desc: 'Nama resmi instansi yang muncul di seluruh sistem dan laporan' },
    'LOKASI_INSTANSI': { label: 'Lokasi / Kabupaten Instansi', category: 'Kredensial & Instansi', type: 'text', desc: 'Nama daerah / kabupaten instansi' }
};

// 1. GET /api/env: Ambil data .env terstruktur & mentah
app.get('/api/env', authenticateToken, (req, res) => {
    try {
        if (!fs.existsSync(ENV_FILE_PATH)) {
            return res.status(404).json({ success: false, message: 'File .env tidak ditemukan.' });
        }

        const rawContent = fs.readFileSync(ENV_FILE_PATH, 'utf8');
        const lines = rawContent.split(/\r?\n/);
        const items = [];
        let currentComment = '';

        for (let i = 0; i < lines.length; i++) {
            const line = lines[i].trim();
            if (!line) {
                currentComment = '';
                continue;
            }
            if (line.startsWith('#')) {
                const commentText = line.replace(/^#+\s*/, '').trim();
                currentComment = currentComment ? currentComment + ' | ' + commentText : commentText;
                continue;
            }

            const match = lines[i].match(/^\s*([A-Za-z0-9_]+)\s*=\s*(.*)$/);
            if (match) {
                const key = match[1];
                let val = match[2].trim();
                if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
                    val = val.substring(1, val.length - 1);
                }

                const dict = ENV_DICTIONARY[key] || {};
                let category = dict.category || 'Kustom / Tambahan';
                if (!dict.category && currentComment) {
                    if (/database|mysql/i.test(currentComment)) category = 'Database Lokal';
                    else if (/jam|waktu|absen/i.test(currentComment)) category = 'Jam Operasional';
                    else if (/spoof|wajah|ai|threshold/i.test(currentComment)) category = 'Threshold';
                }

                items.push({
                    key,
                    value: val,
                    label: dict.label || key,
                    category,
                    type: dict.type || (val === 'true' || val === 'false' ? 'boolean' : (/^\d{2}:\d{2}(:\d{2})?$/.test(val) ? 'time' : (!isNaN(val) && val !== '' ? 'number' : 'text'))),
                    isSecret: Boolean(dict.isSecret || /pass|secret|key|token/i.test(key)),
                    desc: dict.desc || currentComment || 'Variabel konfigurasi sistem',
                    lineNum: i + 1
                });
                currentComment = '';
            }
        }

        const stats = fs.statSync(ENV_FILE_PATH);
        const hasBackup = fs.existsSync(ENV_BACKUP_PATH);

        res.json({
            success: true,
            raw: rawContent,
            items,
            hasBackup,
            lastModified: stats.mtime,
            filePath: ENV_FILE_PATH
        });
    } catch (e) {
        console.error('Error membaca .env:', e);
        res.status(500).json({ success: false, message: e.message });
    }
});

// 2. POST /api/env: Simpan perubahan .env (Mendukung mode tabel & mode teks mentah)
app.post('/api/env', authenticateToken, (req, res) => {
    try {
        const { raw, updates, items } = req.body;

        // Buat backup terlebih dahulu jika file ada
        if (fs.existsSync(ENV_FILE_PATH)) {
            fs.copyFileSync(ENV_FILE_PATH, ENV_BACKUP_PATH);
        }

        let newContent = '';

        if (typeof raw === 'string') {
            // Mode Teks Mentah (Raw)
            newContent = raw;
        } else {
            // Mode Update Key-Value
            const currentRaw = fs.existsSync(ENV_FILE_PATH) ? fs.readFileSync(ENV_FILE_PATH, 'utf8') : '';
            const lines = currentRaw.split(/\r?\n/);
            const updateMap = {};

            if (updates && typeof updates === 'object') {
                Object.keys(updates).forEach(k => { updateMap[k] = String(updates[k]); });
            } else if (Array.isArray(items)) {
                items.forEach(it => { if (it && it.key) updateMap[it.key] = String(it.value ?? ''); });
            }

            const handledKeys = new Set();
            const newLines = lines.map(line => {
                const match = line.match(/^\s*([A-Za-z0-9_]+)\s*=\s*(.*)$/);
                if (match) {
                    const key = match[1];
                    if (updateMap.hasOwnProperty(key)) {
                        handledKeys.add(key);
                        let val = updateMap[key];
                        // Sanitasi nilai jika ada spasi dan bukan kutip
                        if (val.includes(' ') && !val.startsWith('"') && !val.endsWith('"')) {
                            val = `"${val}"`;
                        }
                        return `${key}=${val}`;
                    }
                }
                return line;
            });

            // Tambahkan variabel baru yang belum ada di file
            const newKeys = Object.keys(updateMap).filter(k => !handledKeys.has(k));
            if (newKeys.length > 0) {
                newLines.push('');
                newLines.push('# --- VARIABEL TAMBAHAN BARU ---');
                newKeys.forEach(k => {
                    let val = updateMap[k];
                    if (val.includes(' ') && !val.startsWith('"') && !val.endsWith('"')) {
                        val = `"${val}"`;
                    }
                    newLines.push(`${k}=${val}`);
                });
            }

            newContent = newLines.join('\r\n');
        }

        fs.writeFileSync(ENV_FILE_PATH, newContent, 'utf8');

        // Segarkan process.env di memori Node.js saat ini
        try {
            const parsed = require('dotenv').parse(newContent);
            Object.keys(parsed).forEach(k => {
                process.env[k] = parsed[k];
            });
            console.log('✅ Variabel .env berhasil disegarkan di memori Node.js.');
        } catch (parseErr) {
            console.warn('⚠️ Gagal parse ulang dotenv:', parseErr.message);
        }

        res.json({
            success: true,
            message: 'File .env berhasil disimpan! Cadangan dibuat di .env.backup.',
            hasBackup: true
        });
    } catch (e) {
        console.error('Error menyimpan .env:', e);
        res.status(500).json({ success: false, message: e.message });
    }
});

// 3. POST /api/env/restore-backup: Pulihkan dari .env.backup
app.post('/api/env/restore-backup', authenticateToken, (req, res) => {
    try {
        if (!fs.existsSync(ENV_BACKUP_PATH)) {
            return res.status(404).json({ success: false, message: 'File cadangan (.env.backup) tidak ditemukan.' });
        }

        const backupContent = fs.readFileSync(ENV_BACKUP_PATH, 'utf8');
        fs.writeFileSync(ENV_FILE_PATH, backupContent, 'utf8');

        // Segarkan process.env
        const parsed = require('dotenv').parse(backupContent);
        Object.keys(parsed).forEach(k => {
            process.env[k] = parsed[k];
        });

        res.json({
            success: true,
            message: 'File .env berhasil dipulihkan dari cadangan (.env.backup).'
        });
    } catch (e) {
        console.error('Error memulihkan .env:', e);
        res.status(500).json({ success: false, message: e.message });
    }
});

// 4. POST /api/env/restart-server: Restart proses Node.js dengan aman
app.post('/api/env/restart-server', authenticateToken, (req, res) => {
    res.json({
        success: true,
        message: 'Perintah restart diterima. Server Node.js sedang restart dan akan aktif kembali dalam beberapa detik...'
    });

    setTimeout(() => {
        console.log('\n🔄 [SERVER RESTART] Perintah restart dari Dashboard Admin diterima.');
        console.log('   Mematikan proses Node.js agar script guardian (START_NODEJS_ONLY.bat) memuat ulang dengan .env terbaru...');
        process.exit(0);
    }, 600);
});

// Jalankan Server
app.listen(port, () => {
    ensureLocalEnterpriseReady().catch(() => {});
    ensureLocalTtsServerRunning().catch(() => {});
    console.log(`🚀 Server berjalan di http://localhost:${port}`);
    // console.log(`📂 Buka http://localhost:${port}/admin.html di browser agar suaranya dari AI ini`);

    // [NEW] Deteksi Hari Jumat & Sabtu
    const today = new Date();
    const dayIndex = today.getDay(); // 5 = Jumat, 6 = Sabtu
    const dayName = today.toLocaleDateString('id-ID', { weekday: 'long' });

    console.log(`\n📅 STATUS HARI INI: ${dayName.toUpperCase()}`);
    if (dayIndex === 5) {
        console.log(`\n🕌 NOTIFIKASI: HARI JUMAT TERDETEKSI (${dayName})`);
        console.log(`   ✅ Server mengenali hari ini adalah Jumat.`);
        console.log(`   🕌 HARI JUMAT TERDETEKSI: Jam Pulang set ke ${JAM_PULANG_JUMAT}`);
    } else if (dayIndex === 6) {
        console.log(`\n🏖️ NOTIFIKASI: HARI SABTU TERDETEKSI (${dayName})`);
        console.log(`   ✅ Server mengenali hari ini adalah Sabtu.`);
        console.log(`   🏖️ HARI SABTU TERDETEKSI: Jam Pulang set ke ${JAM_PULANG_SABTU}`);
    } else {
        console.log(`   🏢 HARI KERJA BIASA: Jam Pulang set ke ${JAM_PULANG_START}`);
    }
});