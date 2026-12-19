'use strict';
process.env.SMTP_HOST = 'json'; // Mails nur intern erzeugen
const { test, before, after } = require('node:test');
const assert = require('node:assert');
const h = require('./helpers');
const jobs = require('../src/services/jobs');
const report = require('../src/services/report');
const mailer = require('../src/services/mailer');

before(h.setup);
after(h.teardown);

const obj = (name) => h.db.one('SELECT id, qr_token, lat, lng FROM objects WHERE name = $1', [name]);
const uid = async (username) => (await h.db.one('SELECT id FROM users WHERE username = $1', [username])).id;
const url = (t) => `https://stega.example.de/s/${t}`;
const iso = (d) => d.toISOString().slice(0, 10);
const sig = () => ({ w: 600, h: 200, strokes: [[[10, 100], [40, 60], [80, 140], [120, 70], [160, 120], [200, 90], [240, 110], [280, 100], [320, 95]]] });
// 1x1-PNG
const PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';

test('Kunden & Aufträge: anlegen, Schichten aus Muster erzeugen (ohne Doppelungen)', async () => {
  const a = await h.login('admin');
  let r = await a.post('/api/customers').send({ name: 'Testkunde GmbH', email: 'kein-mail' });
  assert.strictEqual(r.status, 400);
  r = await a.post('/api/customers').send({ name: 'Testkunde GmbH', email: 'test@kunde.example', contact_name: 'Frau Test' });
  assert.strictEqual(r.status, 201);
  const o = await obj('Baustelle Bad Friedrichshall');
  const from = iso(new Date(Date.now() + 30 * 86400000));
  r = await a.post('/api/orders').send({ object_id: o.id, title: 'Sonderbewachung', valid_from: from, weekdays: [1, 2, 3, 4, 5, 6, 7], start_time: '22:00', end_time: '06:00', headcount: 2 });
  assert.strictEqual(r.status, 201, JSON.stringify(r.body));
  const oid = r.body.id;
  const to = iso(new Date(Date.now() + 36 * 86400000));
  r = await a.post(`/api/orders/${oid}/generate`).send({ from, to });
  assert.strictEqual(r.status, 200);
  assert.strictEqual(r.body.created, 7 * 2); // 7 Tage x 2 Personen
  r = await a.post(`/api/orders/${oid}/generate`).send({ from, to });
  assert.strictEqual(r.body.created, 0, 'kein zweites Mal erzeugen');
  const p = await h.db.one(`SELECT starts_at, ends_at FROM planned_shifts WHERE order_id = $1 ORDER BY starts_at LIMIT 1`, [oid]);
  assert.strictEqual((new Date(p.ends_at) - new Date(p.starts_at)) / 3600000, 8, 'Nachtschicht über Mitternacht');
  // Sub-Admin darf keine Aufträge sehen
  const sub = await h.login('nordwacht');
  assert.strictEqual((await sub.get('/api/orders')).status, 403);
});

