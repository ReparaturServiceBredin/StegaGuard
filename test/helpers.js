'use strict';
process.env.DATABASE_URL = process.env.TEST_DATABASE_URL || 'postgres://stega:stega@localhost:5432/stegaguard_test';
process.env.DEMO_MODE = 'true';
process.env.PUBLIC_URL = 'https://stega.example.de';
const request = require('supertest');
const db = require('../src/db');
const { migrate } = require('../src/db/migrate');
const { seed } = require('../src/db/seed');
const { createApp } = require('../src/app');
const { DEMO_PASSWORD } = require('../src/db/demo-logins');

let app;
async function setup() {
  await migrate({ log: () => {} });
  await seed({ log: () => {} });
  app = createApp();
  return app;
}

/** Liefert einen eingeloggten supertest-Agenten mit CSRF-Header-Helfern. */
async function login(username, password = DEMO_PASSWORD) {
  const agent = request.agent(app);
  const res = await agent.post('/api/auth/login').set('X-Requested-With', 'StegaGuard').send({ username, password });
  if (res.status !== 200) throw new Error(`Login ${username} fehlgeschlagen: ${res.status} ${JSON.stringify(res.body)}`);
  const wrap = (m) => (url) => agent[m](url).set('X-Requested-With', 'StegaGuard');
  return { agent, get: (url) => agent.get(url), post: wrap('post'), put: wrap('put'), del: wrap('delete') };
}

async function teardown() {
  await db.pool.end();
}

module.exports = { setup, login, teardown, db, request: () => request(app) };
