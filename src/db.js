const { Pool } = require('pg');
require('dotenv').config();

/**
 * Konfigurasi koneksi PostgreSQL:
 * 1. Mendukung process.env.DATABASE_URL (untuk cloud hosting: Neon, Supabase, Render, Railway)
 *    dengan deteksi SSL otomatis.
 * 2. Mendukung variabel standar: DB_HOST, DB_PORT, DB_USER, DB_PASSWORD, DB_NAME, DB_SSL.
 */
function buildPoolConfig() {
  const databaseUrl = process.env.DATABASE_URL && process.env.DATABASE_URL.trim();

  if (databaseUrl) {
    const isLocalUrl =
      databaseUrl.includes('localhost') || databaseUrl.includes('127.0.0.1');
    const explicitSsl = process.env.DB_SSL;
    const useSsl =
      explicitSsl !== undefined
        ? explicitSsl.toLowerCase() === 'true'
        : !isLocalUrl || databaseUrl.includes('sslmode=require');

    return {
      connectionString: databaseUrl,
      ssl: useSsl ? { rejectUnauthorized: false } : false,
      max: 10,
      idleTimeoutMillis: 30000,
      connectionTimeoutMillis: 10000,
    };
  }

  const useSsl = (process.env.DB_SSL || 'false').toLowerCase() === 'true';

  return {
    host: process.env.DB_HOST || 'localhost',
    port: parseInt(process.env.DB_PORT || '5432', 10),
    user: process.env.DB_USER || 'postgres',
    password: process.env.DB_PASSWORD || 'postgres',
    database: process.env.DB_NAME || 'webgis_sawit_lampura',
    ssl: useSsl ? { rejectUnauthorized: false } : false,
    max: 10,
    idleTimeoutMillis: 30000,
    connectionTimeoutMillis: 10000,
  };
}

const pool = new Pool(buildPoolConfig());

pool.on('error', (err) => {
  console.error('[PostgreSQL Pool Error]', err.message);
});

async function query(text, params) {
  return pool.query(text, params);
}

module.exports = {
  pool,
  query,
};