test('Dienstplan: Prüfungen Überschneidung/Ruhezeit, force, Sub-Admin nur eigene Leute', async () => {
  const a = await h.login('admin');
  const o = await obj('Lagerhalle Müller');
  const koch = await uid('j.koch');
  const base = new Date(Date.now() + 50 * 86400000);
  base.setUTCHours(17, 0, 0, 0);
  const s1 = { object_id: o.id, starts_at: base.toISOString(), ends_at: new Date(base.getTime() + 8 * 3600000).toISOString(), user_id: koch };
  let r = await a.post('/api/plan').send(s1);
  assert.strictEqual(r.status, 201, JSON.stringify(r.body));
  // Zweite Schicht 4 h nach Ende -> Ruhezeit-Warnung
  const s2 = { object_id: o.id, starts_at: new Date(base.getTime() + 12 * 3600000).toISOString(), ends_at: new Date(base.getTime() + 20 * 3600000).toISOString(), user_id: koch };
  r = await a.post('/api/plan').send(s2);
  assert.strictEqual(r.status, 409);
  assert.strictEqual(r.body.code, 'warnings');
  assert.match(r.body.warnings.join(' '), /Ruhezeit/);
  r = await a.post('/api/plan').send({ ...s2, force: true });
  assert.strictEqual(r.status, 201);
  // Subunternehmer-Mitarbeiter an fremdem Objekt
  const wagner = await uid('l.wagner');
  r = await a.post('/api/plan').send({ ...s1, user_id: wagner });
  assert.strictEqual(r.status, 400);
  // Sub-Admin Nordwacht: offene Schicht mit eigenem Mitarbeiter besetzen, fremde nicht
  const open = await a.post('/api/plan').send({ object_id: o.id, starts_at: new Date(base.getTime() + 72 * 3600000).toISOString(), ends_at: new Date(base.getTime() + 80 * 3600000).toISOString() });
  const sub = await h.login('nordwacht');
  const yil = await uid('k.yilmaz');
  r = await sub.put(`/api/plan/${open.body.ids[0]}`).send({ user_id: yil });
  assert.strictEqual(r.status, 200, JSON.stringify(r.body));
  r = await sub.put(`/api/plan/${open.body.ids[0]}`).send({ user_id: await uid('m.schneider') });
  assert.strictEqual(r.status, 403);
  const plan = await sub.get(`/api/plan?from=${iso(new Date())}&to=${iso(new Date(Date.now() + 7 * 86400000))}`);
  assert.strictEqual(plan.status, 200);
  assert.ok(plan.body.users.every((u) => u.subcontractor_id === plan.body.users[0].subcontractor_id));
  assert.ok(plan.body.objects.every((x) => ['Lagerhalle Müller', 'Bürogebäude Neckarbogen'].includes(x.name)));
});

test('Check-in übernimmt geplante Schicht; Check-out ohne Unterschriftspflicht verschickt Bericht', async () => {
  mailer.clearLog();
  const a = await h.login('admin');
  const o = await obj('Logistikzentrum Neckarsulm');
  const richter = await uid('d.richter');
  // Bestehende Schichten von Richter in der Nähe entfernen, dann eigene geplante Schicht "jetzt"
  await h.db.query(`DELETE FROM planned_shifts WHERE user_id = $1 AND starts_at > now() - interval '1 day' AND NOT EXISTS (SELECT 1 FROM shifts s WHERE s.planned_shift_id = planned_shifts.id)`, [richter]);
  const r0 = await a.post('/api/plan').send({ object_id: o.id, starts_at: new Date(Date.now() - 20 * 60000).toISOString(), ends_at: new Date(Date.now() + 6 * 3600000).toISOString(), user_id: richter, force: true });
  assert.strictEqual(r0.status, 201, JSON.stringify(r0.body));
  const s = await h.login('d.richter');
  let r = await s.post('/api/scan').send({ action: 'check_in', code: url(o.qr_token), lat: o.lat, lng: o.lng, accuracy: 8 });
  assert.strictEqual(r.status, 200, JSON.stringify(r.body));
  const sh = await h.db.one('SELECT planned_shift_id FROM shifts WHERE id = $1', [r.body.shiftId]);
  assert.strictEqual(Number(sh.planned_shift_id), Number(r0.body.ids[0]));
  // Status enthält Dienstanweisung
  const st = await s.get('/api/my/status');
  assert.match(st.body.shift.instructions, /LKW-Einfahrt/);
  assert.ok(st.body.emergencyPhone);
  // Wachbuch mit Foto, kritisch -> Warnung
  r = await s.post('/api/my/incidents').send({ category: 'Sicherheit', severity: 'critical', text: 'Einbruchsspuren an Tor 3', photos: [PNG], lat: o.lat, lng: o.lng });
  assert.strictEqual(r.status, 201, JSON.stringify(r.body));
  const al = await h.db.one(`SELECT * FROM alerts WHERE type = 'incident' AND incident_id = $1`, [r.body.id]);
  assert.ok(al);
  r = await s.post('/api/my/incidents').send({ category: 'Sicherheit', text: 'x', photos: ['data:image/png;base64,AAAA'] });
  assert.strictEqual(r.status, 400);
  // Check-out
  r = await s.post('/api/scan').send({ action: 'check_out', code: url(o.qr_token), lat: o.lat, lng: o.lng, accuracy: 8 });
  assert.strictEqual(r.status, 200);
  assert.strictEqual(r.body.signoff.needsSignature, false);
  await report.flushReports();
  const done = await h.db.one('SELECT report_sent_at, report_sent_to FROM shifts WHERE id = $1', [r.body.shiftId]);
  assert.ok(done.report_sent_at, 'Bericht versendet');
  assert.strictEqual(done.report_sent_to, 'standort@logipark.example');
  assert.strictEqual(mailer.sentLog.length, 1);
  assert.match(mailer.sentLog[0].attachments[0], /Leistungsnachweis_\d+\.pdf/);
  // PDF abrufbar (Admin) und für Fremde nicht
  const pdf = await a.get(`/api/shifts/${r.body.shiftId}/report.pdf`);
  assert.strictEqual(pdf.status, 200);
  assert.strictEqual(pdf.headers['content-type'], 'application/pdf');
  const foreign = await h.login('kunde.mueller');
  assert.strictEqual((await foreign.get(`/api/shifts/${r.body.shiftId}/report.pdf`)).status, 404);
});

