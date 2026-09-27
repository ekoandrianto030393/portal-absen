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
        
        console.log("=== akun_pegawai for A90 ===");
        const [rows] = await db.query('SELECT * FROM akun_pegawai WHERE id_karyawan = ?', ['A90']);
        console.log(rows);
        
        process.exit();
    } catch (e) {
        console.error(e);
        process.exit(1);
    }
})();
