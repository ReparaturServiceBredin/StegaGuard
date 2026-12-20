'use strict';
process.env.SMTP_HOST = 'json'; // Mails nur intern erzeugen
const { test, before, after } = require('node:test');
const assert = require('node:assert');
const h = require('./helpers');
const mailer = require('../src/services/mailer');
const invoicing = require('../src/services/invoicing');
const jobs = require('../src/services/jobs');

before(h.setup);
after(h.teardown);

const uid = async (username) => (await h.db.one('SELECT id FROM users WHERE username = $1', [username])).id;
const objId = async (name) => (await h.db.one('SELECT id, customer_id FROM objects WHERE name = $1', [name]));
const day = (offset) => new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Berlin' }).format(new Date(Date.now() + offset * 86400000));

test('Veranstaltung mit Positionen: Schichten je Position, Einsatzliste, Prüfungen', async () => {
  const a = await h.login('admin');
  const lager = await objId('Lagerhalle Müller');
  const base = { kind: 'event', title: 'Hoffest Müller', object_id: lager.id, hourly_rate: 28, valid_from: day(-10), valid_to: day(-9) };
  let r = await a.post('/api/orders').send({ ...base, valid_to: '' , positions: [{ title: 'Einlass', headcount: 2, start_time: '18:00', end_time: '23:00' }] });
  assert.strictEqual(r.status, 400, 'Veranstaltung ohne Ende');
  r = await a.post('/api/orders').send({ ...base, positions: [] });
  assert.strictEqual(r.status, 400, 'ohne Positionen');
  r = await a.post('/api/orders').send({ ...base, positions: [{ title: 'Einlass', headcount: 2, start_time: '18:00', end_time: '23:00', hourly_rate: 30 }, { title: 'Einsatzleitung', headcount: 1, start_time: '17:00', end_time: '23:30' }] });
  assert.strictEqual(r.status, 201, JSON.stringify(r.body));
  const orderId = r.body.id;
  r = await a.post(`/api/orders/${orderId}/generate`).send({ from: day(-10), to: day(-9) });
  assert.strictEqual(r.body.created, 6);
  r = await a.post(`/api/orders/${orderId}/generate`).send({ from: day(-10), to: day(-9) });
  assert.strictEqual(r.body.created, 0, 'nicht doppelt');
  const ord = (await a.get('/api/orders')).body.find((o) => o.id === orderId);
  assert.strictEqual(ord.kind, 'event');
  assert.deepStrictEqual(ord.positions.map((p) => `${p.headcount}× ${p.title}`), ['2× Einlass', '1× Einsatzleitung']);
  assert.strictEqual(Number(ord.planned_total), 6);

  // Position umbenennen bleibt dieselbe Position (ID), neue kommt hinzu
  const [einlass, leitung] = ord.positions;
  r = await a.put(`/api/orders/${orderId}`).send({ ...base, positions: [{ ...einlass, title: 'Einlass/Kasse' }, leitung, { title: 'Ordner', headcount: 3, start_time: '19:00', end_time: '01:00' }] });
  assert.strictEqual(r.status, 200, JSON.stringify(r.body));
  const ord2 = (await a.get('/api/orders')).body.find((o) => o.id === orderId);
  assert.strictEqual(ord2.positions[0].id, einlass.id);
  assert.strictEqual(ord2.positions.length, 3);
  r = await a.post(`/api/orders/${orderId}/generate`).send({ from: day(-10), to: day(-9) });
  assert.strictEqual(r.body.created, 6, '3 Ordner × 2 Tage');
  // Ordner wieder entfernen (vergangene Schichten bleiben, verlieren nur die Position)
  r = await a.put(`/api/orders/${orderId}`).send({ ...base, positions: [{ ...einlass, title: 'Einlass/Kasse' }, leitung] });
  assert.strictEqual(r.status, 200);
  await h.db.query('DELETE FROM planned_shifts WHERE order_id = $1 AND position_id IS NULL', [orderId]);

  // Dienstplan zeigt die Position
  const plan = (await a.get(`/api/plan?from=${day(-10)}&to=${day(-9)}`)).body;
  const chips = (plan.shifts || plan).filter((s) => s.order_title === 'Hoffest Müller');
  assert.ok(chips.length >= 6 && chips.every((s) => s.position_title), 'Positionen im Plan');

  const pdf = await a.get(`/api/orders/${orderId}/roster.pdf`);
  assert.strictEqual(pdf.status, 200);
  assert.match(pdf.headers['content-type'], /pdf/);
  // Nur Superadmin
  const sub = await h.login('nordwacht');
  assert.strictEqual((await sub.get(`/api/orders/${orderId}/roster.pdf`)).status, 403);
});

