const path = require('path');
const express = require('express');
const cors = require('cors');
require('dotenv').config();

const db = require('./db');

const app = express();
const PORT = parseInt(process.env.PORT || '3000', 10);

app.use(cors());
app.use(express.json({ limit: '5mb' }));
app.use(express.static(path.join(__dirname, '..', 'public')));

// ---------------------------------------------------------------------------
// Helper klasifikasi agroklimat kelapa sawit & dominasi kelas spasial
// ---------------------------------------------------------------------------
function classifyRainfall(mm) {
  const val = Number(mm);
  if (val < 50) return 'Defisit Air / Kering (S3-N)';
  if (val < 100) return 'Agak Kering / Margin (S2-S3)';
  if (val <= 250) return 'Optimal Sawit (S1)';
  return 'Basah / Tinggi (S1-S2)';
}

function getDominantSuitability(row) {
  const entries = [
    { key: 'S1', label: 'S1 - Sangat Sesuai', val: Number(row.luas_s1_ha) },
    { key: 'S2', label: 'S2 - Cukup Sesuai', val: Number(row.luas_s2_ha) },
    { key: 'S3', label: 'S3 - Sesuai Marginal', val: Number(row.luas_s3_ha) },
    { key: 'N', label: 'N - Tidak Sesuai', val: Number(row.luas_n_ha) },
  ];
  entries.sort((a, b) => b.val - a.val);
  return entries[0];
}

function getDominantPriority(row) {
  const entries = [
    { code: 1, label: 'Prioritas 1 (Sangat Tinggi)', val: Number(row.luas_p1_ha) },
    { code: 2, label: 'Prioritas 2 (Tinggi)', val: Number(row.luas_p2_ha) },
    { code: 3, label: 'Prioritas 3 (Sedang)', val: Number(row.luas_p3_ha) },
    { code: 4, label: 'Prioritas 4 (Rendah)', val: Number(row.luas_p4_ha) },
  ];
  entries.sort((a, b) => b.val - a.val);
  return entries[0];
}

function formatDbError(err, fallbackMsg) {
  console.error('[API Error]', err);
  if (err.code === 'ECONNREFUSED' || err.code === 'ENOTFOUND' || err.code === '28P01') {
    return {
      status: 503,
      body: {
        success: false,
        error:
          'Koneksi ke database PostgreSQL gagal. Periksa konfigurasi .env dan pastikan layanan PostgreSQL aktif serta database/schema_and_seed.sql sudah diimpor.',
        detail: err.message,
      },
    };
  }
  if (err.code === '42P01') {
    return {
      status: 500,
      body: {
        success: false,
        error:
          'Tabel belum tersedia di database PostgreSQL. Silakan impor database/schema_and_seed.sql (atau jalankan npm run seed).',
        detail: err.message,
      },
    };
  }
  if (err.code === '23505') {
    return {
      status: 409,
      body: {
        success: false,
        error: 'Data duplikat sudah ada di database.',
        detail: err.detail || err.message,
      },
    };
  }
  return {
    status: 500,
    body: {
      success: false,
      error: fallbackMsg || 'Terjadi kesalahan pada server.',
      detail: err.message,
    },
  };
}

// ---------------------------------------------------------------------------
// 0. Health Check & Ringkasan Status Database
// ---------------------------------------------------------------------------
app.get('/api/health', async (_req, res) => {
  try {
    const [kecRes, pksRes, chRes] = await Promise.all([
      db.query('SELECT COUNT(*)::int AS total, COALESCE(SUM(luas_ha), 0)::float AS total_luas_ha FROM kecamatan'),
      db.query('SELECT COUNT(*)::int AS total FROM lokasi_pks'),
      db.query('SELECT COUNT(*)::int AS total FROM curah_hujan_bulanan'),
    ]);

    res.json({
      success: true,
      status: 'connected',
      database: 'PostgreSQL',
      counts: {
        kecamatan: kecRes.rows[0].total,
        total_luas_ha: Number(kecRes.rows[0].total_luas_ha.toFixed(2)),
        lokasi_pks: pksRes.rows[0].total,
        curah_hujan_bulanan: chRes.rows[0].total,
      },
    });
  } catch (err) {
    const { status, body } = formatDbError(err, 'Gagal memeriksa kesehatan database.');
    res.status(status).json(body);
  }
});

