'use strict';
const { test, before, after } = require('node:test');
const assert = require('node:assert');
const h = require('./helpers');
const { tokenUrl } = require('../src/services/qr');

before(h.setup);
after(h.teardown);

const uid = async (username) => (await h.db.one('SELECT id FROM users WHERE username = $1', [username])).id;
const obj = (name) => h.db.one('SELECT id, qr_token, lat, lng FROM objects WHERE name = $1', [name]);

test('Stempel-PIN: nur mit Passwort, keine einfachen PINs', async () => {
  const e = await h.login('m.schneider');
  let r = await e.post('/api/my/pin').send({ pin: '7391', password: 'falsch' });
  assert.strictEqual(r.status, 400);
  r = await e.post('/api/my/pin').send({ pin: '1234', password: 'Demo2026!' });
  assert.strictEqual(r.status, 400);
  r = await e.post('/api/my/pin').send({ pin: '1111', password: 'Demo2026!' });
  assert.strictEqual(r.status, 400);
  r = await e.post('/api/my/pin').send({ pin: '7391', password: 'Demo2026!' });
  assert.strictEqual(r.status, 200);
  assert.strictEqual((await e.get('/api/me')).body.hasPin, true);
});

test('Kollegen-Handy: Identifizieren mit PIN, Scan wird dem Kollegen zugeordnet und gekennzeichnet; Ticket nur einmal', async () => {
  const buero = await obj('Bürogebäude Neckarbogen');
  const fischer = await h.login('a.fischer'); // ist laut Demo im Dienst, ihr Handy dient als Ersatzgerät
  let r = await fischer.post('/api/terminal/identify').send({ identifier: 'm.schneider', pin: '0000' });
  assert.strictEqual(r.status, 400);
  r = await fischer.post('/api/terminal/identify').send({ identifier: 'HF-001', pin: '7391' }); // Personalnummer geht auch
  assert.strictEqual(r.status, 200, JSON.stringify(r.body));
  assert.strictEqual(r.body.name, 'Markus Schneider');
  assert.strictEqual(r.body.onDuty, null);
  const ticket = r.body.ticket;
  r = await fischer.post('/api/terminal/scan').send({ ticket, action: 'check_in', code: tokenUrl(buero.qr_token), lat: buero.lat, lng: buero.lng, accuracy: 9 });
  assert.strictEqual(r.status, 200, JSON.stringify(r.body));
  assert.strictEqual(r.body.employeeName, 'Markus Schneider');
  const sc = await h.db.one(`SELECT sc.source, sc.via_user_id, s.user_id FROM scans sc JOIN shifts s ON s.id = sc.shift_id WHERE sc.shift_id = $1`, [r.body.shiftId]);
  assert.strictEqual(sc.source, 'proxy');
  assert.strictEqual(sc.via_user_id, await uid('a.fischer'));
  assert.strictEqual(sc.user_id, await uid('m.schneider'));
  // Ticket kann nicht erneut benutzt werden
  r = await fischer.post('/api/terminal/scan').send({ ticket, action: 'control', code: tokenUrl(buero.qr_token), lat: buero.lat, lng: buero.lng });
  assert.strictEqual(r.status, 400);
  assert.strictEqual(r.body.code, 'ticket');
  // Ticket eines anderen Geräts wird abgelehnt
  const koch = await h.login('j.koch');
  r = await koch.post('/api/terminal/scan').send({ ticket, action: 'control', code: tokenUrl(buero.qr_token), lat: buero.lat, lng: buero.lng });
  assert.strictEqual(r.status, 400);
  // Admin sieht im Protokoll die Kennzeichnung
  const a = await h.login('admin');
  const det = await a.get(`/api/shifts/${r.body.shiftId || (await h.db.one('SELECT id FROM shifts WHERE user_id = $1 AND ended_at IS NULL', [await uid('m.schneider')])).id}`);
  assert.strictEqual(det.body.scans[0].source, 'proxy');
  assert.strictEqual(det.body.scans[0].via_name, 'Anna Fischer');
});

test('PIN-Sperre nach 5 Fehlversuchen; Admin kann PIN neu setzen', async () => {
  const koch = await h.login('j.koch');
  for (let i = 0; i < 5; i++) {
    const r = await koch.post('/api/terminal/identify').send({ identifier: 's.hoffmann', pin: '9999' });
    assert.strictEqual(r.status, 400);
  }
  let r = await koch.post('/api/terminal/identify').send({ identifier: 's.hoffmann', pin: '2468' });
  assert.strictEqual(r.status, 429);
  const a = await h.login('admin');
  r = await a.post(`/api/users/${await uid('s.hoffmann')}/pin`).send({ pin: '5827' });
  assert.strictEqual(r.status, 200);
  r = await koch.post('/api/terminal/identify').send({ identifier: 's.hoffmann', pin: '5827' });
  assert.strictEqual(r.status, 200);
  // Subunternehmer-Admin darf fremdem Personal keine PIN setzen
  const sub = await h.login('nordwacht');
  r = await sub.post(`/api/users/${await uid('s.hoffmann')}/pin`).send({ pin: '5827' });
  assert.strictEqual(r.status, 404);
  // Stempeln für Kollegen abschaltbar
  await h.db.query('UPDATE company SET proxy_scan_enabled = FALSE');
  r = await koch.post('/api/terminal/identify').send({ identifier: 's.hoffmann', pin: '5827' });
  assert.strictEqual(r.status, 403);
  await h.db.query('UPDATE company SET proxy_scan_enabled = TRUE');
});

