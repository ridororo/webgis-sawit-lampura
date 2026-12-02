const fs = require('fs');
const path = require('path');
const { pool } = require('./db');

async function runSeed() {
  const sqlPath = path.join(__dirname, '..', 'database', 'schema_and_seed.sql');
  console.log(`[Seed] Membaca skrip SQL: ${sqlPath}`);
  const sql = fs.readFileSync(sqlPath, 'utf8');

  const client = await pool.connect();
  try {
    console.log('[Seed] Menjalankan pembuatan skema & impor data ke PostgreSQL...');
    await client.query(sql);

    const [kecRes, pksRes, chRes] = await Promise.all([
      client.query('SELECT COUNT(*)::int AS total FROM kecamatan'),
      client.query('SELECT COUNT(*)::int AS total FROM lokasi_pks'),
      client.query('SELECT COUNT(*)::int AS total FROM curah_hujan_bulanan'),
    ]);

    console.log('[Seed] Impor berhasil!');
    console.log(`  - kecamatan           : ${kecRes.rows[0].total} baris`);
    console.log(`  - lokasi_pks          : ${pksRes.rows[0].total} baris`);
    console.log(`  - curah_hujan_bulanan : ${chRes.rows[0].total} baris`);
  } finally {
    client.release();
    await pool.end();
  }
}

runSeed().catch((err) => {
  console.error('[Seed] Gagal menjalankan seed database:', err.message);
  process.exit(1);
});
