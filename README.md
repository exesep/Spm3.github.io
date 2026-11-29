# HT/FLASH

Firmware flasher untuk HT Quansheng UV-K5 series, jalan sepenuhnya di browser lewat Web Serial. Tidak ada upload, tidak ada backend, tidak ada akun.

![HT/FLASH](docs/preview.png)

## Yang didukung

| Radio | Bootloader | Status |
| --- | --- | --- |
| UV-K5, UV-K5(8), UV-K6 | 2.x – 4.x (DP32G030) | Didukung |
| UV-K5 V3, UV-K1 | 7.x (PY32F071) | Tidak didukung — pakai [UV Studio](https://armel.github.io/uvstudio/) |
| UV-K5 V2, UV-K6 V2 | 1.x (PY32F030) | Tidak didukung |
| UV-5R Plus | 5.x | Tidak didukung (protokol terenkripsi) |

Yang ditulis adalah **raw firmware `.bin`** (atau `.raw`, 50–60 KB), bukan file update vendor yang packed/encrypted. File 64 KB ditolak; vector table aneh memblokir flash. **Custom firmware tidak wajib punya tag `k5_*`** selama binary valid; missing tag `k5_*` tidak memblokir.

## Menjalankan

Web Serial butuh secure context. `localhost` dihitung aman, jadi cukup:

```bash
cd htflash
python3 -m http.server 8080
```

Buka **http://localhost:8080** di Chrome atau Edge desktop. Firefox dan Safari belum mendukung Web Serial.

Untuk deploy, upload folder ini ke static hosting HTTPS apa pun (Netlify, Vercel, Cloudflare Pages, GitHub Pages). Tidak ada build step.

## Cara pakai

1. Backup EEPROM/kalibrasi radio dulu (pakai k5prog atau UV Studio). Tool ini tidak bisa membaca atau mem-backup EEPROM.
2. Pastikan baterai di atas 50% dan kabel programming terpasang dengan benar.
3. Matikan radio. Tahan **PTT**, lalu nyalakan. Layar tetap gelap — itu bootloader mode.
4. Klik **Connect USB**, pilih port serial kabel (CH340/CP210x/FTDI).
5. Pilih file `.bin` / `.raw` lewat tombol **Browse files** atau drag & drop.
6. Cek SHA-256, ukuran, dan vector table. Klik **Flash firmware**, centang konfirmasi, tulis.
7. Setelah selesai, matikan dan nyalakan radio seperti biasa.

Jangan cabut kabel atau matikan radio selama proses tulis. Tidak ada tombol batal setelah block pertama dikirim.

## Mode virtual

Klik **Run virtual demo** untuk mencoba seluruh alur tanpa hardware. Tool akan membuat image demo 57 KB, menjalankan bootloader simulasi, menulis ke memori, lalu memverifikasi hasilnya byte-for-byte. Tidak ada traffic USB.

## Batasan

- Hanya protokol bootloader K5 2.x–4.x. Bukan DFU USB-C V3, bukan protokol EEPROM, bukan firmware packed vendor.
- Tidak ada read-back setelah flash. Yang diverifikasi hanya CRC frame dan acknowledgment tiap block dari bootloader.
- Tidak ada recovery mode. Kalau radio brick, pulihkan dengan tool vendor/k5prog dan backup yang benar.
- Tidak ada download firmware dari internet. Semua file dipilih dari komputer.
- UI berbahasa Inggris; kode dan komentar berbahasa Inggris.

## Struktur

```
index.html              Markup + inline SVG
assets/style.css        Desain, layout, responsive
assets/app.js           UI state, file handling, connect, flash flow
assets/k5.js            Frame K5, CRC16, Web Serial, mock bootloader
assets/firmware.js      Validasi .bin / .raw, SHA-256, vector table, demo image
assets/fonts/           Instrument Sans + IBM Plex Mono (self-hosted)
```

Protokol diimplementasikan dari [k5prog](https://github.com/sq5bpf/k5prog) oleh Jacek Lipkowski (SQ5BPF), GPL-3.0. Project ini tidak berafiliasi dengan Quansheng.

Font self-hosted: [Instrument Sans](https://fonts.google.com/specimen/Instrument+Sans) dan [IBM Plex Mono](https://fonts.google.com/specimen/IBM+Plex+Mono), lisensi OFL 1.1 (lihat `assets/fonts/`).

## Lisensi

Project ini dilisensikan **GPL-3.0** (`LICENSE`), sama seperti k5prog, karena implementasi protokolnya mengacu pada source tersebut. Lihat <https://www.gnu.org/licenses/gpl-3.0.html>.