// ---------------------------------------------------------------------------
// 1. GET /api/kecamatan — Data Spasial 23 Kecamatan (GeoJSON FeatureCollection)
// ---------------------------------------------------------------------------
app.get('/api/kecamatan', async (_req, res) => {
  try {
    const sql = `
      SELECT
        kode_kec,
        nama_kecamatan,
        luas_ha::float AS luas_ha,
        luas_s1_ha::float AS luas_s1_ha,
        luas_s2_ha::float AS luas_s2_ha,
        luas_s3_ha::float AS luas_s3_ha,
        luas_n_ha::float AS luas_n_ha,
        luas_p1_ha::float AS luas_p1_ha,
        luas_p2_ha::float AS luas_p2_ha,
        luas_p3_ha::float AS luas_p3_ha,
        luas_p4_ha::float AS luas_p4_ha,
        geom_geojson
      FROM kecamatan
      ORDER BY kode_kec ASC
    `;
    const result = await db.query(sql);

    let totalLuasHa = 0;
    const features = result.rows.map((row) => {
      totalLuasHa += Number(row.luas_ha);
      const geometry =
        typeof row.geom_geojson === 'string'
          ? JSON.parse(row.geom_geojson)
          : row.geom_geojson;

      const domSuit = getDominantSuitability(row);
      const domPrio = getDominantPriority(row);

      return {
        type: 'Feature',
        properties: {
          kode_kec: row.kode_kec,
          nama_kecamatan: row.nama_kecamatan,
          luas_ha: Number(row.luas_ha),
          luas_s1_ha: Number(row.luas_s1_ha),
          luas_s2_ha: Number(row.luas_s2_ha),
          luas_s3_ha: Number(row.luas_s3_ha),
          luas_n_ha: Number(row.luas_n_ha),
          luas_p1_ha: Number(row.luas_p1_ha),
          luas_p2_ha: Number(row.luas_p2_ha),
          luas_p3_ha: Number(row.luas_p3_ha),
          luas_p4_ha: Number(row.luas_p4_ha),
          luas_prioritas_utama_ha: Number((Number(row.luas_p1_ha) + Number(row.luas_p2_ha)).toFixed(2)),
          dominan_kesesuaian: domSuit.key,
          dominan_kesesuaian_label: domSuit.label,
          dominan_prioritas: domPrio.code,
          dominan_prioritas_label: domPrio.label,
        },
        geometry,
      };
    });

    res.json({
      type: 'FeatureCollection',
      count: features.length,
      total_luas_ha: Number(totalLuasHa.toFixed(2)),
      features,
    });
  } catch (err) {
    const { status, body } = formatDbError(err, 'Gagal mengambil data spasial kecamatan.');
    res.status(status).json(body);
  }
});

// ---------------------------------------------------------------------------
// 2. CRUD /api/curah-hujan — Data Curah Hujan Bulanan per Kecamatan
// ---------------------------------------------------------------------------
app.get('/api/curah-hujan', async (req, res) => {
  try {
    const { periode, nama_kecamatan } = req.query;
    const conditions = [];
    const params = [];

    if (periode && periode.trim()) {
      params.push(periode.trim());
      conditions.push(`periode = $${params.length}`);
    }
    if (nama_kecamatan && nama_kecamatan.trim()) {
      params.push(nama_kecamatan.trim());
      conditions.push(`LOWER(nama_kecamatan) = LOWER($${params.length})`);
    }

    const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
    const sql = `
      SELECT id, nama_kecamatan, periode, ch_mm::float AS ch_mm, status_iklim
      FROM curah_hujan_bulanan
      ${whereClause}
      ORDER BY periode ASC, nama_kecamatan ASC
    `;

    const result = await db.query(sql, params);
    const periods = [...new Set(result.rows.map((r) => r.periode))].sort();

    res.json({
      success: true,
      count: result.rows.length,
      periods,
      data: result.rows,
    });
  } catch (err) {
    const { status, body } = formatDbError(err, 'Gagal mengambil data curah hujan bulanan.');
    res.status(status).json(body);
  }
});