test('Unterschriftspflicht: Bericht erst nach Kundenunterschrift bzw. begründetem Abschluss', async () => {
  mailer.clearLog();
  const o = await obj('Bürogebäude Neckarbogen');
  const s = await h.login('s.hoffmann');
  await h.db.query(`UPDATE shifts SET ended_at = now() WHERE user_id = $1 AND ended_at IS NULL`, [await uid('s.hoffmann')]);
  let r = await s.post('/api/scan').send({ action: 'check_in', code: url(o.qr_token), lat: o.lat, lng: o.lng, accuracy: 8 });
  assert.strictEqual(r.status, 200, JSON.stringify(r.body));
  r = await s.post('/api/scan').send({ action: 'check_out', code: url(o.qr_token), lat: o.lat, lng: o.lng, accuracy: 8 });
  assert.strictEqual(r.body.signoff.needsSignature, true);
  const id = r.body.shiftId;
  await report.flushReports();
  assert.strictEqual(mailer.sentLog.length, 0);
  // zu kurze Unterschrift
  r = await s.post(`/api/my/shifts/${id}/signature`).send({ signer_name: 'C. Brandt', strokes: { w: 600, h: 200, strokes: [[[1, 1]]] } });
  assert.strictEqual(r.status, 400);
  r = await s.post(`/api/my/shifts/${id}/signature`).send({ signer_name: 'C. Brandt', strokes: sig() });
  assert.strictEqual(r.status, 200, JSON.stringify(r.body));
  assert.strictEqual(r.body.report.sent, true);
  const info = await s.get(`/api/my/shifts/${id}/signoff`);
  assert.strictEqual(info.body.signatures.length, 1);
  assert.ok(info.body.reportSentAt);
  // Fremder Dienst
  const other = await h.login('m.schneider');
  assert.strictEqual((await other.post(`/api/my/shifts/${id}/signature`).send({ signer_name: 'X', strokes: sig() })).status, 404);

  // Zweiter Dienst: Abschluss ohne Unterschrift braucht Begründung
  r = await s.post('/api/scan').send({ action: 'check_in', code: url(o.qr_token), lat: o.lat, lng: o.lng, accuracy: 8 });
  r = await s.post('/api/scan').send({ action: 'check_out', code: url(o.qr_token), lat: o.lat, lng: o.lng, accuracy: 8 });
  const id2 = r.body.shiftId;
  assert.strictEqual((await s.post(`/api/my/shifts/${id2}/finish`).send({})).status, 400);
  r = await s.post(`/api/my/shifts/${id2}/finish`).send({ reason: 'Kein Ansprechpartner mehr im Haus' });
  assert.strictEqual(r.status, 200);
  assert.strictEqual(r.body.report.sent, true);
  const row = await h.db.one('SELECT signature_skipped_reason FROM shifts WHERE id = $1', [id2]);
  assert.match(row.signature_skipped_reason, /Ansprechpartner/);
});