test('Automatische Rechnung je Veranstaltung: Entwurf, Freigabe mit Versand, Portal, Erinnerung, DATEV', async () => {
  const a = await h.login('admin');
  const lager = await objId('Lagerhalle Müller');
  const ord = await h.db.one(`SELECT id FROM orders WHERE title = 'Hoffest Müller'`);
  // Alle Schichten besetzen und als gelaufen eintragen
  const staff = [await uid('m.schneider'), await uid('j.koch'), await uid('a.fischer')];
  const ps = await h.db.many('SELECT id, starts_at, ends_at FROM planned_shifts WHERE order_id = $1 ORDER BY starts_at, id', [ord.id]);
  for (const [i, p] of ps.entries()) {
    const u = staff[i % 3];
    await h.db.query('UPDATE planned_shifts SET user_id = $2 WHERE id = $1', [p.id, u]);
    await h.db.query('INSERT INTO shifts(user_id, object_id, started_at, ended_at, planned_shift_id) VALUES ($1,$2,$3,$4,$5)', [u, lager.id, p.starts_at, p.ends_at, p.id]);
  }
  // Ohne Automatik passiert nichts
  assert.strictEqual((await invoicing.runPerEvent()).length, 0);
  let r = await a.put(`/api/billing/customers/${lager.customer_id}/mode`).send({ invoice_mode: 'per_event', invoice_auto_send: false });
  assert.strictEqual(r.status, 200);
  const created = await invoicing.runPerEvent();
  assert.strictEqual(created.length, 1);
  assert.strictEqual((await invoicing.runPerEvent()).length, 0, 'keine doppelte Rechnung');
  const inv = created[0];
  assert.strictEqual(inv.status, 'draft');
  assert.strictEqual(inv.number, null);
  assert.match(inv.period_label, /Hoffest Müller/);
  // Einlass/Kasse: 2 Personen × 5 Std. × 2 Tage à 30 € ; Leitung: 6,5 Std. × 2 Tage à 28 € (Satz des Auftrags)
  const net = inv.lines.filter((l) => !/zuschlag/i.test(l.text)).reduce((s, l) => s + l.amount, 0);
  assert.strictEqual(net, 20 * 30 + 13 * 28);
  assert.ok(inv.lines.some((l) => /Einlass\/Kasse/.test(l.text) && l.price === 30));

  // Kunde sieht den Entwurf nicht
  const k = await h.login('kunde.mueller');
  assert.ok(!(await k.get('/api/portal/invoices')).body.some((x) => x.id === inv.id));
  assert.strictEqual((await k.get(`/api/billing/invoices/${inv.id}.pdf`)).status, 404);
  // Admin sieht ihn in der Liste und als PDF
  let list = (await a.get('/api/billing/invoices?status=draft')).body;
  assert.ok(list.rows.some((x) => x.id === inv.id && x.auto_created));
  assert.strictEqual((await a.get(`/api/billing/invoices/${inv.id}.pdf`)).status, 200);
  // Entwurf kann nicht als bezahlt markiert werden
  assert.strictEqual((await a.post(`/api/billing/invoices/${inv.id}/status`).send({ status: 'paid' })).status, 404);

  // Freigeben + senden
  mailer.clearLog();
  r = await a.post(`/api/billing/invoices/${inv.id}/issue`).send({ send: true });
  assert.strictEqual(r.status, 200, JSON.stringify(r.body));
  assert.match(r.body.number, /-\d{4}-\d{4}$/);
  assert.ok(r.body.sent_to);
  assert.strictEqual(mailer.sentLog.length, 1);
  assert.strictEqual((await a.post(`/api/billing/invoices/${inv.id}/issue`).send({})).status, 409, 'nicht doppelt freigeben');
  assert.ok((await k.get('/api/portal/invoices')).body.some((x) => x.id === inv.id));
  // Manuell nochmal für dieselbe Veranstaltung -> Konflikt
  r = await a.post('/api/billing/invoices').send({ order_id: ord.id, force: true });
  assert.strictEqual(r.status, 409);

  // Überfällig -> automatische Erinnerung, aber nur einmal je Intervall
  await h.db.query(`UPDATE invoices SET due_date = current_date - 10 WHERE id = $1`, [inv.id]);
  mailer.clearLog();
  assert.deepStrictEqual(await invoicing.runReminders(), [inv.id]);
  assert.match(mailer.sentLog[0].subject, /Zahlungserinnerung/);
  assert.deepStrictEqual(await invoicing.runReminders(), []);
  r = await a.post(`/api/billing/invoices/${inv.id}/remind`).send({});
  assert.strictEqual(r.status, 200);
  assert.strictEqual((await h.db.one('SELECT reminder_count FROM invoices WHERE id = $1', [inv.id])).reminder_count, 2);

  // DATEV-Export
  const month = day(0).slice(0, 7);
  r = await a.get(`/api/billing/datev.csv?month=${month}`).buffer(true).parse((res, cb) => { const c = []; res.on('data', (x) => c.push(x)); res.on('end', () => cb(null, Buffer.concat(c))); });
  assert.strictEqual(r.status, 200);
  const txt = r.body.toString('latin1');
  const lines = txt.trim().split('\r\n');
  assert.match(lines[0], /^"EXTF";700;21;"Buchungsstapel";13;/);
  assert.match(lines[1], /^Umsatz \(ohne Soll\/Haben-Kz\);Soll\/Haben-Kennzeichen/);
  const row = lines.find((l) => l.includes(r.body.toString('latin1').match(/"(RE-\d{4}-\d{4}|[A-Z]+-\d{4}-\d{4})"/)[1]));
  assert.ok(row);
  const gross = (await h.db.one('SELECT gross FROM invoices WHERE id = $1', [inv.id])).gross;
  assert.ok(txt.includes(`${Number(gross).toFixed(2).replace('.', ',')};"S";"EUR"`));
  assert.ok(txt.includes(`;${10000 + lager.customer_id};8400;`));
});

