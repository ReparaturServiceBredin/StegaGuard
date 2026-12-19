'use strict';
const { test, before, after } = require('node:test');
const assert = require('node:assert');
const h = require('./helpers');
const jobs = require('../src/services/jobs');

before(h.setup);
after(h.teardown);

const tok = async (name) => (await h.db.one('SELECT qr_token, lat, lng, radius_m, id FROM objects WHERE name = $1', [name]));
const url = (t) => `https://stega.example.de/s/${t}`;

test('Ohne GPS kein Check-in', async () => {
  const s = await h.login('m.schneider');
  const o = await tok('Bürogebäude Neckarbogen');
  const r = await s.post('/api/scan').send({ action: 'check_in', code: url(o.qr_token) });
  assert.strictEqual(r.status, 400);
  assert.strictEqual(r.body.code, 'gps');
});

test('Gefälschter / manipulierter QR-Code wird abgelehnt', async () => {
  const s = await h.login('m.schneider');
  const o = await tok('Bürogebäude Neckarbogen');
  const forged = o.qr_token.slice(0, -2) + (o.qr_token.endsWith('AA') ? 'BB' : 'AA');
  const r = await s.post('/api/scan').send({ action: 'check_in', code: forged, lat: o.lat, lng: o.lng, accuracy: 10 });
  assert.strictEqual(r.status, 400);
  const r2 = await s.post('/api/scan').send({ action: 'check_in', code: 'o.1.abc', lat: o.lat, lng: o.lng, accuracy: 10 });
  assert.strictEqual(r2.status, 400);
});

test('Kompletter Dienst: Check-in, Doppel-Check-in verhindert, Kontrolle, Check-out', async () => {
  const s = await h.login('m.schneider');
  const o = await tok('Lagerhalle Müller');
  let r = await s.post('/api/scan').send({ action: 'check_in', code: url(o.qr_token), lat: o.lat + 0.0003, lng: o.lng, accuracy: 12 });
  assert.strictEqual(r.status, 200, JSON.stringify(r.body));
  assert.strictEqual(r.body.inside, true);
  assert.ok(r.body.distance > 20 && r.body.distance < 50);
  r = await s.post('/api/scan').send({ action: 'check_in', code: url(o.qr_token), lat: o.lat, lng: o.lng, accuracy: 12 });
  assert.strictEqual(r.status, 409);
  assert.strictEqual(r.body.code, 'already_on_duty');

  let st = await s.get('/api/my/status');
  assert.strictEqual(st.body.shift.objectName, 'Lagerhalle Müller');
  assert.strictEqual(st.body.shift.controlIntervalMin, 60);
  const due1 = new Date(st.body.shift.nextControlDueAt);

  const cp = await h.db.one('SELECT qr_token FROM checkpoints WHERE object_id = $1 ORDER BY id LIMIT 1', [o.id]);
  r = await s.post('/api/scan').send({ action: 'control', code: cp.qr_token, lat: o.lat, lng: o.lng, accuracy: 8 });
  assert.strictEqual(r.status, 200, JSON.stringify(r.body));
  assert.ok(r.body.checkpointName);
  r = await s.post('/api/scan').send({ action: 'control', code: cp.qr_token, lat: o.lat, lng: o.lng, accuracy: 8 });
  assert.strictEqual(r.status, 409, 'Doppelter Kontrollscan innerhalb 60s');
  st = await s.get('/api/my/status');
  assert.ok(new Date(st.body.shift.nextControlDueAt) >= due1);

  // falsches Objekt beim Check-out
  const other = await tok('Bürogebäude Neckarbogen');
  r = await s.post('/api/scan').send({ action: 'check_out', code: other.qr_token, lat: other.lat, lng: other.lng, accuracy: 8 });
  assert.strictEqual(r.status, 400);
  assert.strictEqual(r.body.code, 'wrong_object');

  r = await s.post('/api/scan').send({ action: 'check_out', code: url(o.qr_token), lat: o.lat, lng: o.lng, accuracy: 8 });
  assert.strictEqual(r.status, 200);
  st = await s.get('/api/my/status');
  assert.strictEqual(st.body.shift, null);
  const scans = await h.db.many(`SELECT type, user_agent, accuracy_m FROM scans WHERE user_id = (SELECT id FROM users WHERE username='m.schneider') ORDER BY id DESC LIMIT 3`);
  assert.deepStrictEqual(scans.map((x) => x.type), ['check_out', 'control', 'check_in']);
  r = await s.post('/api/scan').send({ action: 'check_out', code: url(o.qr_token), lat: o.lat, lng: o.lng, accuracy: 8 });
  assert.strictEqual(r.status, 409);
  const hist = await s.get('/api/my/shifts');
  assert.ok(hist.body.shifts.length > 0);
});

test('Außerhalb des Radius: gespeichert und markiert (Modus "flag")', async () => {
  const s = await h.login('s.hoffmann');
  const o = await tok('Bürogebäude Neckarbogen');
  const r = await s.post('/api/scan').send({ action: 'check_in', code: o.qr_token, lat: o.lat + 0.01, lng: o.lng, accuracy: 15 });
  assert.strictEqual(r.status, 200);
  assert.strictEqual(r.body.inside, false);
  assert.ok(r.body.distance > 1000);
  const a = await h.db.one(`SELECT * FROM alerts WHERE type = 'outside_radius' ORDER BY id DESC LIMIT 1`);
  assert.match(a.message, /außerhalb/);
});

