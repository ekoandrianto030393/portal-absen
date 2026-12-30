// pg_cloud_adapter.js
// Lightweight PostgreSQL adapter matching the mysql2/promise .query() interface
// used by sync_service.js for cloud synchronization.
const { Pool, types } = require('pg');

// Return DATE and TIMESTAMP values as plain strings (matching mysql2 dateStrings: true)
types.setTypeParser(1082, (val) => val); // DATE
types.setTypeParser(1114, (val) => val); // TIMESTAMP
types.setTypeParser(1184, (val) => val); // TIMESTAMPTZ

/**
 * Translate common MySQL query syntax used by sync_service.js into PostgreSQL syntax.
 */
function translateSqlToPostgres(sql) {
    let pgSql = sql;

    // Replace backticks with double quotes (or remove them for simple identifiers)
    pgSql = pgSql.replace(/`/g, '"');

    // CURDATE() - INTERVAL N DAY -> CURRENT_DATE - INTERVAL 'N days'
    pgSql = pgSql.replace(
        /CURDATE\(\)\s*-\s*INTERVAL\s+(\d+)\s+DAY/gi,
        "CURRENT_DATE - INTERVAL '$1 days'"
    );

    // CURDATE() / NOW()
    pgSql = pgSql.replace(/\bCURDATE\(\)/gi, 'CURRENT_DATE');
    pgSql = pgSql.replace(/\bNOW\(\)/gi, 'CURRENT_TIMESTAMP');

    // TIME_FORMAT(col, '%H:%i:%s') -> TO_CHAR(col::time, 'HH24:MI:SS')
    pgSql = pgSql.replace(
        /TIME_FORMAT\(([^,]+),\s*'%H:%i:%s'\)/gi,
        "TO_CHAR($1::time, 'HH24:MI:SS')"
    );
    pgSql = pgSql.replace(
        /TIME_FORMAT\(([^,]+),\s*'%H:%i'\)/gi,
        "TO_CHAR($1::time, 'HH24:MI')"
    );

    // DAYOFWEEK(d) -> (EXTRACT(DOW FROM d)::int + 1)
    pgSql = pgSql.replace(/DAYOFWEEK\(([^)]+)\)/gi, '(EXTRACT(DOW FROM $1)::int + 1)');

    // IF(cond, a, b) -> CASE WHEN cond THEN a ELSE b END
    pgSql = pgSql.replace(/\bIF\(\s*([^,()]+(?:\([^)]*\))?[^,]*)\s*,\s*([^,]+)\s*,\s*([^)]+)\s*\)/gi, 'CASE WHEN $1 THEN $2 ELSE $3 END');

    // FROM_UNIXTIME(x) -> to_timestamp((x)::double precision)
    pgSql = pgSql.replace(/FROM_UNIXTIME\(\s*([^)]+)\s*\)/gi, 'to_timestamp(($1)::double precision)');

    // DATE_FORMAT(col, '%Y-%m-%d %H:%i:%s') -> TO_CHAR(col, 'YYYY-MM-DD HH24:MI:SS')
    pgSql = pgSql.replace(
        /DATE_FORMAT\(([^,]+),\s*'%Y-%m-%d %H:%i:%s'\)/gi,
        "TO_CHAR($1, 'YYYY-MM-DD HH24:MI:SS')"
    );
    pgSql = pgSql.replace(
        /DATE_FORMAT\(([^,]+),\s*'%Y-%m-%d'\)/gi,
        "TO_CHAR($1, 'YYYY-MM-DD')"
    );

    // UNIX_TIMESTAMP(col) -> EXTRACT(EPOCH FROM col)::BIGINT
    pgSql = pgSql.replace(
        /UNIX_TIMESTAMP\(([^)]+)\)/gi,
        'EXTRACT(EPOCH FROM $1)::BIGINT'
    );

    // INSERT IGNORE INTO -> INSERT INTO ... ON CONFLICT DO NOTHING
    const isInsertIgnore = /^\s*INSERT\s+IGNORE\s+INTO/i.test(pgSql);
    if (isInsertIgnore) {
        pgSql = pgSql.replace(/^\s*INSERT\s+IGNORE\s+INTO/i, 'INSERT INTO');
        if (!/ON\s+CONFLICT/i.test(pgSql)) {
            pgSql = pgSql.replace(/;?\s*$/, ' ON CONFLICT DO NOTHING');
        }
    }

    // ON DUPLICATE KEY UPDATE col = VALUES(col), ... -> ON CONFLICT (pk) DO UPDATE SET col = EXCLUDED.col, ...
    const dupKeyMatch = pgSql.match(/INSERT\s+INTO\s+"?(\w+)"?[\s\S]*?ON\s+DUPLICATE\s+KEY\s+UPDATE\s+([\s\S]+)$/i);
    if (dupKeyMatch) {
        const tableName = dupKeyMatch[1].toLowerCase();
        const pkMap = {
            karyawan: 'id_karyawan',
            karyawan_deleted: 'id_karyawan',
            absensi: 'id_karyawan, tanggal',
            absensi_deleted: 'id_karyawan, tanggal',
            akun_pegawai: 'id_karyawan',
            akun_pegawai_deleted: 'id_karyawan',
            req_ubah_password: 'id',
            permintaan_jadwal_libur: 'kode_permintaan',
            permintaan_jadwal_libur_deleted: 'kode_permintaan',
            akses_scan_portal: 'id_karyawan',
            broadcast_pengumuman: 'kode_broadcast',
            broadcast_pengumuman_deleted: 'kode_broadcast',
            jadwal_shift_pegawai: 'id_karyawan',
            audit_logs: 'kode_log',
            permintaan_koreksi_scan: 'kode_koreksi',
            permintaan_koreksi_scan_deleted: 'kode_koreksi',
            catatan_kehadiran: 'id_catatan',
            catatan_kehadiran_deleted: 'id_catatan'
        };
        const pkCols = pkMap[tableName];
        if (pkCols) {
            let updateClause = dupKeyMatch[2].replace(/;?\s*$/, '');
            // VALUES(col) -> EXCLUDED.col
            updateClause = updateClause.replace(/VALUES\(\s*"?(\w+)"?\s*\)/gi, 'EXCLUDED.$1');
            // Disambiguate COALESCE(EXCLUDED.col, col) -> COALESCE(EXCLUDED.col, table.col)
            updateClause = updateClause.replace(
                /COALESCE\(\s*EXCLUDED\.(\w+)\s*,\s*"?(\w+)"?\s*\)/gi,
                `COALESCE(EXCLUDED.$1, ${tableName}.$2)`
            );
            // Disambiguate GREATEST(col, EXCLUDED.col) -> GREATEST(table.col, EXCLUDED.col)
            updateClause = updateClause.replace(
                /GREATEST\(\s*"?(\w+)"?\s*,\s*EXCLUDED\.(\w+)\s*\)/gi,
                `GREATEST(${tableName}.$1, EXCLUDED.$2)`
            );
            pgSql = pgSql.replace(
                /ON\s+DUPLICATE\s+KEY\s+UPDATE[\s\S]+$/i,
                `ON CONFLICT (${pkCols}) DO UPDATE SET ${updateClause}`
            );
        }
    }

    // Replace positional ? placeholders with $1, $2, ...
    let paramIndex = 0;
    let inSingleQuote = false;
    let out = '';
    for (let i = 0; i < pgSql.length; i++) {
        const ch = pgSql[i];
        if (ch === "'" && pgSql[i - 1] !== '\\') {
            inSingleQuote = !inSingleQuote;
            out += ch;
        } else if (ch === '?' && !inSingleQuote) {
            paramIndex++;
            out += `$${paramIndex}`;
        } else {
            out += ch;
        }
    }

    return out;
}

/**
 * Create a PostgreSQL cloud connection wrapper compatible with sync_service.js.
 */
function createPgCloudAdapter(config) {
    const pool = new Pool({
        host: config.host,
        port: parseInt(config.port, 10) || 5432,
        user: config.user,
        password: config.password,
        database: config.database || 'defaultdb',
        ssl: config.ssl === false ? false : { rejectUnauthorized: false },
        max: 5,
        idleTimeoutMillis: 15000,
        connectionTimeoutMillis: 10000
    });

    return {
        isPostgres: true,
        async query(sql, params = []) {
            const pgSql = translateSqlToPostgres(sql);
            const result = await pool.query(pgSql, params);
            return [
                result.rows,
                {
                    affectedRows: result.rowCount,
                    fields: result.fields
                }
            ];
        },
        async end() {
            await pool.end();
        }
    };
}

/**
 * Create a callback-compatible PostgreSQL pool wrapper matching mysql2's pool interface
 * used by server.js (supports pool.query(sql, [params], cb), pool.getConnection(cb), pool.on).
 */
function createPgCallbackPool(config) {
    const pool = new Pool({
        host: config.host,
        port: parseInt(config.port, 10) || 5432,
        user: config.user,
        password: config.password,
        database: config.database || 'defaultdb',
        ssl: config.ssl === false ? false : { rejectUnauthorized: false },
        max: config.connectionLimit || 10,
        idleTimeoutMillis: 15000,
        connectionTimeoutMillis: 10000
    });

    const runQuery = (sql, params, cb) => {
        if (typeof params === 'function') {
            cb = params;
            params = [];
        }
        const pgSql = translateSqlToPostgres(sql);
        const promise = pool.query(pgSql, params || [])
            .then((result) => {
                const rows = result.rows;
                if (cb) cb(null, rows, result.fields);
                return [rows, { affectedRows: result.rowCount, fields: result.fields }];
            })
            .catch((err) => {
                if (cb) cb(err);
                else throw err;
            });
        return cb ? undefined : promise;
    };

    return {
        isPostgres: true,
        on() {
            // No-op for mysql2 'connection' event hooks
        },
        query: runQuery,
        promise() {
            return {
                query: (sql, params = []) => runQuery(sql, params)
            };
        },
        getConnection(cb) {
            pool.connect()
                .then((client) => {
                    const wrapped = {
                        isPostgres: true,
                        query(sql, params, qCb) {
                            if (typeof params === 'function') {
                                qCb = params;
                                params = [];
                            }
                            const pgSql = translateSqlToPostgres(sql);
                            client.query(pgSql, params || [])
                                .then((result) => qCb && qCb(null, result.rows, result.fields))
                                .catch((err) => qCb && qCb(err));
                        },
                        release() {
                            client.release();
                        }
                    };
                    cb(null, wrapped);
                })
                .catch((err) => cb(err));
        },
        end(cb) {
            pool.end()
                .then(() => cb && cb(null))
                .catch((err) => cb && cb(err));
        }
    };
}

/**
 * Create all required sync tables in PostgreSQL (idempotent CREATE TABLE IF NOT EXISTS).
 */
async function ensurePostgresSchemas(db) {
    const statements = [
        `CREATE TABLE IF NOT EXISTS karyawan (
            id_karyawan VARCHAR(50) PRIMARY KEY,
            nama VARCHAR(150) NOT NULL DEFAULT '',
            jabatan VARCHAR(150) DEFAULT '',
            face_descriptor TEXT,
            foto BYTEA,
            tanggal_registrasi TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
            no_urut INT DEFAULT 0,
            updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
        )`,
        `CREATE TABLE IF NOT EXISTS karyawan_deleted (
            id_karyawan VARCHAR(50) PRIMARY KEY,
            deleted_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
        )`,
        `CREATE TABLE IF NOT EXISTS absensi (
            id_karyawan VARCHAR(50) NOT NULL,
            tanggal DATE NOT NULL,
            jam_masuk VARCHAR(20) DEFAULT NULL,
            jam_keluar VARCHAR(20) DEFAULT NULL,
            status VARCHAR(50) DEFAULT NULL,
            keterangan TEXT,
            telat_menit INT DEFAULT 0,
            psw_menit INT DEFAULT 0,
            foto_masuk TEXT,
            foto_keluar TEXT,
            updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
            PRIMARY KEY (id_karyawan, tanggal)
        )`,
        `CREATE TABLE IF NOT EXISTS absensi_deleted (
            id_karyawan VARCHAR(50) NOT NULL,
            tanggal DATE NOT NULL,
            deleted_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
            PRIMARY KEY (id_karyawan, tanggal)
        )`,
        `CREATE TABLE IF NOT EXISTS akun_pegawai (
            id_karyawan VARCHAR(50) PRIMARY KEY,
            username VARCHAR(100) UNIQUE,
            password VARCHAR(255) NOT NULL DEFAULT '',
            role VARCHAR(30) DEFAULT 'pegawai',
            aktif SMALLINT DEFAULT 1,
            created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
            updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
        )`,
        `CREATE TABLE IF NOT EXISTS akun_pegawai_deleted (
            id_karyawan VARCHAR(50) PRIMARY KEY,
            deleted_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
        )`,
        `CREATE TABLE IF NOT EXISTS req_ubah_password (
            id_req SERIAL PRIMARY KEY,
            id_karyawan VARCHAR(50) NOT NULL,
            password_baru VARCHAR(255) DEFAULT NULL,
            status VARCHAR(30) DEFAULT 'pending',
            created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
            tanggal_request TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
            updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
        )`,
        `CREATE TABLE IF NOT EXISTS permintaan_jadwal_libur (
            id SERIAL PRIMARY KEY,
            kode_permintaan VARCHAR(80) NOT NULL UNIQUE,
            id_karyawan VARCHAR(50) NOT NULL,
            nama VARCHAR(150) DEFAULT '',
            jabatan VARCHAR(150) DEFAULT '',
            jenis_pengajuan VARCHAR(20) NOT NULL DEFAULT 'LIBUR',
            tanggal_diajukan DATE NOT NULL,
            hari_diajukan VARCHAR(20) NOT NULL DEFAULT '',
            tahun_diajukan INT NOT NULL DEFAULT 2026,
            jam_masuk VARCHAR(10) DEFAULT NULL,
            jam_pulang VARCHAR(10) DEFAULT NULL,
            keterangan TEXT,
            status VARCHAR(20) NOT NULL DEFAULT 'pending',
            catatan_admin VARCHAR(255) DEFAULT NULL,
            tanggal_kirim TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
            updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
        )`,
        `CREATE TABLE IF NOT EXISTS permintaan_jadwal_libur_deleted (
            kode_permintaan VARCHAR(80) PRIMARY KEY,
            deleted_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
        )`,
        `CREATE TABLE IF NOT EXISTS akses_scan_portal (
            id_karyawan VARCHAR(50) PRIMARY KEY,
            aktif SMALLINT DEFAULT 0,
            hari_diizinkan VARCHAR(100) DEFAULT '',
            tanggal_khusus VARCHAR(20) DEFAULT NULL,
            mode_kehadiran VARCHAR(30) DEFAULT 'SCAN_FULL_HADIR',
            keterangan_default VARCHAR(255) DEFAULT 'Jadwal Libur Mingguan (Tetap Masuk via Portal)',
            updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
        )`,
        `CREATE TABLE IF NOT EXISTS broadcast_pengumuman (
            kode_broadcast VARCHAR(80) PRIMARY KEY,
            kategori VARCHAR(50) NOT NULL DEFAULT 'INFO PENTING',
            judul VARCHAR(160) DEFAULT '',
            pesan TEXT NOT NULL,
            target_jabatan VARCHAR(100) DEFAULT 'ALL',
            tampil_portal SMALLINT NOT NULL DEFAULT 1,
            aktif SMALLINT NOT NULL DEFAULT 1,
            dibuat_oleh VARCHAR(80) DEFAULT 'Admin Kepegawaian',
            created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
            updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
        )`,
        `CREATE TABLE IF NOT EXISTS broadcast_pengumuman_deleted (
            kode_broadcast VARCHAR(80) PRIMARY KEY,
            deleted_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
        )`,
        `CREATE TABLE IF NOT EXISTS jadwal_shift_pegawai (
            id_karyawan VARCHAR(50) PRIMARY KEY,
            shift_code VARCHAR(20) NOT NULL DEFAULT 'PAGI',
            unit_kerja VARCHAR(100) DEFAULT '',
            catatan VARCHAR(255) DEFAULT '',
            updated_by VARCHAR(80) DEFAULT 'Admin',
            updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
        )`,
        `CREATE TABLE IF NOT EXISTS audit_logs (
            kode_log VARCHAR(80) PRIMARY KEY,
            aksi VARCHAR(100) NOT NULL,
            detail TEXT,
            kategori VARCHAR(30) DEFAULT 'emerald',
            pelaku VARCHAR(80) DEFAULT 'Admin',
            sumber VARCHAR(30) DEFAULT 'DASHBOARD',
            created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
        )`,
        `CREATE TABLE IF NOT EXISTS permintaan_koreksi_scan (
            id SERIAL PRIMARY KEY,
            kode_koreksi VARCHAR(80) NOT NULL UNIQUE,
            id_karyawan VARCHAR(50) NOT NULL,
            nama VARCHAR(150) DEFAULT '',
            jabatan VARCHAR(150) DEFAULT '',
            jenis_lupa VARCHAR(30) NOT NULL DEFAULT 'LUPA_PULANG',
            tanggal_absen DATE NOT NULL,
            hari_absen VARCHAR(20) NOT NULL DEFAULT '',
            tahun_absen INT NOT NULL DEFAULT 2026,
            jam_masuk_ajuan VARCHAR(10) DEFAULT NULL,
            jam_pulang_ajuan VARCHAR(10) DEFAULT NULL,
            jam_masuk_lama VARCHAR(10) DEFAULT NULL,
            jam_pulang_lama VARCHAR(10) DEFAULT NULL,
            alasan TEXT NOT NULL,
            status VARCHAR(20) NOT NULL DEFAULT 'pending',
            catatan_admin VARCHAR(255) DEFAULT NULL,
            tanggal_kirim TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
            updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
        )`,
        `CREATE TABLE IF NOT EXISTS permintaan_koreksi_scan_deleted (
            kode_koreksi VARCHAR(80) PRIMARY KEY,
            deleted_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
        )`,
        `CREATE TABLE IF NOT EXISTS catatan_kehadiran (
            id_catatan VARCHAR(80) PRIMARY KEY,
            id_karyawan VARCHAR(50) NOT NULL,
            tanggal DATE NOT NULL,
            tipe_pola VARCHAR(50) DEFAULT 'masuk_pulang',
            jam_masuk VARCHAR(20) DEFAULT NULL,
            jam_keluar_sementara VARCHAR(20) DEFAULT NULL,
            jam_kembali VARCHAR(20) DEFAULT NULL,
            jam_pulang VARCHAR(20) DEFAULT NULL,
            keterangan TEXT,
            dicatat_oleh VARCHAR(100) DEFAULT 'Admin',
            kategori VARCHAR(50) DEFAULT 'LAINNYA',
            isi_catatan TEXT,
            status VARCHAR(30) DEFAULT 'pending',
            created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
            updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
        )`,
        `CREATE TABLE IF NOT EXISTS catatan_kehadiran_deleted (
            id_catatan VARCHAR(80) PRIMARY KEY,
            deleted_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
        )`,
        `CREATE TABLE IF NOT EXISTS konfigurasi_payroll (
            id INT PRIMARY KEY DEFAULT 1,
            config_json TEXT,
            updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
        )`
    ];

    for (const stmt of statements) {
        await db.query(stmt);
    }
    // Upgrade columns on existing tables safely
    const alterStatements = [
        `ALTER TABLE karyawan ALTER COLUMN foto TYPE BYTEA USING foto::bytea`,
        `ALTER TABLE karyawan ADD COLUMN IF NOT EXISTS nip VARCHAR(50) DEFAULT ''`,
        `ALTER TABLE karyawan ADD COLUMN IF NOT EXISTS status_kepegawaian VARCHAR(30) DEFAULT 'PNS'`,
        `ALTER TABLE karyawan ADD COLUMN IF NOT EXISTS golongan VARCHAR(10) DEFAULT 'III'`,
        `ALTER TABLE karyawan ADD COLUMN IF NOT EXISTS ptkp VARCHAR(10) DEFAULT 'TK/0'`,
        `ALTER TABLE karyawan ADD COLUMN IF NOT EXISTS jenis_ketenagaan VARCHAR(40) DEFAULT ''`,
        `ALTER TABLE karyawan ADD COLUMN IF NOT EXISTS pendidikan VARCHAR(40) DEFAULT ''`,
        `ALTER TABLE karyawan ADD COLUMN IF NOT EXISTS tugas_admin VARCHAR(40) DEFAULT ''`,
        `ALTER TABLE karyawan ADD COLUMN IF NOT EXISTS jml_program INT DEFAULT 0`,
        `ALTER TABLE karyawan ADD COLUMN IF NOT EXISTS tmt_kerja DATE NULL`,
        `ALTER TABLE karyawan ADD COLUMN IF NOT EXISTS is_penugasan_khusus SMALLINT DEFAULT 0`,
        `ALTER TABLE karyawan ADD COLUMN IF NOT EXISTS gaji_pokok_custom BIGINT NULL`,
        `ALTER TABLE karyawan ADD COLUMN IF NOT EXISTS tunjangan_custom BIGINT NULL`,
        `ALTER TABLE karyawan ADD COLUMN IF NOT EXISTS total_admin INT DEFAULT 0`,
        `ALTER TABLE absensi ADD COLUMN IF NOT EXISTS id_absensi SERIAL`,
        `ALTER TABLE akun_pegawai ADD COLUMN IF NOT EXISTS id_akun SERIAL`,
        `ALTER TABLE akun_pegawai ADD COLUMN IF NOT EXISTS created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP`,
        `ALTER TABLE req_ubah_password ADD COLUMN IF NOT EXISTS created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP`,
        `ALTER TABLE req_ubah_password ADD COLUMN IF NOT EXISTS id_req SERIAL`,
        `ALTER TABLE catatan_kehadiran ADD COLUMN IF NOT EXISTS tipe_pola VARCHAR(50) DEFAULT 'masuk_pulang'`,
        `ALTER TABLE catatan_kehadiran ADD COLUMN IF NOT EXISTS jam_masuk VARCHAR(20) DEFAULT NULL`,
        `ALTER TABLE catatan_kehadiran ADD COLUMN IF NOT EXISTS jam_keluar_sementara VARCHAR(20) DEFAULT NULL`,
        `ALTER TABLE catatan_kehadiran ADD COLUMN IF NOT EXISTS jam_kembali VARCHAR(20) DEFAULT NULL`,
        `ALTER TABLE catatan_kehadiran ADD COLUMN IF NOT EXISTS jam_pulang VARCHAR(20) DEFAULT NULL`,
        `ALTER TABLE catatan_kehadiran ADD COLUMN IF NOT EXISTS keterangan TEXT`,
        `ALTER TABLE catatan_kehadiran ADD COLUMN IF NOT EXISTS dicatat_oleh VARCHAR(100) DEFAULT 'Admin'`
    ];
    for (const alter of alterStatements) {
        await db.query(alter).catch(() => {});
    }

    // Create views used by server.js endpoints when running on PostgreSQL
    await db.query(`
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
        ORDER BY a.tanggal DESC, (a.jam_masuk IS NULL) DESC, a.jam_masuk DESC
    `).catch(() => {});

    console.log('✅ Skema tabel Cloud PostgreSQL siap (CREATE TABLE IF NOT EXISTS).');
}

module.exports = { createPgCloudAdapter, createPgCallbackPool, ensurePostgresSchemas, translateSqlToPostgres };