app.post('/api/curah-hujan', async (req, res) => {
  try {
    const { nama_kecamatan, periode, ch_mm, status_iklim } = req.body;

    if (!nama_kecamatan || !String(nama_kecamatan).trim()) {
      return res.status(400).json({ success: false, error: 'Nama kecamatan wajib diisi.' });
    }
    if (!periode || !/^\d{4}-(0[1-9]|1[0-2])$/.test(String(periode).trim())) {
      return res
        .status(400)
        .json({ success: false, error: 'Format periode harus YYYY-MM (contoh: 2026-11).' });
    }
    const chVal = Number(ch_mm);
    if (Number.isNaN(chVal) || chVal < 0 || chVal > 3000) {
      return res
        .status(400)
        .json({ success: false, error: 'Curah hujan (ch_mm) harus berupa angka 0 s.d. 3000 mm.' });
    }

    const finalStatus =
      status_iklim && String(status_iklim).trim()
        ? String(status_iklim).trim()
        : classifyRainfall(chVal);

    const sql = `
      INSERT INTO curah_hujan_bulanan (nama_kecamatan, periode, ch_mm, status_iklim)
      VALUES ($1, $2, $3, $4)
      ON CONFLICT (nama_kecamatan, periode)
      DO UPDATE SET ch_mm = EXCLUDED.ch_mm, status_iklim = EXCLUDED.status_iklim
      RETURNING id, nama_kecamatan, periode, ch_mm::float AS ch_mm, status_iklim
    `;
    const result = await db.query(sql, [
      String(nama_kecamatan).trim(),
      String(periode).trim(),
      Number(chVal.toFixed(2)),
      finalStatus,
    ]);

    res.status(201).json({
      success: true,
      message: 'Data curah hujan bulanan berhasil disimpan ke database.',
      data: result.rows[0],
    });
  } catch (err) {
    const { status, body } = formatDbError(err, 'Gagal menyimpan data curah hujan.');
    res.status(status).json(body);
  }
});

app.put('/api/curah-hujan/:id', async (req, res) => {
  try {
    const id = parseInt(req.params.id, 10);
    if (Number.isNaN(id)) {
      return res.status(400).json({ success: false, error: 'ID curah hujan tidak valid.' });
    }

    const { nama_kecamatan, periode, ch_mm, status_iklim } = req.body;
    if (!nama_kecamatan || !String(nama_kecamatan).trim()) {
      return res.status(400).json({ success: false, error: 'Nama kecamatan wajib diisi.' });
    }
    if (!periode || !/^\d{4}-(0[1-9]|1[0-2])$/.test(String(periode).trim())) {
      return res
        .status(400)
        .json({ success: false, error: 'Format periode harus YYYY-MM (contoh: 2026-10).' });
    }
    const chVal = Number(ch_mm);
    if (Number.isNaN(chVal) || chVal < 0 || chVal > 3000) {
      return res
        .status(400)
        .json({ success: false, error: 'Curah hujan (ch_mm) harus berupa angka 0 s.d. 3000 mm.' });
    }

    const finalStatus =
      status_iklim && String(status_iklim).trim()
        ? String(status_iklim).trim()
        : classifyRainfall(chVal);

    const sql = `
      UPDATE curah_hujan_bulanan
      SET nama_kecamatan = $1,
          periode = $2,
          ch_mm = $3,
          status_iklim = $4
      WHERE id = $5
      RETURNING id, nama_kecamatan, periode, ch_mm::float AS ch_mm, status_iklim
    `;
    const result = await db.query(sql, [
      String(nama_kecamatan).trim(),
      String(periode).trim(),
      Number(chVal.toFixed(2)),
      finalStatus,
      id,
    ]);

    if (result.rows.length === 0) {
      return res.status(404).json({ success: false, error: 'Data curah hujan tidak ditemukan.' });
    }

    res.json({
      success: true,
      message: 'Data curah hujan bulanan berhasil diperbarui.',
      data: result.rows[0],
    });
  } catch (err) {
    const { status, body } = formatDbError(err, 'Gagal memperbarui data curah hujan.');
    res.status(status).json(body);
  }
});

