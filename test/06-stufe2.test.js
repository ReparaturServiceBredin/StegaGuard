'use strict';
process.env.SMTP_HOST = 'json';
const { test, before, after } = require('node:test');
const assert = require('node:assert');
const h = require('./helpers');
const payroll = require('../src/services/payroll');
const jobs = require('../src/services/jobs');
const mailer = require('../src/services/mailer');

before(h.setup);
after(h.teardown);

const uid = async (username) => (await h.db.one('SELECT id FROM users WHERE username = $1', [username])).id;
const obj = (name) => h.db.one('SELECT id FROM objects WHERE name = $1', [name]);
const RULES = { night_start: '22:00', night_end: '06:00', holiday_state: 'BW' };
const month = () => new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Berlin' }).format(new Date()).slice(0, 7);

test('Feiertage BW und Aufteilung Nacht/Sonntag/Feiertag inkl. Zeitumstellung', () => {
  const hol = payroll.holidays(2027, 'BW');
  assert.strictEqual(hol.get('2027-03-26'), 'Karfreitag');
  assert.strictEqual(hol.get('2027-05-27'), 'Fronleichnam');
  assert.strictEqual(hol.get('2027-01-06'), 'Heilige Drei Könige');
  assert.ok(!payroll.holidays(2027, 'NW').has('2027-01-06'));
  // Heiligabend 18 Uhr bis 1. Weihnachtstag 6 Uhr: 12 h, davon 8 h Nacht, 6 h Feiertag
  let s = payroll.splitShift('2026-12-24T18:00:00+01:00', '2026-12-25T06:00:00+01:00', RULES);
  assert.deepStrictEqual([s.total, s.night, s.sunday, s.holiday], [12, 8, 0, 6]);
  // Sommerzeit-Beginn: 20 Uhr bis 6 Uhr = nur 9 echte Stunden, Sonntag ab Mitternacht
  s = payroll.splitShift('2026-03-28T20:00:00+01:00', '2026-03-29T06:00:00+02:00', RULES);
  assert.deepStrictEqual([s.total, s.night, s.sunday], [9, 7, 5]);
});

test('Personal: §34a-Status, Einplanung ohne gültigen Nachweis wird blockiert (nicht übergehbar)', async () => {
  const a = await h.login('admin');
  let r = await a.get('/api/staff');
  assert.strictEqual(r.status, 200);
  const by = Object.fromEntries(r.body.rows.map((x) => [x.username, x]));
  assert.strictEqual(by['l.wagner'].status, 'expired');
  assert.strictEqual(by['a.fischer'].status, 'soon');
  assert.strictEqual(by['m.schneider'].status, 'ok');
  assert.strictEqual(by['m.schneider'].hourly_wage, 16.2);

  // Wagner: Ersthelfer abgelaufen, Pflicht im Logistikzentrum
  const logi = await obj('Logistikzentrum Neckarsulm');
  const start = new Date(Date.now() + 60 * 86400000);
  const plan = { object_id: logi.id, starts_at: start.toISOString(), ends_at: new Date(start.getTime() + 8 * 3600000).toISOString(), user_id: await uid('l.wagner') };
  r = await a.post('/api/plan').send({ ...plan, force: true });
  assert.strictEqual(r.status, 409);
  assert.strictEqual(r.body.code, 'qualification');
  assert.match(r.body.message || r.body.error, /Ersthelfer/);

  // Nachweis erneuern -> Einplanung möglich, Warnstatus zurückgesetzt
  const wagner = by['l.wagner'];
  const quals = wagner.qualifications.map((q) => ({ type_id: q.type_id, valid_from: q.valid_from, valid_until: q.valid_until, document_no: q.document_no }));
  const eh = quals.find((q) => wagner.qualifications.find((x) => x.type_id === q.type_id).name === 'Ersthelfer');
  eh.valid_from = new Date().toISOString().slice(0, 10);
  eh.valid_until = new Date(Date.now() + 700 * 86400000).toISOString().slice(0, 10);
  r = await a.put(`/api/staff/${wagner.id}`).send({ bewacher_id: wagner.bewacher_id, qualifications: quals });
  assert.strictEqual(r.status, 200, JSON.stringify(r.body));
  assert.strictEqual(r.body.status, 'ok');
  r = await a.post('/api/plan').send(plan);
  assert.strictEqual(r.status, 201, JSON.stringify(r.body));

  // Ohne Grundnachweis §34a (Sachkunde/Unterrichtung) nirgends einsetzbar
  const hoff = by['s.hoffmann'];
  r = await a.put(`/api/staff/${hoff.id}`).send({ qualifications: [] });
  assert.strictEqual(r.body.status, 'missing');
  const lager = await obj('Lagerhalle Müller');
  r = await a.post('/api/plan').send({ ...plan, object_id: lager.id, user_id: hoff.id, force: true });
  assert.strictEqual(r.status, 409);
  assert.match(r.body.message || r.body.error, /§34a/);

  // Sub-Admin: sieht nur eigene Leute, keine Löhne, darf keine Löhne setzen
  const sub = await h.login('nordwacht');
  r = await sub.get('/api/staff');
  assert.ok(r.body.rows.every((x) => x.subcontractor_name === 'Nordwacht Sicherheit GmbH'));
  assert.ok(r.body.rows.every((x) => x.hourly_wage === null));
  const koch = r.body.rows.find((x) => x.username === 'j.koch');
  r = await sub.put(`/api/staff/${koch.id}`).send({ bewacher_id: '99887766', hourly_wage: 99 });
  assert.strictEqual(r.status, 200);
  assert.strictEqual((await h.db.one('SELECT hourly_wage, bewacher_id FROM users WHERE id = $1', [koch.id])).hourly_wage, null);
  r = await sub.put(`/api/staff/${hoff.id}`).send({ bewacher_id: '12345678' });
  assert.strictEqual(r.status, 404, 'fremdes Personal');
});

