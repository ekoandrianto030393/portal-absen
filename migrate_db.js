require('dotenv').config();
const mysql = require('mysql2/promise');
const fs = require('fs');
const path = require('path');

async function migrate() {
    console.log("=== MEMULAI MIGRASI DATABASE (XAMPP -> TiDB Cloud) ===");

    // 1. Koneksi ke Lokal (XAMPP)
    const localDb = await mysql.createConnection({
        host: '127.0.0.1',
        user: 'root',
        password: '',
        database: 'biometrik_absensi_wajah_db',
        dateStrings: true,
        timezone: '+07:00'
    });
    console.log("✅ Terhubung ke Database Lokal (XAMPP)");

    // 2. Koneksi ke TiDB Cloud
    const requiredCloudEnv = ['CLOUD_DB_HOST', 'CLOUD_DB_USER', 'CLOUD_DB_PASS', 'CLOUD_DB_NAME'];
    const missingCloudEnv = requiredCloudEnv.filter(key => !process.env[key]);
    if (missingCloudEnv.length) {
        throw new Error(`Konfigurasi TiDB belum lengkap: ${missingCloudEnv.join(', ')}`);
    }

    const cloudHost = process.env.CLOUD_DB_HOST;
    const isTiDB = cloudHost.includes('tidbcloud');
    const cloudDb = await mysql.createConnection({
        host: cloudHost,
        port: Number(process.env.CLOUD_DB_PORT || (isTiDB ? 4000 : 3306)),
        user: process.env.CLOUD_DB_USER,
        password: process.env.CLOUD_DB_PASS,
        database: process.env.CLOUD_DB_NAME,
        ssl: isTiDB
            ? { minVersion: 'TLSv1.2', rejectUnauthorized: true }
            : { rejectUnauthorized: false },
        dateStrings: true,
        timezone: '+07:00'
    });
    console.log("✅ Terhubung ke Database TiDB Cloud");

    try {
        console.log("Membangun struktur tabel di TiDB Cloud...");
        
        // Buat tabel satu per satu di TiDB Cloud (sesuai struktur skema_final)
        await cloudDb.query(`DROP VIEW IF EXISTS view_absensi_harian;`);
        await cloudDb.query(`DROP VIEW IF EXISTS view_rekap_bulanan;`);
        await cloudDb.query(`DROP TABLE IF EXISTS req_ubah_password;`);
        await cloudDb.query(`DROP TABLE IF EXISTS akun_pegawai;`);
        await cloudDb.query(`DROP TABLE IF EXISTS absensi;`);
        await cloudDb.query(`DROP TABLE IF EXISTS karyawan;`);

        await cloudDb.query(`
            CREATE TABLE karyawan (
                id_karyawan VARCHAR(50) NOT NULL PRIMARY KEY,
                nama VARCHAR(100) NOT NULL,
                jabatan VARCHAR(50),
                face_descriptor LONGTEXT NOT NULL,
                foto LONGBLOB,
                tanggal_registrasi TIMESTAMP DEFAULT CURRENT_TIMESTAMP
            );
        `);
        console.log("✅ Tabel 'karyawan' terbuat di TiDB Cloud");

        await cloudDb.query(`
            CREATE TABLE absensi (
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
            );
        `);
        console.log("✅ Tabel 'absensi' terbuat di TiDB Cloud");

        await cloudDb.query(`
            CREATE TABLE akun_pegawai (
                id_akun INT AUTO_INCREMENT PRIMARY KEY,
                id_karyawan VARCHAR(50) NOT NULL,
                username VARCHAR(100) NOT NULL UNIQUE,
                password VARCHAR(255) NOT NULL,
                created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
                FOREIGN KEY (id_karyawan) REFERENCES karyawan(id_karyawan) ON DELETE CASCADE
            );
        `);
        console.log("✅ Tabel 'akun_pegawai' terbuat di TiDB Cloud");

        await cloudDb.query(`
            CREATE TABLE req_ubah_password (
                id_req INT AUTO_INCREMENT PRIMARY KEY,
                id_karyawan VARCHAR(50) NOT NULL,
                password_baru VARCHAR(255) NOT NULL,
                status ENUM('pending', 'approved', 'rejected') DEFAULT 'pending',
                created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
                FOREIGN KEY (id_karyawan) REFERENCES karyawan(id_karyawan) ON DELETE CASCADE
            );
        `);
        console.log("✅ Tabel 'req_ubah_password' terbuat di TiDB Cloud");

        // MEMBUAT VIEWS
        const viewRekapBulanan = `
            CREATE OR REPLACE VIEW view_rekap_bulanan AS
            SELECT 
                k.id_karyawan,
                k.nama,
                k.jabatan,
                m.periode,
                COALESCE(wd.total_hari_kerja, 0) AS total_hari_kerja,
                COALESCE(SUM(CASE WHEN a.tanggal <= CURDATE() AND a.jam_masuk IS NOT NULL AND a.jam_masuk != '-' AND a.status NOT IN ('IZIN', 'SAKIT', 'CUTI', 'DL', 'DINAS_LUAR', 'LIBUR') THEN 1 ELSE 0 END), 0) AS total_masuk,
                SUM(CASE WHEN a.status IN ('DL', 'DINAS_LUAR') THEN 1 ELSE 0 END) AS total_dl,
                SUM(CASE WHEN a.status = 'SAKIT' THEN 1 ELSE 0 END) AS total_sakit,
                SUM(CASE WHEN a.status = 'IZIN' THEN 1 ELSE 0 END) AS total_izin,
                SUM(CASE WHEN a.status = 'CUTI' THEN 1 ELSE 0 END) AS total_cuti,
                GREATEST(0, COALESCE(wd.total_hari_kerja, 0) - COALESCE(SUM(CASE WHEN a.tanggal <= CURDATE() AND DAYOFWEEK(a.tanggal) != 1 AND (k.tanggal_registrasi IS NULL OR a.tanggal >= DATE(k.tanggal_registrasi)) AND ((a.jam_masuk IS NOT NULL AND a.jam_masuk != '-') OR a.status IN ('HADIR', 'HADIR_MANUAL', 'IZIN', 'SAKIT', 'CUTI', 'LIBUR', 'DL', 'DINAS_LUAR')) THEN 1 ELSE 0 END), 0)) AS alpa,
                SUM(CASE WHEN a.telat_menit > 0 THEN 1 ELSE 0 END) AS telat_kali,
                COALESCE(SUM(a.telat_menit), 0) AS telat_menit,
                SUM(CASE WHEN a.psw_menit > 0 THEN 1 ELSE 0 END) AS psw_kali,
                COALESCE(SUM(a.psw_menit), 0) AS psw_menit,
                (COALESCE(SUM(a.telat_menit), 0) + COALESCE(SUM(a.psw_menit), 0)) AS total_pelanggaran_menit,
                SUM(CASE WHEN (a.jam_masuk IS NOT NULL AND a.jam_keluar IS NULL AND a.tanggal < CURDATE()) OR (a.keterangan LIKE '%Otomatis%') THEN 1 ELSE 0 END) AS tanpa_absen_pulang,
                SUM(CASE WHEN a.jam_keluar IS NOT NULL AND (a.keterangan IS NULL OR a.keterangan NOT LIKE '%Otomatis%') THEN 1 ELSE 0 END) AS pulang_kali,
                SUM(CASE WHEN (a.jam_masuk IS NOT NULL AND a.jam_keluar IS NULL AND a.tanggal < CURDATE()) OR (a.keterangan LIKE '%Otomatis%') THEN 1 ELSE 0 END) AS potongan_jam,
                SEC_TO_TIME(SUM(
                    CASE 
                        WHEN a.jam_keluar IS NOT NULL THEN TIMESTAMPDIFF(SECOND, a.jam_masuk, a.jam_keluar)
                        WHEN a.jam_masuk IS NOT NULL AND a.jam_keluar IS NULL AND a.tanggal < CURDATE() THEN GREATEST(0, TIMESTAMPDIFF(SECOND, a.jam_masuk, '14:00:00')) 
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
        await cloudDb.query(viewRekapBulanan);

        const viewAbsensiHarian = `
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
            ORDER BY a.tanggal DESC, a.jam_masuk DESC;
        `;
        await cloudDb.query(viewAbsensiHarian);
        console.log("✅ Views terbuat di TiDB Cloud");

        // === TRANSFER DATA KARYAWAN ===
        console.log("Memulai transfer data karyawan...");
        const [karyawanList] = await localDb.query('SELECT * FROM karyawan');
        for (const k of karyawanList) {
            await cloudDb.query(
                'INSERT IGNORE INTO karyawan (id_karyawan, nama, jabatan, face_descriptor, foto, tanggal_registrasi) VALUES (?, ?, ?, ?, ?, ?)',
                [k.id_karyawan, k.nama, k.jabatan, k.face_descriptor, k.foto, k.tanggal_registrasi]
            );
        }
        console.log("✅ Berhasil mentransfer " + karyawanList.length + " karyawan");

        // === TRANSFER DATA ABSENSI ===
        console.log("Memulai transfer data absensi...");
        const [absensiList] = await localDb.query('SELECT * FROM absensi');
        for (const a of absensiList) {
            await cloudDb.query(
                'INSERT IGNORE INTO absensi (id_absensi, id_karyawan, tanggal, jam_masuk, jam_keluar, status, keterangan, telat_menit, psw_menit) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
                [a.id_absensi, a.id_karyawan, a.tanggal, a.jam_masuk, a.jam_keluar, a.status, a.keterangan, a.telat_menit, a.psw_menit]
            );
        }
        console.log("✅ Berhasil mentransfer " + absensiList.length + " rekam absensi");

        // === TRANSFER DATA AKUN PEGAWAI ===
        console.log("Memulai transfer data akun pegawai...");
        // Cek dulu apakah tabel akun_pegawai ada isinya di lokal
        try {
            const [akunList] = await localDb.query('SELECT * FROM akun_pegawai');
            for (const ak of akunList) {
                await cloudDb.query(
                    'INSERT IGNORE INTO akun_pegawai (id_akun, id_karyawan, username, password, created_at) VALUES (?, ?, ?, ?, ?)',
                    [ak.id_akun, ak.id_karyawan, ak.username, ak.password, ak.created_at]
                );
            }
            console.log("✅ Berhasil mentransfer " + akunList.length + " akun pegawai");
        } catch(e) {
            console.log("⚠️ Tabel akun_pegawai kosong atau tidak ada di lokal, di-skip.");
        }

        // === TRANSFER DATA REQ UBAH PASSWORD ===
        console.log("Memulai transfer data req ubah password...");
        try {
            const [reqList] = await localDb.query('SELECT * FROM req_ubah_password');
            for (const req of reqList) {
                await cloudDb.query(
                    'INSERT IGNORE INTO req_ubah_password (id_req, id_karyawan, password_baru, status, created_at) VALUES (?, ?, ?, ?, ?)',
                    [req.id_req, req.id_karyawan, req.password_baru, req.status, req.created_at]
                );
            }
            console.log("✅ Berhasil mentransfer " + reqList.length + " req ubah password");
        } catch(e) {
            console.log("⚠️ Tabel req_ubah_password kosong atau tidak ada di lokal, di-skip.");
        }

        console.log("🎉 SEMUA DATA BERHASIL DIMIGRASI KE TiDB Cloud!");

    } catch (err) {
        console.error("❌ Terjadi Error saat migrasi:", err);
    } finally {
        await localDb.end();
        await cloudDb.end();
    }
}

migrate();
