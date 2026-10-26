require('dotenv').config();
const mysql = require('mysql2/promise');

let isSyncing = false;

async function startSync() {
    console.log("==================================================");
    console.log("🚀 SINKRONISASI OFFLINE-FIRST AKTIF (XAMPP -> AIVEN)");
    console.log("==================================================");

    const runSync = async () => {
        if (isSyncing) return;
        isSyncing = true;

        try {
            // 1. Koneksi ke Lokal
            const localDb = await mysql.createConnection({
                host: process.env.DB_HOST || '127.0.0.1',
                port: process.env.DB_PORT || 3306,
                user: process.env.DB_USER || 'root',
                password: process.env.DB_PASS || '',
                database: process.env.DB_NAME || 'biometrik_absensi_wajah_db',
                dateStrings: true,
                timezone: '+07:00'
            });

            // 2. Koneksi ke Cloud Aiven
            const cloudDb = await mysql.createConnection({
                host: process.env.CLOUD_DB_HOST,
                port: process.env.CLOUD_DB_PORT,
                user: process.env.CLOUD_DB_USER,
                password: process.env.CLOUD_DB_PASS,
                database: process.env.CLOUD_DB_NAME,
                ssl: { rejectUnauthorized: false },
                dateStrings: true,
                timezone: '+07:00'
            });

            const now = new Date().toLocaleString();
            console.log(`[${now}] Memulai sinkronisasi otomatis...`);

            // --- SYNC ABSENSI (60 Hari Terakhir agar data lama yang diubah ikut tersinkron) ---
            const [absensiList] = await localDb.query(
                "SELECT * FROM absensi WHERE tanggal >= CURDATE() - INTERVAL 60 DAY"
            );
            
            let absensiSynced = 0;
            if (absensiList.length > 0) {
                const aValues = absensiList.map(a => [a.id_absensi, a.id_karyawan, a.tanggal, a.jam_masuk, a.jam_keluar, a.status, a.keterangan, a.telat_menit, a.psw_menit]);
                await cloudDb.query(
                    `INSERT INTO absensi (id_absensi, id_karyawan, tanggal, jam_masuk, jam_keluar, status, keterangan, telat_menit, psw_menit) 
                     VALUES ? 
                     ON DUPLICATE KEY UPDATE 
                     jam_masuk = VALUES(jam_masuk), jam_keluar = VALUES(jam_keluar), status = VALUES(status), 
                     keterangan = VALUES(keterangan), telat_menit = VALUES(telat_menit), psw_menit = VALUES(psw_menit)`,
                    [aValues]
                );
                absensiSynced = absensiList.length;
            }

            // --- SYNC KARYAWAN (Jika ada pegawai baru/update foto) ---
            const [karyawanList] = await localDb.query("SELECT * FROM karyawan");
            if (karyawanList.length > 0) {
                const kValues = karyawanList.map(k => [k.id_karyawan, k.nama, k.jabatan, k.face_descriptor, k.foto, k.tanggal_registrasi]);
                await cloudDb.query(
                    `INSERT INTO karyawan (id_karyawan, nama, jabatan, face_descriptor, foto, tanggal_registrasi) 
                     VALUES ? 
                     ON DUPLICATE KEY UPDATE 
                     nama = VALUES(nama), jabatan = VALUES(jabatan), face_descriptor = VALUES(face_descriptor), foto = VALUES(foto)`,
                    [kValues]
                );
            }

            // --- SYNC AKUN PORTAL (per baris, dicocokkan lewat id_karyawan) ---
            // [FIX] Dulu memakai 1 INSERT massal yang membawa id_akun Cloud ke Lokal.
            // id_akun di kedua DB berbeda, sehingga 1 bentrok saja membuat SELURUH statement gagal
            // (dan error-nya disembunyikan) -> akun baru dari Portal tidak pernah muncul di dashboard lokal.
            // Sekarang: Cloud (Portal) = sumber kebenaran akun & password.
            try {
                const norm = (v) => String(v || '').trim().toLowerCase();
                const [akunCloud] = await cloudDb.query("SELECT id_karyawan, username, password, created_at FROM akun_pegawai");
                const [akunLocal] = await localDb.query("SELECT id_akun, id_karyawan, username, password FROM akun_pegawai");
                const [karyawanLokal] = await localDb.query("SELECT id_karyawan FROM karyawan");

                const localKaryawanMap = new Map(karyawanLokal.map(k => [norm(k.id_karyawan), k.id_karyawan]));
                const localAkunMap = new Map(akunLocal.map(a => [norm(a.id_karyawan), a]));
                const cloudAkunSet = new Set(akunCloud.map(a => norm(a.id_karyawan)));

                let akunMasuk = 0, akunUpdate = 0, akunGagal = 0;

                // LANGKAH 1: Cloud -> Lokal
                for (const ak of akunCloud) {
                    const key = norm(ak.id_karyawan);
                    const localId = localKaryawanMap.get(key);
                    if (!localId) continue; // pegawai tidak ada di lokal
                    const existing = localAkunMap.get(key);
                    try {
                        if (existing) {
                            if (existing.username !== ak.username || existing.password !== ak.password) {
                                await localDb.query('UPDATE akun_pegawai SET username = ?, password = ? WHERE id_akun = ?',
                                    [ak.username, ak.password, existing.id_akun]);
                                akunUpdate++;
                            }
                        } else {
                            await localDb.query('INSERT INTO akun_pegawai (id_karyawan, username, password, created_at) VALUES (?, ?, ?, ?)',
                                [localId, ak.username, ak.password, ak.created_at]);
                            akunMasuk++;
                        }
                    } catch (e) {
                        akunGagal++;
                        console.error(`⚠️ Sync akun ${ak.id_karyawan} (${ak.username}) ke lokal gagal: ${e.message}`);
                    }
                }

                // LANGKAH 2: Lokal -> Cloud (hanya akun yang BELUM ada di Cloud, tidak menimpa password Cloud)
                for (const ak of akunLocal) {
                    if (cloudAkunSet.has(norm(ak.id_karyawan))) continue;
                    try {
                        await cloudDb.query('INSERT INTO akun_pegawai (id_karyawan, username, password) VALUES (?, ?, ?)',
                            [ak.id_karyawan, ak.username, ak.password]);
                    } catch (e) {
                        console.error(`⚠️ Sync akun ${ak.id_karyawan} (${ak.username}) ke cloud gagal: ${e.message}`);
                    }
                }

                if (akunMasuk || akunUpdate || akunGagal) {
                    console.log(`👤 Sync akun portal: ${akunMasuk} baru, ${akunUpdate} diperbarui, ${akunGagal} gagal`);
                }
            } catch (e) {
                console.error('⚠️ Sync akun portal error:', e.message);
            }

            // --- SYNC REQ UBAH PASSWORD (AIVEN <-> XAMPP) ---
            try {
                // 1. Kirim status yang sudah 'approved'/'rejected' dari Lokal (XAMPP) ke Cloud (Aiven) TERLEBIH DAHULU
                const [reqSelesaiLokal] = await localDb.query("SELECT * FROM req_ubah_password WHERE status IN ('approved', 'rejected')");
                for (const r of reqSelesaiLokal) {
                    await cloudDb.query(
                        `UPDATE req_ubah_password SET status = ? WHERE id_req = ?`,
                        [r.status, r.id_req]
                    );
                }

                // 2. Baru Tarik permintaan 'pending' dari Cloud (Aiven) ke Lokal (XAMPP)
                const [reqPendingCloud] = await cloudDb.query("SELECT * FROM req_ubah_password WHERE status = 'pending'");
                if (reqPendingCloud.length > 0) {
                    for (const req of reqPendingCloud) {
                        try {
                            await localDb.query(
                                `INSERT INTO req_ubah_password (id_req, id_karyawan, password_baru, status, created_at) 
                                 VALUES (?, ?, ?, ?, ?) 
                                 ON DUPLICATE KEY UPDATE status = VALUES(status)`,
                                [req.id_req, req.id_karyawan, req.password_baru, req.status, req.created_at]
                            );
                        } catch (e) {
                            // console.error(`⚠️ Abaikan req_ubah_password ID ${req.id_req} (Karyawan ${req.id_karyawan} tidak ada di lokal)`);
                        }
                    }
                }
            } catch (e) {
                // Ignore if table doesn't exist yet
            }

            console.log(`✅ Sinkronisasi sukses! (${absensiSynced} data absen ter-update ke Cloud)`);

            await localDb.end();
            await cloudDb.end();

        } catch (error) {
            console.error(`❌ Gagal Sinkronisasi:`, error.message);
        } finally {
            isSyncing = false;
        }
    };

    // Jalankan pertama kali saat server start
    runSync();

    // Looping terus menerus setiap 1 Menit (60.000 ms)
    setInterval(runSync, 60000);
}

startSync();