test('Monatsrechnung als Entwurf, verwerfen, Sammelfreigabe', async () => {
  const a = await h.login('admin');
  const buero = await objId('Bürogebäude Neckarbogen');
  const month = day(0).slice(0, 7);
  let r = await a.post('/api/billing/invoices').send({ customer_id: buero.customer_id, month, draft: true, force: true });
  assert.strictEqual(r.status, 201, JSON.stringify(r.body));
  assert.strictEqual(r.body.status, 'draft');
  r = await a.post('/api/billing/invoices').send({ customer_id: buero.customer_id, month, draft: true, force: true });
  assert.strictEqual(r.status, 409, 'zweiter Entwurf');
  const draftId = (await h.db.one(`SELECT id FROM invoices WHERE customer_id = $1 AND status = 'draft'`, [buero.customer_id])).id;
  r = await a.post(`/api/billing/invoices/${draftId}/cancel`).send({});
  assert.strictEqual(r.body.discarded, true);
  assert.strictEqual(await h.db.one('SELECT id FROM invoices WHERE id = $1', [draftId]), null);
  r = await a.post('/api/billing/invoices').send({ customer_id: buero.customer_id, month, draft: true, force: true });
  assert.strictEqual(r.status, 201);
  // Seed legt für die vergangene Veranstaltung (Kunde „je Veranstaltung“) bereits einen Entwurf an
  const nDrafts = (await h.db.one(`SELECT count(*)::int AS n FROM invoices WHERE status = 'draft'`)).n;
  assert.ok(nDrafts >= 2);
  mailer.clearLog();
  r = await a.post('/api/billing/invoices/issue-all').send({ send: true });
  assert.strictEqual(r.body.issued, nDrafts);
  assert.strictEqual(r.body.sent, nDrafts, JSON.stringify(r.body.errors));
  assert.strictEqual((await h.db.one(`SELECT count(*)::int AS n FROM invoices WHERE status = 'draft'`)).n, 0);
  // Kundendaten mit Abrechnungsmodus speichern
  const c = (await a.get('/api/customers')).body.find((x) => x.id === buero.customer_id);
  r = await a.put(`/api/customers/${c.id}`).send({ ...c, invoice_mode: 'monthly', invoice_auto_send: true, debitor_no: 12345 });
  assert.strictEqual(r.status, 200);
  assert.strictEqual(r.body.debitor_no, 12345);
  await invoicing.runMonthly(); // Vormonat ohne Dienste -> legt nichts an, wirft nicht
  // Einstellungen
  r = await a.put('/api/settings').send({ ...(await a.get('/api/settings')).body, reminder_after_days: 5, datev_consultant_no: '1234567', datev_client_no: '12x' });
  assert.strictEqual(r.status, 400);
  r = await a.put('/api/settings').send({ ...(await a.get('/api/settings')).body, reminder_after_days: 5, datev_consultant_no: '1234567', datev_client_no: '123' });
  assert.strictEqual(r.status, 200);
  assert.strictEqual((await a.get('/api/settings')).body.datev_client_no, '123');
});