test('Ablauf-Warnungen werden genau einmal erzeugt', async () => {
  const u = await uid('d.richter');
  const t = await h.db.one(`SELECT id FROM qualification_types WHERE name = 'Ersthelfer'`);
  await h.db.query(`UPDATE employee_qualifications SET valid_until = current_date + 5, notified = NULL WHERE user_id = $1 AND type_id = $2`, [u, t.id]);
  const before = (await h.db.one(`SELECT count(*)::int AS n FROM alerts WHERE type = 'qualification' AND user_id = $1`, [u])).n;
  await jobs.checkQualifications();
  await jobs.checkQualifications();
  const afterN = (await h.db.one(`SELECT count(*)::int AS n FROM alerts WHERE type = 'qualification' AND user_id = $1`, [u])).n;
  assert.strictEqual(afterN, before + 1);
  await h.db.query(`UPDATE employee_qualifications SET valid_until = current_date - 1 WHERE user_id = $1 AND type_id = $2`, [u, t.id]);
  await jobs.checkQualifications();
  const msg = await h.db.one(`SELECT message FROM alerts WHERE type = 'qualification' AND user_id = $1 ORDER BY id DESC LIMIT 1`, [u]);
  assert.match(msg.message, /abgelaufen/);
});

test('Lohnliste, Stundenzettel, Subunternehmer-Abrechnung', async () => {
  const a = await h.login('admin');
  let r = await a.get(`/api/billing/payroll?month=${month()}`);
  assert.strictEqual(r.status, 200);
  assert.ok(r.body.rows.length >= 3);
  assert.ok(r.body.rows.every((x) => !x.lines));
  const s = r.body.rows.find((x) => x.display_name === 'Markus Schneider');
  assert.ok(s.total > 0 && s.gross > 0);
  assert.ok(Math.abs(s.base - s.total * 16.2) < 0.02);
  // keine Subunternehmer-Mitarbeiter in der Lohnliste
  assert.ok(!r.body.rows.some((x) => x.display_name === 'Kemal Yilmaz'));
  r = await a.get(`/api/billing/payroll.csv?month=${month()}`);
  assert.strictEqual(r.status, 200);
  assert.match(r.text, /Personalnummer;Name;Bewacher-ID/);
  assert.match(r.text, /HF-001;Markus Schneider/);
  r = await a.get(`/api/billing/payroll.pdf?month=${month()}`);
  assert.strictEqual(r.headers['content-type'], 'application/pdf');
  r = await a.get(`/api/billing/timesheet/${s.user_id}.pdf?month=${month()}`).buffer(true);
  assert.strictEqual(r.status, 200);
  r = await a.get(`/api/billing/subcontractors?month=${month()}`);
  const nw = r.body.rows.find((x) => x.name === 'Nordwacht Sicherheit GmbH');
  assert.ok(nw.total > 0 && Math.abs(nw.amount - nw.total * 23.5) < 0.02);
  assert.strictEqual((await a.get('/api/billing/payroll?month=2026-13')).status, 400);
  // Rechte
  const sub = await h.login('nordwacht');
  assert.strictEqual((await sub.get(`/api/billing/payroll?month=${month()}`)).status, 403);
  const emp = await h.login('m.schneider');
  assert.strictEqual((await emp.get(`/api/billing/payroll?month=${month()}`)).status, 403);
  r = await emp.get(`/api/my/timesheet?month=${month()}`);
  assert.strictEqual(r.status, 200);
  assert.ok(Math.abs(r.body.total - s.total) < 0.02);
  r = await emp.get(`/api/my/qualifications`);
  assert.ok(r.body.qualifications.some((q) => /Sachkunde/.test(q.name)));
});

