const mysql = require('mysql2/promise');
const crypto = require('crypto');
require('dotenv').config();

function hashPassword(password) {
    return crypto.createHash('sha256').update(password).digest('hex');
}

(async () => {
    try {
        const db = await mysql.createConnection({
            host: process.env.DB_HOST || 'localhost',
            user: process.env.DB_USER || 'root',
            password: process.env.DB_PASSWORD || '',
            database: process.env.DB_NAME || 'biometrik'
        });
        
        console.log("=== Testing Password Reset ===");
        
        const id_test = 'TEST_001';
        const rawPwd1 = 'password123';
        const rawPwd2 = 'rahasia456';
        
        // 1. Bersihkan
        await db.query('DELETE FROM akun_pegawai WHERE id_karyawan = ?', [id_test]);
        await db.query('DELETE FROM karyawan WHERE id_karyawan = ?', [id_test]);
        await db.query('DELETE FROM req_ubah_password WHERE id_karyawan = ?', [id_test]);
        
        // 2. Buat Karyawan
        await db.query('INSERT INTO karyawan (id_karyawan, nama) VALUES (?, ?)', [id_test, 'Test Karyawan']);
        
        // 3. Buat Akun Pegawai (Hash 1)
        await db.query('INSERT INTO akun_pegawai (id_karyawan, username, password) VALUES (?, ?, ?)', 
            [id_test, id_test, hashPassword(rawPwd1)]);
            
        // 4. Test Login 1 (Seharusnya Berhasil)
        let [login1] = await db.query('SELECT * FROM akun_pegawai WHERE id_karyawan = ? AND password = ?', 
            [id_test, hashPassword(rawPwd1)]);
        console.log(`Login 1 dengan password lama (${rawPwd1}):`, login1.length > 0 ? "BERHASIL" : "GAGAL");
        
        // 5. Pegawai request ubah password
        const hashedBaru = hashPassword(rawPwd2);
        const [insertReq] = await db.query("INSERT INTO req_ubah_password (id_karyawan, password_baru, status) VALUES (?, ?, 'pending')", 
            [id_test, hashedBaru]);
        const reqId = insertReq.insertId;
        
        // 6. Admin Approve
        const [reqs] = await db.query("SELECT id_karyawan, password_baru FROM req_ubah_password WHERE id_req = ?", [reqId]);
        const idKaryawan = reqs[0].id_karyawan;
        const pwdBaruHash = reqs[0].password_baru;
        
        const [updateRes] = await db.query('UPDATE akun_pegawai SET password = ? WHERE LOWER(TRIM(id_karyawan)) = LOWER(TRIM(?))', 
            [pwdBaruHash, idKaryawan]);
        console.log(`Update password affected rows: ${updateRes.affectedRows}`);
        
        await db.query("UPDATE req_ubah_password SET status = 'approved' WHERE id_req = ?", [reqId]);
        
        // 7. Test Login 2 (Dengan password baru)
        let [login2] = await db.query('SELECT * FROM akun_pegawai WHERE id_karyawan = ? AND password = ?', 
            [id_test, hashPassword(rawPwd2)]);
        console.log(`Login 2 dengan password baru (${rawPwd2}):`, login2.length > 0 ? "BERHASIL" : "GAGAL");
        
        process.exit();
    } catch (e) {
        console.error(e);
        process.exit(1);
    }
})();