test('GPS-Tracker: Empfang nur im Dienst, OsmAnd und Traccar, SOS, Akku, Karte, Wegstrecke, Löschfrist', async () => {
  // Demo-Tracker aus dem Seed vorher prüfen und entfernen, damit die Zählungen eindeutig sind
  const seeded = await h.db.one(`SELECT count(*)::int AS n FROM tracker_positions p JOIN shifts s ON s.id = p.shift_id WHERE s.ended_at IS NULL AND p.recorded_at >= s.started_at`);
  assert.ok(seeded.n > 10, 'Seed enthält Tracker-Positionen laufender Dienste');
  await h.db.query('DELETE FROM tracker_devices');
  await h.db.query('UPDATE company SET tracker_webhook_token = NULL');
  const a = await h.login('admin');
  const yilmaz = await uid('k.yilmaz'); // im Dienst
  const schneider = await uid('m.schneider'); // nicht im Dienst
  let r = await a.post('/api/trackers').send({ name: 'Tracker 1', identifier: '864893030000001', user_id: yilmaz });
  assert.strictEqual(r.status, 201, JSON.stringify(r.body));
  assert.match(r.body.setup_url, /^https:\/\/stega\.example\.de\/api\/tracker\/osmand\/[\w-]{20,}$/);
  const token = r.body.setup_url.split('/').pop();
  assert.strictEqual((await a.post('/api/trackers').send({ name: 'Doppelt', identifier: '864893030000001' })).status, 409);
  r = await a.post('/api/trackers').send({ name: 'Tracker 2', identifier: '864893030000002', user_id: schneider });
  const token2 = r.body.setup_url.split('/').pop();

  // OsmAnd ohne Login/CSRF
  const ts = Math.floor(Date.now() / 1000);
  r = await h.request().get(`/api/tracker/osmand/${token}?id=864893030000001&lat=49.1427&lon=9.2109&timestamp=${ts - 60}&speed=2.7&batt=81&accuracy=8`);
  assert.strictEqual(r.status, 200);
  assert.strictEqual(r.body.stored, true, JSON.stringify(r.body));
  r = await h.request().post(`/api/tracker/osmand/${token}`).type('form').send({ lat: '49.1430', lon: '9.2115', timestamp: String(ts), batt: '80' });
  assert.strictEqual(r.body.stored, true);
  // Nicht im Dienst -> nicht gespeichert
  r = await h.request().get(`/api/tracker/osmand/${token2}?lat=49.15&lon=9.22&timestamp=${ts}`);
  assert.strictEqual(r.body.stored, false);
  assert.strictEqual((await h.db.one('SELECT count(*)::int AS n FROM tracker_positions WHERE user_id = $1', [schneider])).n, 0);
  assert.ok((await h.db.one('SELECT last_seen_at FROM tracker_devices WHERE token = $1', [token2])).last_seen_at);
  // Falscher Schlüssel
  assert.strictEqual((await h.request().get('/api/tracker/osmand/falsch?lat=1&lon=1')).status, 404);
  // Ungültige Position
  assert.strictEqual((await h.request().get(`/api/tracker/osmand/${token}?lat=0&lon=0`)).body.stored, false);

  // Traccar-Weiterleitung
  const body = { device: { uniqueId: '864893030000001', name: 'GT06' }, position: { latitude: 49.1433, longitude: 9.2120, fixTime: new Date().toISOString(), speed: 0, accuracy: 5, attributes: { batteryLevel: 12, alarm: 'sos' } } };
  assert.strictEqual((await h.request().post('/api/tracker/traccar').send(body)).status, 401);
  const wt = (await a.post('/api/trackers/webhook-token').send({})).body.webhook_token;
  assert.strictEqual((await h.request().post('/api/tracker/traccar').set('Authorization', 'Bearer falsch').send(body)).status, 401);
  r = await h.request().post('/api/tracker/traccar').set('Authorization', `Bearer ${wt}`).send(body);
  assert.strictEqual(r.body.stored, true, JSON.stringify(r.body));
  const sos = await h.db.one(`SELECT * FROM alerts WHERE type = 'sos' AND user_id = $1 AND acknowledged_at IS NULL ORDER BY id DESC LIMIT 1`, [yilmaz]);
  assert.ok(sos && /GPS-Tracker/.test(sos.message));
  assert.ok(await h.db.one(`SELECT id FROM alerts WHERE type = 'tracker' AND user_id = $1`, [yilmaz]), 'Akku-Warnung');
  // Zweiter SOS kurz danach -> kein neuer Alarm
  await h.request().post('/api/tracker/traccar').set('Authorization', `Bearer ${wt}`).send(body);
  assert.strictEqual((await h.db.one(`SELECT count(*)::int AS n FROM alerts WHERE type = 'sos' AND user_id = $1 AND message LIKE '%GPS-Tracker%'`, [yilmaz])).n, 1);

  // Live-Karte und Wegstrecke
  const live = (await a.get('/api/dashboard/live')).body;
  const s = live.shifts.find((x) => x.user_id === yilmaz);
  assert.strictEqual(Number(s.tracker_lat).toFixed(4), '49.1433');
  r = await a.get(`/api/shifts/${s.id}/track`);
  assert.strictEqual(r.body.points.length, 4);
  // Eigener Subunternehmer (Nordwacht) sieht die Wegstrecke, ein fremder nicht
  assert.strictEqual((await (await h.login('nordwacht')).get(`/api/shifts/${s.id}/track`)).status, 200);
  const sub = await h.login('neckarsec');
  assert.strictEqual((await sub.get(`/api/shifts/${s.id}/track`)).status, 404);
  assert.strictEqual((await sub.get('/api/trackers')).status, 403);
  // Filialleiterin (Filiale Heilbronn, Lagerhalle gehört dazu) sieht sie
  const fl = await h.login('filiale.hn');
  assert.strictEqual((await fl.get(`/api/shifts/${s.id}/track`)).status, 200);

  // Abgeschaltet -> nichts mehr gespeichert
  const st = (await a.get('/api/settings')).body;
  await a.put('/api/settings').send({ ...st, tracker_enabled: false });
  r = await h.request().get(`/api/tracker/osmand/${token}?lat=49.1&lon=9.2&timestamp=${ts}`);
  assert.strictEqual(r.body.stored, false);
  await a.put('/api/settings').send({ ...st, tracker_enabled: true });

  // Löschfrist für Trackerdaten
  const dev = await h.db.one('SELECT id FROM tracker_devices WHERE token = $1', [token]);
  await h.db.query(`INSERT INTO tracker_positions(device_id, user_id, shift_id, recorded_at, lat, lng) VALUES ($1,$2,$3, now() - interval '40 days', 49.1, 9.2)`, [dev.id, yilmaz, s.id]);
  const res = await jobs.enforceRetention();
  assert.ok(res.tracker >= 1);
  assert.strictEqual((await a.get(`/api/shifts/${s.id}/track`)).body.points.length, 4);

  // Liste
  const list = (await a.get('/api/trackers')).body;
  assert.strictEqual(list.devices.length, 2);
  assert.ok(list.devices.find((d) => d.identifier === '864893030000001').last_in_shift);
  assert.strictEqual((await a.del(`/api/trackers/${dev.id}`)).status, 200);
});