test('No-Show-Erkennung für nicht angetretene und unbesetzte Schichten', async () => {
  const o = await obj('Baustelle Bad Friedrichshall');
  const t = await uid('t.becker');
  const start = new Date(Date.now() - 40 * 60000);
  const p1 = await h.db.one(`INSERT INTO planned_shifts(object_id, user_id, starts_at, ends_at) VALUES ($1,$2,$3,$4) RETURNING id`,
    [o.id, null, start, new Date(start.getTime() + 8 * 3600000)]);
  const sub = await h.db.one(`INSERT INTO planned_shifts(object_id, user_id, starts_at, ends_at) VALUES ($1,$2,$3,$4) RETURNING id`,
    [o.id, await uid('a.fischer'), start, new Date(start.getTime() + 8 * 3600000)]);
  await jobs.checkNoShows();
  const a1 = await h.db.one(`SELECT message FROM alerts WHERE type = 'no_show' AND planned_shift_id = $1`, [p1.id]);
  assert.match(a1.message, /unbesetzt/);
  const a2 = await h.db.one(`SELECT message FROM alerts WHERE type = 'no_show' AND planned_shift_id = $1`, [sub.id]);
  assert.match(a2.message, /nicht angetreten/);
  // Becker ist laut Seed dort im Dienst -> seine (fiktive) Schicht erzeugt keinen No-Show
  const p3 = await h.db.one(`INSERT INTO planned_shifts(object_id, user_id, starts_at, ends_at) VALUES ($1,$2,$3,$4) RETURNING id`,
    [o.id, t, start, new Date(start.getTime() + 8 * 3600000)]);
  await jobs.checkNoShows();
  assert.strictEqual(await h.db.one(`SELECT 1 FROM alerts WHERE planned_shift_id = $1`, [p3.id]), null);
  // keine Doppelmeldung
  const n = (await h.db.one(`SELECT count(*)::int AS n FROM alerts WHERE type = 'no_show' AND planned_shift_id IN ($1,$2)`, [p1.id, sub.id])).n;
  await jobs.checkNoShows();
  assert.strictEqual((await h.db.one(`SELECT count(*)::int AS n FROM alerts WHERE type = 'no_show' AND planned_shift_id IN ($1,$2)`, [p1.id, sub.id])).n, n);
});

test('Notruf: Alarm mit Standort, keine Doppelalarme, Leitstelle sieht und quittiert', async () => {
  const s = await h.login('k.yilmaz');
  let r = await s.post('/api/sos').send({ lat: 49.17, lng: 9.15, accuracy: 15 });
  assert.strictEqual(r.status, 200);
  assert.strictEqual(r.body.emergencyPhone, '07131 999999');
  const id = r.body.alertId;
  r = await s.post('/api/sos').send({ lat: 49.171, lng: 9.151, accuracy: 9 });
  assert.strictEqual(r.body.alertId, id);
  const sub = await h.login('nordwacht');
  let open = await sub.get('/api/alerts/sos-open');
  assert.ok(open.body.some((x) => x.id === id && x.object_name === 'Lagerhalle Müller'));
  const other = await h.login('neckarsec');
  open = await other.get('/api/alerts/sos-open');
  assert.ok(!open.body.some((x) => x.id === id), 'fremder Subunternehmer sieht den Notruf nicht');
  const a = await h.login('admin');
  assert.strictEqual((await a.post(`/api/alerts/${id}/ack`).send({})).status, 200);
  r = await s.get(`/api/sos/${id}`);
  assert.ok(r.body.acknowledged_at);
  // ohne GPS trotzdem möglich
  r = await (await h.login('m.schneider')).post('/api/sos').send({});
  assert.strictEqual(r.status, 200);
  assert.strictEqual(r.body.withLocation, false);
});

