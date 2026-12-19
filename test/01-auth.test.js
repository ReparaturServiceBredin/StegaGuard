'use strict';
const { test, before, after } = require('node:test');
const assert = require('node:assert');
const h = require('./helpers');

before(h.setup);
after(h.teardown);

test('Login mit falschem Passwort schlägt fehl', async () => {
  const r = await h.request().post('/api/auth/login').set('X-Requested-With', 'StegaGuard').send({ username: 'admin', password: 'falsch' });
  assert.strictEqual(r.status, 401);
});

test('Schreibende Anfragen ohne CSRF-Header werden abgelehnt', async () => {
  const r = await h.request().post('/api/auth/login').send({ username: 'admin', password: 'x' });
  assert.strictEqual(r.status, 403);
});

test('/api/me ohne Login liefert 401', async () => {
  const r = await h.request().get('/api/me');
  assert.strictEqual(r.status, 401);
});

test('Demo-Logins werden öffentlich angezeigt', async () => {
  const r = await h.request().get('/api/public/config');
  assert.strictEqual(r.status, 200);
  assert.ok(r.body.demoLogins.length >= 3);
});

test('Login + /api/me für jede Rolle', async () => {
  for (const [u, role] of [['admin', 'superadmin'], ['nordwacht', 'sub_admin'], ['m.schneider', 'employee']]) {
    const s = await h.login(u);
    const me = await s.get('/api/me');
    assert.strictEqual(me.status, 200);
    assert.strictEqual(me.body.role, role);
  }
});

test('Datenschutzhinweis muss bestätigt werden und wird gespeichert', async () => {
  const s = await h.login('l.wagner');
  let me = await s.get('/api/me');
  assert.strictEqual(me.body.privacyAccepted, false);
  const r = await s.post('/api/auth/privacy').send({ version: me.body.privacyVersion });
  assert.strictEqual(r.status, 200);
  me = await s.get('/api/me');
  assert.strictEqual(me.body.privacyAccepted, true);
  const row = await h.db.one("SELECT privacy_accepted_at FROM users WHERE username='l.wagner'");
  assert.ok(row.privacy_accepted_at);
});

test('Passwort ändern invalidiert andere Sitzungen', async () => {
  const s1 = await h.login('j.koch');
  const s2 = await h.login('j.koch');
  const r = await s1.post('/api/auth/password').send({ currentPassword: 'Demo2026!', newPassword: 'NeuesPasswort1' });
  assert.strictEqual(r.status, 200);
  assert.strictEqual((await s1.get('/api/me')).status, 200);
  assert.strictEqual((await s2.get('/api/me')).status, 401);
  await h.login('j.koch', 'NeuesPasswort1');
});

test('Gesperrtes Konto kann sich nicht anmelden und alte Sitzung endet', async () => {
  const s = await h.login('d.richter');
  await h.db.query("UPDATE users SET active = FALSE WHERE username = 'd.richter'");
  assert.strictEqual((await s.get('/api/me')).status, 401);
  const r = await h.request().post('/api/auth/login').set('X-Requested-With', 'StegaGuard').send({ username: 'd.richter', password: 'Demo2026!' });
  assert.strictEqual(r.status, 403);
  await h.db.query("UPDATE users SET active = TRUE WHERE username = 'd.richter'");
});
