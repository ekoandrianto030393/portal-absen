// Auto-fetch Nama Instansi dari server.js (.env)
document.addEventListener('DOMContentLoaded', async () => {
    try {
        const response = await fetch('/api/config');
        const result = await response.json();
        
        if (result.success && result.config) {
            const { nama_instansi, lokasi_instansi } = result.config;
            
            // Ubah semua elemen dengan class dynamic-instansi-nama
            const elementsNama = document.querySelectorAll('.dynamic-instansi-nama');
            elementsNama.forEach(el => {
                // Khusus untuk elemen god-title-main yang pakai data-text
                if (el.hasAttribute('data-text')) {
                    el.setAttribute('data-text', nama_instansi);
                }
                // Jika elemen menggunakan <br> seperti di scan.html (PRESENSI<br>BIOMETRIK),
                // kita hanya mengubah jika elemen tersebut hanya berisi nama instansi biasa,
                // Namun untuk judul PRESENSI BIOMETRIK kita biarkan statis, yang dinamis adalah PUSKESMAS WANA nya.
                el.textContent = nama_instansi;
            });
            
            // Ubah elemen terpisah (Prefix = Kata Pertama, Suffix = Sisanya)
            // Berguna untuk desain logo sidebar (misal: PUSKESMAS KARYA TANI -> PUSKESMAS di atas, KARYA TANI di bawah)
            const elementsPrefix = document.querySelectorAll('.dynamic-instansi-nama-prefix');
            const elementsSuffix = document.querySelectorAll('.dynamic-instansi-nama-suffix');
            if (elementsPrefix.length > 0 || elementsSuffix.length > 0) {
                const words = nama_instansi.trim().split(' ');
                // Ambil kata pertama untuk prefix
                const prefix = words.length > 1 ? words.shift() : nama_instansi;
                // Sisa kata digabung dengan spasi lalu ditambah spasinya jadi T E K S (karena tracking di css)
                const suffix = words.join(' ');
                
                // Tambahkan spasi antar huruf untuk suffix (W A N A -> W A N A) agar estetik
                const splitSuffix = suffix.split('').join(' ');
                
                elementsPrefix.forEach(el => el.textContent = prefix.toUpperCase());
                elementsSuffix.forEach(el => el.textContent = splitSuffix.toUpperCase());
            }

            // Ubah semua elemen dengan class dynamic-instansi-lokasi
            const elementsLokasi = document.querySelectorAll('.dynamic-instansi-lokasi');
            elementsLokasi.forEach(el => {
                el.textContent = lokasi_instansi;
            });

            // Set Title Window Browser
            document.title = `Sistem Biometrik - ${nama_instansi}`;
        }
    } catch (error) {
        console.error("Gagal mengambil konfigurasi instansi:", error);
    }
});