test('Kundenrechnung: Hinweise, Nummernkreis, Doppelschutz, Portal, Storno', async () => {
  const a = await h.login('admin');
  const cust = await h.db.one(`SELECT id FROM customers WHERE name = 'Müller Logistik GmbH'`);
  let r = await a.get(`/api/billing/customers?month=${month()}`);
  const row = r.body.rows.find((x) => x.customer_id === cust.id);
  assert.ok(row.net > 0);
  r = await a.get(`/api/billing/invoice-preview?customer_id=${cust.id}&month=${month()}`);
  assert.ok(r.body.lines.length >= 1);
  const net = r.body.net;
  r = await a.post('/api/billing/invoices').send({ customer_id: cust.id, month: month() });
  assert.strictEqual(r.status, 409);
  assert.strictEqual(r.body.code, 'warnings');
  assert.match(r.body.warnings.join(' '), /nicht abgeschlossen/);
  r = await a.post('/api/billing/invoices').send({ customer_id: cust.id, month: month(), force: true });
  assert.strictEqual(r.status, 201, JSON.stringify(r.body));
  const inv = r.body;
  assert.match(inv.number, new RegExp(`^RE-${new Date().getFullYear()}-0001$`));
  assert.strictEqual(Number(inv.net), net);
  assert.ok(Math.abs(Number(inv.gross) - Number(inv.net) * 1.19) < 0.02);
  r = await a.post('/api/billing/invoices').send({ customer_id: cust.id, month: month(), force: true });
  assert.strictEqual(r.status, 409, 'keine zweite Rechnung für denselben Monat');
  r = await a.get(`/api/billing/invoices/${inv.id}.pdf`).buffer(true);
  assert.strictEqual(r.headers['content-type'], 'application/pdf');

  // Kunde sieht nur eigene Rechnungen
  const k = await h.login('kunde.mueller');
  r = await k.get('/api/portal/invoices');
  assert.deepStrictEqual(r.body.map((x) => x.number), [inv.number]);
  assert.strictEqual((await k.get(`/api/billing/invoices/${inv.id}.pdf`)).status, 200);
  const other = await h.db.one(`SELECT id FROM customers WHERE name = 'Bau AG Unterland'`);
  r = await a.post('/api/billing/invoices').send({ customer_id: other.id, month: month(), force: true });
  assert.strictEqual(r.status, 201);
  assert.match(r.body.number, /-0002$/);
  assert.strictEqual((await k.get(`/api/billing/invoices/${r.body.id}.pdf`)).status, 404);

  // Versand, bezahlt, Storno -> neue Rechnung möglich
  mailer.sentLog.length = 0;
  r = await a.post(`/api/billing/invoices/${inv.id}/send`);
  assert.strictEqual(r.status, 200, JSON.stringify(r.body));
  assert.strictEqual(mailer.sentLog.length, 1);
  r = await a.post(`/api/billing/invoices/${inv.id}/status`).send({ status: 'paid' });
  assert.strictEqual(r.body.status, 'paid');
  r = await a.post(`/api/billing/invoices/${inv.id}/cancel`).send({});
  assert.strictEqual(r.status, 400, 'Grund ist Pflicht');
  r = await a.post(`/api/billing/invoices/${inv.id}/cancel`).send({ reason: 'Stundensatz falsch' });
  assert.strictEqual(r.status, 200);
  r = await a.post('/api/billing/invoices').send({ customer_id: cust.id, month: month(), force: true });
  assert.strictEqual(r.status, 201);
  assert.match(r.body.number, /-0003$/);
  const audit = await h.db.one(`SELECT count(*)::int AS n FROM audit_log WHERE action LIKE 'invoice_%'`);
  assert.ok(audit.n >= 5);
});

test('Einstellungen: Zuschläge und Rechnungsdaten speichern, Validierung', async () => {
  const a = await h.login('admin');
  const s = (await a.get('/api/settings')).body;
  let r = await a.put('/api/settings').send({ ...s, night_start: '23:00', night_pct: 30, holiday_state: 'BY', iban: 'DE00 1234' });
  assert.strictEqual(r.status, 200, JSON.stringify(r.body));
  assert.strictEqual(r.body.night_pct, 30);
  assert.strictEqual(r.body.holiday_state, 'BY');
  r = await a.put('/api/settings').send({ ...s, night_start: '25:00' });
  assert.strictEqual(r.status, 400);
  r = await a.put('/api/settings').send({ ...s, holiday_state: 'XX' });
  assert.strictEqual(r.status, 400);
  r = await a.put('/api/settings').send({ ...s, invoice_prefix: 'RE 1' });
  assert.strictEqual(r.status, 400);
  await a.put('/api/settings').send(s);
});