test('Außerhalb des Radius: blockiert (Modus "block")', async () => {
  const o = await tok('Baustelle Bad Friedrichshall');
  await h.db.query(`UPDATE objects SET geofence_mode = 'block' WHERE id = $1`, [o.id]);
  const s = await h.login('m.schneider');
  const r = await s.post('/api/scan').send({ action: 'check_in', code: o.qr_token, lat: o.lat + 0.02, lng: o.lng, accuracy: 15 });
  assert.strictEqual(r.status, 403);
  assert.strictEqual(r.body.code, 'outside_blocked');
  assert.strictEqual((await s.get('/api/my/status')).body.shift, null);
  const a = await h.db.one(`SELECT * FROM alerts WHERE type = 'blocked_scan' ORDER BY id DESC LIMIT 1`);
  assert.ok(a);
  const ok = await s.post('/api/scan').send({ action: 'check_in', code: o.qr_token, lat: o.lat, lng: o.lng, accuracy: 15 });
  assert.strictEqual(ok.status, 200);
  await s.post('/api/scan').send({ action: 'check_out', code: o.qr_token, lat: o.lat, lng: o.lng, accuracy: 15 });
});

test('Gesperrter / neu erzeugter QR-Code funktioniert nicht mehr', async () => {
  const admin = await h.login('admin');
  const o = await tok('Bürogebäude Neckarbogen');
  await admin.post(`/api/objects/${o.id}/qr/regenerate`).send({});
  const s = await h.login('m.schneider');
  let r = await s.post('/api/scan').send({ action: 'check_in', code: o.qr_token, lat: o.lat, lng: o.lng, accuracy: 15 });
  assert.strictEqual(r.status, 400);
  const fresh = await tok('Bürogebäude Neckarbogen');
  await admin.post(`/api/objects/${o.id}/qr/active`).send({ active: false });
  r = await s.post('/api/scan').send({ action: 'check_in', code: fresh.qr_token, lat: o.lat, lng: o.lng, accuracy: 15 });
  assert.strictEqual(r.status, 400);
  await admin.post(`/api/objects/${o.id}/qr/active`).send({ active: true });
});

test('Subunternehmer-Mitarbeiter darf nur zugewiesene Objekte scannen', async () => {
  const s = await h.login('d.richter'); // Neckar Security: Logistik + Baustelle
  await s.post('/api/auth/privacy').send({ version: (await s.get('/api/me')).body.privacyVersion });
  const o = await tok('Lagerhalle Müller');
  const r = await s.post('/api/scan').send({ action: 'check_in', code: o.qr_token, lat: o.lat, lng: o.lng, accuracy: 15 });
  assert.strictEqual(r.status, 403);
});

test('Ohne Datenschutz-Bestätigung kein Scan', async () => {
  await h.db.query(`UPDATE users SET privacy_accepted_at = NULL WHERE username = 't.becker'`);
  const s = await h.login('t.becker');
  const o = await tok('Bürogebäude Neckarbogen');
  const r = await s.post('/api/scan').send({ action: 'check_in', code: o.qr_token, lat: o.lat, lng: o.lng, accuracy: 15 });
  assert.strictEqual(r.status, 403);
  assert.strictEqual(r.body.code, 'privacy');
});

test('Job: verpasster Kontrollgang und fehlender Check-out erzeugen Warnungen', async () => {
  const s = await h.login('j.koch');
  const o = await tok('Lagerhalle Müller');
  const r = await s.post('/api/scan').send({ action: 'check_in', code: o.qr_token, lat: o.lat, lng: o.lng, accuracy: 15 });
  assert.strictEqual(r.status, 200, JSON.stringify(r.body));
  const uid = (await h.db.one(`SELECT id FROM users WHERE username='j.koch'`)).id;
  // Zeit simulieren: 2h 15min später
  const future = new Date(Date.now() + 135 * 60000);
  const created = await jobs.checkMissedControls(future);
  const missed = await h.db.many(`SELECT * FROM alerts WHERE type='missed_control' AND user_id = $1 AND created_at = $2`, [uid, future]);
  assert.strictEqual(missed.length, 2, `erwartet 2 verpasste Intervalle, erstellt gesamt ${created}`);
  // erneuter Lauf erzeugt keine Duplikate
  await jobs.checkMissedControls(future);
  assert.strictEqual((await h.db.many(`SELECT * FROM alerts WHERE type='missed_control' AND user_id = $1 AND created_at = $2`, [uid, future])).length, 2);

  await jobs.checkMissingCheckouts(new Date(Date.now() + 13 * 3600000));
  const mc = await h.db.many(`SELECT * FROM alerts WHERE type='missing_checkout' AND user_id = $1`, [uid]);
  assert.strictEqual(mc.length, 1);
  await jobs.checkMissingCheckouts(new Date(Date.now() + 14 * 3600000));
  assert.strictEqual((await h.db.many(`SELECT * FROM alerts WHERE type='missing_checkout' AND user_id = $1`, [uid])).length, 1);
});

test('Job: Löschfrist entfernt alte Protokolle', async () => {
  const before = await h.db.one('SELECT count(*)::int AS n FROM shifts');
  const res = await jobs.enforceRetention(new Date(Date.now() + 85 * 86400000)); // Frist 90 Tage, älteste Daten 14 Tage
  const after = await h.db.one('SELECT count(*)::int AS n FROM shifts');
  assert.ok(res.shifts > 0 && after.n < before.n);
  const open = await h.db.one('SELECT count(*)::int AS n FROM shifts WHERE ended_at IS NULL');
  assert.ok(open.n > 0, 'offene Dienste bleiben erhalten');
});