test('Nachtrag durch die Leitstelle: gekennzeichnet, keine Überschneidung, Filialleitung nur eigene Filiale', async () => {
  const a = await h.login('admin');
  const logistik = await obj('Logistikzentrum Neckarsulm');
  const hoffmann = await uid('s.hoffmann');
  const start = new Date(Date.now() - 20 * 86400000);
  const end = new Date(start.getTime() + 2 * 3600000);
  let r = await a.post('/api/shifts/manual').send({ user_id: hoffmann, object_id: logistik.id, started_at: start, ended_at: end, reason: 'kurz' });
  assert.strictEqual(r.status, 400);
  r = await a.post('/api/shifts/manual').send({ user_id: hoffmann, object_id: logistik.id, started_at: start, ended_at: end, reason: 'Akku leer, telefonisch gemeldet' });
  assert.strictEqual(r.status, 201, JSON.stringify(r.body));
  const s = await h.db.one('SELECT manual, manual_reason, corrected, ended_at FROM shifts WHERE id = $1', [r.body.id]);
  assert.strictEqual(s.manual, true);
  assert.ok(s.ended_at);
  r = await a.post('/api/shifts/manual').send({ user_id: hoffmann, object_id: logistik.id, started_at: new Date(start.getTime() + 3600000), ended_at: new Date(end.getTime() + 3600000), reason: 'Doppelter Nachtrag' });
  assert.strictEqual(r.status, 409);
  // Protokoll zeigt den Nachtrag
  const list = await a.get(`/api/shifts?only_issues=1&from=${new Date(Date.now() - 25 * 86400000).toISOString().slice(0, 10)}`);
  assert.ok(list.body.some((x) => x.manual && x.user_id === hoffmann));
  // Filialleitung Heilbronn darf in Neckarsulm nichts nachtragen
  const fl = await h.login('filiale.hn');
  r = await fl.post('/api/shifts/manual').send({ user_id: hoffmann, object_id: logistik.id, started_at: new Date(Date.now() - 50 * 3600000), ended_at: new Date(Date.now() - 49 * 3600000), reason: 'Test Filialleitung' });
  assert.strictEqual(r.status, 404);
  // Subunternehmer-Admin darf gar nicht nachtragen
  const sub = await h.login('nordwacht');
  r = await sub.post('/api/shifts/manual').send({ user_id: hoffmann, object_id: logistik.id, started_at: start, reason: 'Test Subunternehmer' });
  assert.strictEqual(r.status, 403);
  // Leistungsnachweis enthält den Hinweis
  const pdf = await a.get(`/api/shifts/${r.body.id || (await h.db.one('SELECT id FROM shifts WHERE manual LIMIT 1')).id}/report.pdf`);
  assert.strictEqual(pdf.status, 200);
});

test('Filialleitung sieht und verwaltet nur ihre Filiale', async () => {
  const fl = await h.login('filiale.hn');
  const me = (await fl.get('/api/me')).body;
  assert.strictEqual(me.role, 'branch_admin');
  assert.strictEqual(me.branchName, 'Filiale Heilbronn');
  const objects = (await fl.get('/api/objects')).body.map((o) => o.name).sort();
  assert.deepStrictEqual(objects, ['Bürogebäude Neckarbogen', 'Lagerhalle Müller']);
  const live = (await fl.get('/api/dashboard/live')).body;
  assert.ok(live.shifts.length > 0);
  assert.ok(live.shifts.every((s) => ['Bürogebäude Neckarbogen', 'Lagerhalle Müller'].includes(s.object_name)));
  const users = (await fl.get('/api/users')).body.map((u) => u.username).sort();
  assert.deepStrictEqual(users, ['a.fischer', 'm.schneider']);
  // Keine Abrechnung, keine Kunden, keine Einstellungen
  for (const url of ['/api/billing/invoices', '/api/customers', '/api/settings', '/api/audit']) {
    assert.strictEqual((await fl.get(url)).status, 403, url);
  }
  // Neuer Mitarbeiter landet automatisch in der eigenen Filiale
  let r = await fl.post('/api/users').send({ username: 'n.neu', display_name: 'Nina Neu', password: 'Startpass1', role: 'superadmin' });
  assert.strictEqual(r.status, 201);
  assert.strictEqual(r.body.role, 'employee');
  assert.strictEqual(r.body.branch_id, me.branchId);
  // Mitarbeiter einer anderen Filiale kann nicht eingeplant werden
  const p = await h.db.one(`SELECT p.id FROM planned_shifts p JOIN objects o ON o.id = p.object_id
    WHERE o.name = 'Lagerhalle Müller' AND p.starts_at > now() + interval '1 day' AND p.user_id IS NULL LIMIT 1`).catch(() => null)
    || await h.db.one(`INSERT INTO planned_shifts(object_id, starts_at, ends_at) SELECT id, now() + interval '3 days', now() + interval '3 days 8 hours' FROM objects WHERE name = 'Lagerhalle Müller' RETURNING id`);
  r = await fl.put(`/api/plan/${p.id}`).send({ user_id: await uid('t.becker') });
  assert.strictEqual(r.status, 403);
  r = await fl.put(`/api/plan/${p.id}`).send({ user_id: await uid('m.schneider'), force: true });
  assert.ok([200, 409].includes(r.status), JSON.stringify(r.body));
  // Warnungen nur der eigenen Filiale
  const alerts = (await fl.get('/api/alerts?status=all')).body;
  assert.ok(alerts.every((x) => ['Bürogebäude Neckarbogen', 'Lagerhalle Müller', null].includes(x.object_name)));
});
