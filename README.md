# WebGIS Intensifikasi Kelapa Sawit Rakyat — Kabupaten Lampung Utara

## Identitas Proyek & Kelompok

- **Judul Proyek:** Kesesuaian Lahan, Aksesibilitas Jalan, dan Dinamika Curah Hujan untuk Intensifikasi Kelapa Sawit Rakyat di Kabupaten Lampung Utara
- **Penyusun:**
  1. **Filut Ridho Aji** — NPM `2417051061`
  2. **Rahmad Veri Apriansah** — NPM `2417051036`
- **Program Studi / Kelas:** S1 Ilmu Komputer — Kelas B, Fakultas Matematika dan Ilmu Pengetahuan Alam, **Universitas Lampung**

---

## Latar Belakang & Manfaat Tema

Perkebunan kelapa sawit rakyat di Kabupaten Lampung Utara (luas wilayah **266.678,73 Ha** yang mencakup **23 kecamatan**) menghadapi tantangan utama berupa disparitas produktivitas antarwilayah, jarak angkut Tandan Buah Segar (TBS) ke Pabrik Kelapa Sawit (PKS) yang memengaruhi mutu CPO, serta variabilitas curah hujan bulanan yang dapat memicu defisit air pada musim kemarau.

Aplikasi **WebGIS Full-Stack** berbasis **Node.js + Express + PostgreSQL + Leaflet + Turf.js** ini dibangun untuk:
1. **Memetakan Kesesuaian Lahan & Zona Prioritas Intensifikasi (P1–P4):** Mengintegrasikan hasil analisis 10 tile DEMNAS BIG resolusi 8 meter, peta tanah FAO DSMW, curah hujan, dan aksesibilitas jalan/PKS ke dalam basis data spasial PostgreSQL.
2. **Memantau Dinamika Agroklimat Bulanan:** Menyajikan data curah hujan bulanan asli dari Open-Meteo ERA5-Land (`2025-11` s.d. `2026-10`) secara interaktif menggunakan *Time Slider* dan animasi *Play/Pause*.
3. **Mendukung Pengelolaan Data Spasial Dinamis (CRUD):** Memungkinkan penambahan, pembaruan, dan penghapusan titik lokasi PKS / Unit Koperasi Tani serta data curah hujan langsung melalui antarmuka web dan tersimpan permanen ke PostgreSQL.
4. **Menyediakan Analisis Spasial Langsung di Browser:** Menghitung radius jangkauan pabrik (*Buffer Analysis* `5–25 km`) terhadap sebaran kecamatan & luas lahan Prioritas Intensifikasi serta melakukan query *Point-in-Polygon* dan jarak ke PKS terdekat secara instan.

---

## Daftar Fitur Utama

- **Peta Dasar Tunggal Citra Satelit:** Menggunakan **Esri World Imagery** (bebas API Key, stabil tanpa pemblokiran akses).
- **Peta Multi-Layer & Mode Tematik Dinamis:**
  - **Layer 1 — Koroplet Curah Hujan Bulanan:** Dilengkapi *Time Slider*, tombol *Prev / Play-Pause / Next*, indikator rata-rata kabupaten, kecamatan terbasah/terkering, serta status agroklimat kelapa sawit.
  - **Layer 2 — Zona Prioritas Intensifikasi (P1–P4) & Kesesuaian Lahan (S1–N):** Pengalih mode instan antara *Curah Hujan Bulanan*, *Dominasi Prioritas Intensifikasi*, dan *Dominasi Kesesuaian Lahan*.
  - **Layer 3 — Sebaran Titik PKS & Unit Koperasi:** Dimuat real-time dari tabel PostgreSQL `lokasi_pks` dengan simbol kategori (*PKS Dalam Wilayah*, *PKS Penyangga Perbatasan*, *Unit Koperasi Tani*, *PKS Rakyat / Mini*).
  - **Legenda Dinamis & Popup Interaktif:** Legenda menyesuaikan layer dan mode aktif secara otomatis; popup menampilkan statistik lengkap kecamatan/PKS beserta tombol **Edit**, **Hapus**, dan **Buffer** langsung dari peta.
