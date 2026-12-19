'use strict';
const { test, before, after } = require('node:test');
const assert = require('node:assert');
const h = require('./helpers');

before(h.setup);
after(h.teardown);

test('Superadmin: Filiale, Objekt, Kontrollpunkt anlegen + Audit-Log', async () => {
  const s = await h.login('admin');
  const b = await s.post('/api/branches').send({ name: 'Filiale Test', address: 'Teststr. 1' });
  assert.strictEqual(b.status, 201);
  const o = await s.post('/api/objects').send({ branch_id: b.body.id, name: 'Testobjekt', lat: 49.14, lng: 9.21, radius_m: 150, control_interval_min: 30 });
  assert.strictEqual(o.status, 201, JSON.stringify(o.body));
  const cp = await s.post(`/api/objects/${o.body.id}/checkpoints`).send({ name: 'Tor West' });
  assert.strictEqual(cp.status, 201);
  const detail = await s.get(`/api/objects/${o.body.id}`);
  assert.strictEqual(detail.body.checkpoints.length, 1);
  assert.strictEqual(detail.body.qr_token, undefined, 'Token darf nicht über JSON herausgegeben werden');
  const audit = await s.get('/api/audit?entity=object');
  assert.ok(audit.body.some((a) => a.action === 'create' && a.entity_id === String(o.body.id)));
});

test('Validierung: ungültige Koordinaten werden abgelehnt', async () => {
  const s = await h.login('admin');
  const r = await s.post('/api/objects').send({ branch_id: 1, name: 'X', lat: 200, lng: 9, radius_m: 100 });
  assert.strictEqual(r.status, 400);
});

test('QR-Code: PNG, PDF, Neu-Erzeugung ändert Token', async () => {
  const s = await h.login('admin');
  const png = await s.get('/api/objects/1/qr.png');
  assert.strictEqual(png.status, 200);
  assert.strictEqual(png.headers['content-type'], 'image/png');
  const before = await h.db.one('SELECT qr_token FROM objects WHERE id = 1');
  assert.match(before.qr_token, /^o\.[A-Za-z0-9_-]{24}\.[A-Za-z0-9_-]{16}$/);
  await s.post('/api/objects/1/qr/regenerate').send({});
  const afterRow = await h.db.one('SELECT qr_token FROM objects WHERE id = 1');
  assert.notStrictEqual(before.qr_token, afterRow.qr_token);
  const pdf = await s.get('/api/qr.pdf?objects=1').buffer(true).parse((res, cb) => { const c = []; res.on('data', (d) => c.push(d)); res.on('end', () => cb(null, Buffer.concat(c))); });
  assert.strictEqual(pdf.status, 200);
  assert.strictEqual(pdf.body.subarray(0, 4).toString(), '%PDF');
});

test('Subunternehmer-Admin sieht nur zugewiesene Objekte und eigene Mitarbeiter', async () => {
  const s = await h.login('neckarsec');
  const objs = await s.get('/api/objects');
  assert.deepStrictEqual(objs.body.map((o) => o.name).sort(), ['Baustelle Bad Friedrichshall', 'Logistikzentrum Neckarsulm']);
  const users = await s.get('/api/users');
  assert.ok(users.body.length === 2 && users.body.every((u) => u.subcontractor_name === 'Neckar Security Service'));
  // fremdes Objekt
  const lager = await h.db.one("SELECT id FROM objects WHERE name = 'Lagerhalle Müller'");
  assert.strictEqual((await s.get(`/api/objects/${lager.id}`)).status, 404);
  assert.strictEqual((await s.get(`/api/objects/${lager.id}/qr.png`)).status, 404);
  // keine Superadmin-Funktionen
  assert.strictEqual((await s.post('/api/branches').send({ name: 'x' })).status, 403);
  assert.strictEqual((await s.get('/api/subcontractors')).status, 403);
  assert.strictEqual((await s.get('/api/audit')).status, 403);
});

test('Subunternehmer-Admin legt eigenen Mitarbeiter an, sperrt ihn, kann keine fremden ändern', async () => {
  const s = await h.login('nordwacht');
  const r = await s.post('/api/users').send({ username: 'nw.neu', password: 'Startpasswort1', display_name: 'Neu Mitarbeiter', role: 'superadmin', subcontractor_id: 2 });
  assert.strictEqual(r.status, 201);
  assert.strictEqual(r.body.role, 'employee', 'Rolle wird erzwungen');
  const sub = await h.db.one("SELECT id FROM subcontractors WHERE name LIKE 'Nordwacht%'");
  assert.strictEqual(r.body.subcontractor_id, sub.id);
  assert.strictEqual((await s.post(`/api/users/${r.body.id}/active`).send({ active: false })).status, 200);
  const login = await h.request().post('/api/auth/login').set('X-Requested-With', 'StegaGuard').send({ username: 'nw.neu', password: 'Startpasswort1' });
  assert.strictEqual(login.status, 403);
  const fremd = await h.db.one("SELECT id FROM users WHERE username = 'l.wagner'");
  assert.strictEqual((await s.post(`/api/users/${fremd.id}/active`).send({ active: false })).status, 404);
  const admin = await h.db.one("SELECT id FROM users WHERE username = 'admin'");
  assert.strictEqual((await s.post(`/api/users/${admin.id}/password`).send({ password: 'Hacked12345' })).status, 404);
});

test('Mitarbeiter hat keinen Zugriff auf Verwaltung', async () => {
  const s = await h.login('m.schneider');
  assert.strictEqual((await s.get('/api/objects')).status, 403);
  assert.strictEqual((await s.get('/api/users')).status, 403);
});

test('Subunternehmer mit Zuweisungen und Admin-Zugang anlegen', async () => {
  const s = await h.login('admin');
  const r = await s.post('/api/subcontractors').send({ name: 'Test Security', branch_ids: [1], object_ids: [3], admin_username: 'testsec', admin_password: 'Testsec12345' });
  assert.strictEqual(r.status, 201, JSON.stringify(r.body));
  const list = await s.get('/api/subcontractors');
  const t = list.body.find((x) => x.name === 'Test Security');
  assert.deepStrictEqual(t.branch_ids, [1]);
  assert.deepStrictEqual(t.object_ids, [3]);
  const sa = await h.login('testsec', 'Testsec12345');
  const me = await sa.get('/api/me');
  assert.strictEqual(me.body.mustChangePassword, true);
});

test('Löschen mit Abhängigkeiten wird verhindert', async () => {
  const s = await h.login('admin');
  assert.strictEqual((await s.del('/api/objects/1')).status, 400);
  assert.strictEqual((await s.del('/api/branches/1')).status, 400);
});

test('Einstellungen: Änderung des Datenschutztexts erhöht Version', async () => {
  const s = await h.login('admin');
  const cur = (await s.get('/api/settings')).body;
  const r = await s.put('/api/settings').send({ ...cur, privacy_text: cur.privacy_text + '\nErgänzung.', retention_days: 60 });
  assert.strictEqual(r.status, 200);
  assert.strictEqual(r.body.privacy_version, cur.privacy_version + 1);
  assert.strictEqual(r.body.retention_days, 60);
  const e = await h.login('m.schneider');
  assert.strictEqual((await e.get('/api/me')).body.privacyAccepted, false);
});