app.delete('/api/curah-hujan/:id', async (req, res) => {
  try {
    const id = parseInt(req.params.id, 10);
    if (Number.isNaN(id)) {
      return res.status(400).json({ success: false, error: 'ID curah hujan tidak valid.' });
    }

    const result = await db.query(
      'DELETE FROM curah_hujan_bulanan WHERE id = $1 RETURNING id, nama_kecamatan, periode',
      [id]
    );

    if (result.rows.length === 0) {
      return res.status(404).json({ success: false, error: 'Data curah hujan tidak ditemukan.' });
    }

    res.json({
      success: true,
      message: 'Data curah hujan bulanan berhasil dihapus.',
      data: result.rows[0],
    });
  } catch (err) {
    const { status, body } = formatDbError(err, 'Gagal menghapus data curah hujan.');
    res.status(status).json(body);
  }
});

// ---------------------------------------------------------------------------
// 3. /api/pks — Data Lokasi Pabrik Kelapa Sawit (PKS)
// ---------------------------------------------------------------------------
app.get('/api/pks', async (_req, res) => {
  try {
    const sql = `
      SELECT
        id,
        nama_pks,
        kategori,
        kecamatan,
        kapasitas_ton_jam::float AS kapasitas_ton_jam,
        status_operasional,
        latitude::float AS latitude,
        longitude::float AS longitude,
        keterangan,
        created_at
      FROM lokasi_pks
      ORDER BY id ASC
    `;
    const result = await db.query(sql);

    res.json({
      success: true,
      count: result.rows.length,
      data: result.rows,
    });
  } catch (err) {
    const { status, body } = formatDbError(err, 'Gagal mengambil data lokasi PKS.');
    res.status(status).json(body);
  }
});

app.post('/api/pks', async (req, res) => {
  try {
    const {
      nama_pks,
      kategori,
      kecamatan,
      kapasitas_ton_jam,
      status_operasional,
      latitude,
      longitude,
      keterangan,
    } = req.body;

    if (!nama_pks || !String(nama_pks).trim()) {
      return res.status(400).json({ success: false, error: 'Nama Pabrik Kelapa Sawit (PKS) wajib diisi.' });
    }
    if (!kecamatan || !String(kecamatan).trim()) {
      return res.status(400).json({ success: false, error: 'Nama kecamatan wajib diisi.' });
    }

    const lat = Number(latitude);
    const lon = Number(longitude);
    const kap = kapasitas_ton_jam !== undefined && kapasitas_ton_jam !== '' ? Number(kapasitas_ton_jam) : 30;

    if (Number.isNaN(lat) || lat < -90 || lat > 90) {
      return res.status(400).json({ success: false, error: 'Latitude tidak valid (-90 s.d. 90).' });
    }
    if (Number.isNaN(lon) || lon < -180 || lon > 180) {
      return res.status(400).json({ success: false, error: 'Longitude tidak valid (-180 s.d. 180).' });
    }
    if (Number.isNaN(kap) || kap < 0 || kap > 500) {
      return res
        .status(400)
        .json({ success: false, error: 'Kapasitas (ton/jam) harus berupa angka 0 s.d. 500.' });
    }

    const sql = `
      INSERT INTO lokasi_pks (
        nama_pks, kategori, kecamatan, kapasitas_ton_jam,
        status_operasional, latitude, longitude, keterangan
      )
      VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
      RETURNING
        id, nama_pks, kategori, kecamatan,
        kapasitas_ton_jam::float AS kapasitas_ton_jam,
        status_operasional, latitude::float AS latitude,
        longitude::float AS longitude, keterangan, created_at
    `;
    const result = await db.query(sql, [
      String(nama_pks).trim(),
      String(kategori || 'PKS Dalam Wilayah').trim(),
      String(kecamatan).trim(),
      Number(kap.toFixed(2)),
      String(status_operasional || 'Beroperasi Aktif').trim(),
      Number(lat.toFixed(6)),
      Number(lon.toFixed(6)),
      String(keterangan || '').trim(),
    ]);

    res.status(201).json({
      success: true,
      message: 'Titik Pabrik Kelapa Sawit (PKS) berhasil disimpan.',
      data: result.rows[0],
    });
  } catch (err) {
    const { status, body } = formatDbError(err, 'Gagal menambahkan titik PKS.');
    res.status(status).json(body);
  }
});

