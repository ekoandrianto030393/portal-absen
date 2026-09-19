const fs = require('fs');

try {
  let content = fs.readFileSync('portal.js', 'utf-8');

  // 1. Add getAuthHeader helper
  content = content.replace('const API_BASE = \'/api\';', 
    'const API_BASE = \'/api\';\n\n// Helper fungsi untuk JWT\nfunction getAuthHeader(extraHeaders = {}) {\n    const token = localStorage.getItem(\'pegawai_token\');\n    if (token) {\n        return { \'Authorization\': `Bearer ${token}`, ...extraHeaders };\n    }\n    return extraHeaders;\n}');

  // 2. Add Force Logout
  const forceLogoutCode = `    const session = localStorage.getItem('pegawai_session');
    const token = localStorage.getItem('pegawai_token');
    
    // Paksa Logout jika user punya sesi tapi tidak punya token (Migrasi JWT)
    if (session && !token) {
        localStorage.removeItem('pegawai_session');
        window.location.reload();
        return;
    }`;
  content = content.replace("    const session = localStorage.getItem('pegawai_session');", forceLogoutCode);

  // 3. Update login()
  content = content.replace("localStorage.setItem('pegawai_session', JSON.stringify(data.data));",
    "localStorage.setItem('pegawai_session', JSON.stringify(data.data));\n            localStorage.setItem('pegawai_token', data.token);");

  // 4. Update logout()
  content = content.replace("localStorage.removeItem('pegawai_session');",
    "localStorage.removeItem('pegawai_session');\n    localStorage.removeItem('pegawai_token');");

  // 5. Update hapusAkun
  content = content.replace(
    "fetch(`${API_BASE}/pegawai/akun/${user.id_karyawan}`, {\n            method: 'DELETE'\n        })",
    "fetch(`${API_BASE}/pegawai/akun/${user.id_karyawan}`, {\n            method: 'DELETE',\n            headers: getAuthHeader()\n        })"
  );

  // 6. Update fetch foto user
  content = content.replace(
    "fetch(`${API_BASE}/karyawan/${user.id_karyawan}?_t=${Date.now()}`)",
    "fetch(`${API_BASE}/karyawan/${user.id_karyawan}?_t=${Date.now()}`, { headers: getAuthHeader() })"
  );

  // 7. Update fetch riwayat bulanan
  content = content.replace(
    "fetch(`${API_BASE}/riwayat/rekap/${idKaryawan}?_t=${Date.now()}`)",
    "fetch(`${API_BASE}/riwayat/rekap/${idKaryawan}?_t=${Date.now()}`, { headers: getAuthHeader() })"
  );

  // 8. Update fetch dashboard
  content = content.replace(
    "fetch(`${API_BASE}/pegawai/dashboard/today/${idKaryawan}?_t=${Date.now()}`)",
    "fetch(`${API_BASE}/pegawai/dashboard/today/${idKaryawan}?_t=${Date.now()}`, { headers: getAuthHeader() })"
  );

  // 9. Update rekap bulanan & matrix & history (jika ada)
  content = content.replace(
    "fetch(`${API_BASE}/rekap/bulanan?_t=${Date.now()}`)",
    "fetch(`${API_BASE}/rekap/bulanan?_t=${Date.now()}`, { headers: getAuthHeader() })"
  );

  content = content.replace(
    "fetch(`${API_BASE}/absensi/bulanan/matrix?periode=${periode}&_t=${Date.now()}`, { cache: 'no-store' })",
    "fetch(`${API_BASE}/absensi/bulanan/matrix?periode=${periode}&_t=${Date.now()}`, { cache: 'no-store', headers: getAuthHeader() })"
  );

  content = content.replace(
    "fetch(`${API_BASE}/absensi/history/${idKaryawan}?periode=${periode}&tipe=${tipe}&_t=${Date.now()}`)",
    "fetch(`${API_BASE}/absensi/history/${idKaryawan}?periode=${periode}&tipe=${tipe}&_t=${Date.now()}`, { headers: getAuthHeader() })"
  );

  fs.writeFileSync('portal.js', content, 'utf-8');
  console.log('Update portal.js berhasil');
} catch (e) {
  console.error(e);
}