- **CRUD Data Spasial Berbasis PostgreSQL:**
  - **Kelola Titik PKS / Koperasi:** Tambah titik baru lewat form atau **klik langsung di peta** untuk mengambil koordinat Latitude/Longitude dan mendeteksi kecamatan otomatis, serta Edit & Hapus data tanpa reload halaman.
  - **Kelola Curah Hujan Bulanan:** Tambah, perbarui (*upsert*), filter, dan hapus data curah hujan per kecamatan & periode (`YYYY-MM`) dengan klasifikasi agroklimat otomatis.
- **Analisis & Query Spasial (Turf.js):**
  - **Analisis Buffer / Radius Jangkauan PKS (`5 km` – `25 km`):** Pilih PKS atau titik bebas di peta, gambar poligon buffer, lalu hitung daftar kecamatan terjangkau (% cakupan) dan total luas lahan **Prioritas Intensifikasi (Ha)** di dalam radius tersebut.
  - **Query Titik dalam Wilayah (*Point-in-Polygon*):** Klik titik mana pun di Kabupaten Lampung Utara untuk mendeteksi nama kecamatan, jarak lurus ke PKS terdekat (km), curah hujan bulan aktif, serta profil kesesuaian lahan `S1–N` & prioritas `P1–P4`.

---

## Teknologi yang Digunakan

| Lapisan | Teknologi |
| :--- | :--- |
| **Backend & REST API** | Node.js, Express.js (`express`), `cors`, `dotenv` |
| **Database** | PostgreSQL (`pg` — mendukung lokal maupun `DATABASE_URL` SSL cloud) |
| **Frontend WebGIS** | HTML5, CSS3, Vanilla JavaScript (ES6+), Leaflet.js 1.9.4, Turf.js 6.5.0 |
| **Basemap** | Esri World Imagery (`ArcGIS Online World_Imagery`) |
| **Ekstraksi Data Spasial** | Skrip Python standar + NumPy (`scripts/generate_seed_sql.py`) |

---

## Struktur Folder Proyek

```text
webgis-sawit-lampura/
├── database/
│   └── schema_and_seed.sql     # DDL 3 tabel + seed 23 kecamatan, 10 PKS, 276 curah hujan
├── public/
│   ├── css/
│   │   └── style.css           # Gaya antarmuka dashboard WebGIS responsif
│   ├── js/
│   │   └── app.js              # Logika peta Leaflet, CRUD API, dan analisis Turf.js
│   └── index.html              # Antarmuka utama WebGIS
├── scripts/
│   └── generate_seed_sql.py    # Skrip Python ekstraksi SHP & CSV ke SQL (tanpa PyQGIS)
├── src/
│   ├── db.js                   # Koneksi PostgreSQL Pool (DATABASE_URL SSL & variabel lokal)
│   ├── seed.js                 # Runner opsional impor schema_and_seed.sql via Node.js
│   └── server.js               # Server Express + REST API lengkap
├── .env.example                # Template konfigurasi environment PostgreSQL
├── .gitignore                  # Daftar file/folder yang diabaikan Git
├── package.json                # Manifest proyek & skrip npm
└── README.md                   # Dokumentasi proyek
```

---

## Daftar Endpoint REST API

| Method | Endpoint | Deskripsi |
| :--- | :--- | :--- |
| `GET` | `/api/health` | Cek status koneksi PostgreSQL dan jumlah baris tiap tabel |
| `GET` | `/api/kecamatan` | Mengambil GeoJSON `FeatureCollection` 23 kecamatan + statistik S1–N & P1–P4 |
| `GET` | `/api/curah-hujan` | Mengambil data curah hujan bulanan (mendukung query `?periode=` & `?nama_kecamatan=`) |
| `POST` | `/api/curah-hujan` | Menambah / memperbarui (*upsert*) data curah hujan per kecamatan & periode |
| `PUT` | `/api/curah-hujan/:id` | Memperbarui data curah hujan berdasarkan `id` |
| `DELETE` | `/api/curah-hujan/:id` | Menghapus data curah hujan berdasarkan `id` |
| `GET` | `/api/pks` | Mengambil seluruh daftar titik lokasi PKS & Unit Koperasi |
| `POST` | `/api/pks` | Menambahkan titik PKS / Unit Koperasi baru ke PostgreSQL |
| `PUT` | `/api/pks/:id` | Memperbarui informasi titik PKS berdasarkan `id` |
| `DELETE` | `/api/pks/:id` | Menghapus titik PKS berdasarkan `id` |

---