app.put('/api/pks/:id', async (req, res) => {
  try {
    const id = parseInt(req.params.id, 10);
    if (Number.isNaN(id)) {
      return res.status(400).json({ success: false, error: 'ID PKS tidak valid.' });
    }

    const {
      nama_pks,
      kategori,
      kecamatan,
      kapasitas_ton_jam,
      status_operasional,
      latitude,
      longitude,
      keterangan,
    } = req.body;

    if (!nama_pks || !String(nama_pks).trim()) {
      return res.status(400).json({ success: false, error: 'Nama Pabrik Kelapa Sawit (PKS) wajib diisi.' });
    }
    if (!kecamatan || !String(kecamatan).trim()) {
      return res.status(400).json({ success: false, error: 'Nama kecamatan wajib diisi.' });
    }

    const lat = Number(latitude);
    const lon = Number(longitude);
    const kap = kapasitas_ton_jam !== undefined && kapasitas_ton_jam !== '' ? Number(kapasitas_ton_jam) : 30;

    if (Number.isNaN(lat) || lat < -90 || lat > 90) {
      return res.status(400).json({ success: false, error: 'Latitude tidak valid (-90 s.d. 90).' });
    }
    if (Number.isNaN(lon) || lon < -180 || lon > 180) {
      return res.status(400).json({ success: false, error: 'Longitude tidak valid (-180 s.d. 180).' });
    }
    if (Number.isNaN(kap) || kap < 0 || kap > 500) {
      return res
        .status(400)
        .json({ success: false, error: 'Kapasitas (ton/jam) harus berupa angka 0 s.d. 500.' });
    }

    const sql = `
      UPDATE lokasi_pks
      SET nama_pks = $1,
          kategori = $2,
          kecamatan = $3,
          kapasitas_ton_jam = $4,
          status_operasional = $5,
          latitude = $6,
          longitude = $7,
          keterangan = $8
      WHERE id = $9
      RETURNING
        id, nama_pks, kategori, kecamatan,
        kapasitas_ton_jam::float AS kapasitas_ton_jam,
        status_operasional, latitude::float AS latitude,
        longitude::float AS longitude, keterangan, created_at
    `;
    const result = await db.query(sql, [
      String(nama_pks).trim(),
      String(kategori || 'PKS Dalam Wilayah').trim(),
      String(kecamatan).trim(),
      Number(kap.toFixed(2)),
      String(status_operasional || 'Beroperasi Aktif').trim(),
      Number(lat.toFixed(6)),
      Number(lon.toFixed(6)),
      String(keterangan || '').trim(),
      id,
    ]);

    if (result.rows.length === 0) {
      return res.status(404).json({ success: false, error: 'Data PKS tidak ditemukan.' });
    }

    res.json({
      success: true,
      message: 'Data titik PKS berhasil diperbarui di database.',
      data: result.rows[0],
    });
  } catch (err) {
    const { status, body } = formatDbError(err, 'Gagal memperbarui data PKS.');
    res.status(status).json(body);
  }
});

app.delete('/api/pks/:id', async (req, res) => {
  try {
    const id = parseInt(req.params.id, 10);
    if (Number.isNaN(id)) {
      return res.status(400).json({ success: false, error: 'ID PKS tidak valid.' });
    }

    const result = await db.query(
      'DELETE FROM lokasi_pks WHERE id = $1 RETURNING id, nama_pks',
      [id]
    );

    if (result.rows.length === 0) {
      return res.status(404).json({ success: false, error: 'Data PKS tidak ditemukan.' });
    }

    res.json({
      success: true,
      message: 'Titik PKS berhasil dihapus dari database.',
      data: result.rows[0],
    });
  } catch (err) {
    const { status, body } = formatDbError(err, 'Gagal menghapus titik PKS.');
    res.status(status).json(body);
  }
});

// Fallback halaman utama WebGIS
app.get('*', (req, res, next) => {
  if (req.path.startsWith('/api/')) {
    return res.status(404).json({ success: false, error: 'Endpoint API tidak ditemukan.' });
  }
  return res.sendFile(path.join(__dirname, '..', 'public', 'index.html'));
});

app.listen(PORT, () => {
  console.log(`=================================================================`);
  console.log(` WebGIS Sawit Lampung Utara berjalan di http://localhost:${PORT}`);
  console.log(`=================================================================`);
});
