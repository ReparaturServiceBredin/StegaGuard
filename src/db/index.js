'use strict';
const { Pool, types } = require('pg');
const config = require('../config');

// BIGINT (count, bigserial) als Number zurückgeben – Werte bleiben weit unter 2^53
types.setTypeParser(20, (v) => parseInt(v, 10));
// NUMERIC als Number
types.setTypeParser(1700, (v) => parseFloat(v));

const pool = new Pool({ connectionString: config.databaseUrl, max: 10 });

async function query(text, params) {
  return pool.query(text, params);
}

async function one(text, params) {
  const r = await pool.query(text, params);
  return r.rows[0] || null;
}

async function many(text, params) {
  const r = await pool.query(text, params);
  return r.rows;
}

/** Führt fn(client) in einer Transaktion aus. */
async function tx(fn) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const res = await fn(client);
    await client.query('COMMIT');
    return res;
  } catch (e) {
    await client.query('ROLLBACK').catch(() => {});
    throw e;
  } finally {
    client.release();
  }
}

module.exports = { pool, query, one, many, tx };
