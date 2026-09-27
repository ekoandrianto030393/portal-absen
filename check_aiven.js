const mysql = require('mysql2/promise');
require('dotenv').config();

(async () => {
    try {
        const db = await mysql.createConnection({
            host: process.env.CLOUD_DB_HOST,
            port: process.env.CLOUD_DB_PORT,
            user: process.env.CLOUD_DB_USER,
            password: process.env.CLOUD_DB_PASS,
            database: process.env.CLOUD_DB_NAME,
            ssl: { rejectUnauthorized: false }
        });
        
        console.log("=== req_ubah_password (AIVEN) ===");
        const [rows] = await db.query('SELECT * FROM req_ubah_password ORDER BY id_req DESC LIMIT 5');
        console.log(rows);

        console.log("\n=== akun_pegawai (AIVEN) ===");
        const [rows2] = await db.query('SELECT * FROM akun_pegawai ORDER BY created_at DESC LIMIT 5');
        console.log(rows2);
        
        process.exit();
    } catch (e) {
        console.error(e);
        process.exit(1);
    }
})();
