const mysql = require('mysql2/promise');
require('dotenv').config();

(async () => {
    try {
        const db = await mysql.createConnection({
            host: process.env.DB_HOST || 'localhost',
            user: process.env.DB_USER || 'root',
            password: process.env.DB_PASSWORD || '',
            database: process.env.DB_NAME || 'biometrik'
        });
        
        console.log("=== akun_pegawai schema ===");
        const [rows1] = await db.query('DESCRIBE akun_pegawai');
        console.log(rows1);
        
        console.log("\n=== req_ubah_password schema ===");
        const [rows2] = await db.query('DESCRIBE req_ubah_password');
        console.log(rows2);
        
        process.exit();
    } catch (e) {
        console.error(e);
        process.exit(1);
    }
})();