## Panduan Instalasi Lokal & Impor Database

### 1. Prasyarat
- **Node.js** versi 18 atau lebih baru
- **PostgreSQL** versi 14 atau lebih baru (via PostgreSQL Desktop, Laragon, atau cloud PostgreSQL seperti Neon/Supabase)

### 2. Instalasi Dependensi
```bash
cd webgis-sawit-lampura
npm install
```

### 3. Konfigurasi Environment (`.env`)
Salin `.env.example` menjadi `.env`, lalu sesuaikan kredensial PostgreSQL Anda:

```env
PORT=3000
DB_HOST=localhost
DB_PORT=5432
DB_USER=postgres
DB_PASSWORD=postgres
DB_NAME=webgis_sawit_lampura
DB_SSL=false
```

> **Catatan untuk Cloud Database (Neon / Supabase / Render):** Cukup aktifkan variabel `DATABASE_URL=postgresql://...` dan set `DB_SSL=true`.

### 4. Buat Database & Impor `database/schema_and_seed.sql`

**Opsi A — Menggunakan `psql` (Terminal/CLI):**
```bash
psql -U postgres -c "CREATE DATABASE webgis_sawit_lampura;"
psql -U postgres -d webgis_sawit_lampura -f database/schema_and_seed.sql
```

**Opsi B — Menggunakan pgAdmin 4:**
1. Buat database baru bernama `webgis_sawit_lampura`.
2. Klik kanan database tersebut &rarr; pilih **Query Tool**.
3. Buka file `database/schema_and_seed.sql`, lalu klik tombol **Execute / Run (F5)**.

**Opsi C — Menggunakan Skrip Node.js (`npm run seed`):**
Pastikan database target sudah dibuat dan `.env` sudah dikonfigurasi, lalu jalankan:
```bash
npm run seed
```

### 5. Jalankan Aplikasi WebGIS
```bash
npm start
```
Buka browser dan akses: **`http://localhost:3000`**

---

## Sumber Data Spasial & Atribut

1. **Batas Administrasi 23 Kecamatan Kabupaten Lampung Utara** (RBI / BIG, total luas 266.678,73 Ha).
2. **DEMNAS BIG Resolusi 8 m (10 Tile)** untuk analisis kemiringan lereng.
3. **FAO/UNESCO Digital Soil Map of the World (DSMW)** untuk parameter jenis tanah.
4. **Open-Meteo Historical Weather API (ERA5-Land)** untuk curah hujan bulanan 23 kecamatan periode `2025-11` s.d. `2026-10` (276 baris).
5. **Sebaran 10 Lokasi Pabrik Kelapa Sawit (PKS)** di dalam dan perbatasan Kabupaten Lampung Utara beserta analisis aksesibilitas jaringan jalan.
6. **Esri World Imagery** sebagai peta dasar citra satelit resolusi tinggi.

---

## Link Hosting Publik

> *(Isi tautan berikut setelah aplikasi di-deploy ke Render / Railway / Vercel + Neon / Supabase)*

- **URL Aplikasi WebGIS:** `[https://webgis-sawit-lampura.onrender.com]` *(ganti dengan link deployment aktif)*
- **Repositori GitHub:** `[https://github.com/<username>/webgis-sawit-lampura]` *(ganti dengan link repositori Anda)*

---

## Screenshot Aplikasi

> *(Lampirkan tangkapan layar aplikasi di folder `docs/screenshots/` dan perbarui path di bawah ini)*

1. **Tampilan Utama Peta Multi-Layer & Time Slider Curah Hujan (Esri World Imagery):**
   `![Tampilan Utama WebGIS](docs/screenshots/01_peta_utama_time_slider.png)`
2. **Mode Dominasi Zona Prioritas Intensifikasi & Popup Statistik Kecamatan:**
   `![Zona Prioritas Intensifikasi](docs/screenshots/02_prioritas_intensifikasi.png)`
3. **Fitur CRUD Data PKS & Curah Hujan Tersimpan ke PostgreSQL:**
   `![Panel CRUD Database](docs/screenshots/03_crud_pks_curah_hujan.png)`
4. **Hasil Analisis Spasial Buffer Radius PKS & Query Point-in-Polygon (Turf.js):**
   `![Analisis Buffer dan Point in Polygon](docs/screenshots/04_analisis_buffer_turfjs.png)`