test('Kundenportal: nur eigene Objekte, Monatsübersicht, Bestätigung einmalig', async () => {
  const c = await h.login('kunde.mueller');
  const me = await c.get('/api/me');
  assert.strictEqual(me.body.role, 'customer');
  const ov = await c.get('/api/portal/overview');
  assert.strictEqual(ov.status, 200);
  assert.deepStrictEqual(ov.body.objects.map((o) => o.name), ['Lagerhalle Müller']);
  const month = new Date().toISOString().slice(0, 7);
  const sh = await c.get(`/api/portal/shifts?month=${month}`);
  assert.ok(sh.body.shifts.length > 0);
  const own = await h.db.one(`SELECT s.id FROM shifts s JOIN objects o ON o.id = s.object_id WHERE o.name = 'Lagerhalle Müller' LIMIT 1`);
  assert.strictEqual((await c.get(`/api/shifts/${own.id}/report.pdf`)).status, 200);
  const pdf = await c.get(`/api/portal/month.pdf?month=${month}`);
  assert.strictEqual(pdf.headers['content-type'], 'application/pdf');
  // Keine Admin-Daten
  assert.strictEqual((await c.get('/api/shifts')).status, 403);
  assert.strictEqual((await c.get('/api/my/status')).status, 403);
  // Wachbuch-Foto eines fremden Objekts ist nicht abrufbar
  const ph = await h.db.one(`SELECT ph.id FROM incident_photos ph JOIN incidents i ON i.id = ph.incident_id JOIN objects o ON o.id = i.object_id WHERE o.name <> 'Lagerhalle Müller' LIMIT 1`);
  if (ph) assert.strictEqual((await c.get(`/api/incident-photos/${ph.id}`)).status, 404);
  let r = await c.post('/api/portal/confirm').send({ month, name: 'Thomas Müller', remark: 'Alles in Ordnung' });
  assert.strictEqual(r.status, 200);
  r = await c.post('/api/portal/confirm').send({ month, name: 'Thomas Müller' });
  assert.strictEqual(r.status, 409);
  const audit = await h.db.one(`SELECT * FROM audit_log WHERE action = 'month_confirm'`);
  assert.ok(audit);
});

test('Admin: Kundenzugang anlegen, Wachbuch-Liste und Dienstdetails mit Unterschrift', async () => {
  const a = await h.login('admin');
  const cust = await h.db.one(`SELECT id FROM customers WHERE name = 'Bau AG Unterland'`);
  let r = await a.post('/api/users').send({ username: 'kunde.bau', display_name: 'Herr Maier', role: 'customer', password: 'Sicher!2026', customer_id: cust.id });
  assert.strictEqual(r.status, 201, JSON.stringify(r.body));
  r = await a.post('/api/users').send({ username: 'kunde.x', display_name: 'X', role: 'customer', password: 'Sicher!2026' });
  assert.strictEqual(r.status, 400);
  const list = await a.get('/api/incidents');
  assert.ok(list.body.length > 5);
  const sub = await h.login('neckarsec');
  const subList = await sub.get('/api/incidents');
  assert.ok(subList.body.every((i) => i.subcontractor_name === 'Neckar Security Service'));
  const signed = await h.db.one(`SELECT shift_id FROM shift_signatures LIMIT 1`);
  const d = await a.get(`/api/shifts/${signed.shift_id}`);
  assert.strictEqual(d.body.signatures.length >= 1, true);
  assert.ok(d.body.planned_start);
});
