'use strict';
const { test, before, after } = require('node:test');
const assert = require('node:assert');
const h = require('./helpers');
const jobs = require('../src/services/jobs');

before(h.setup);
after(h.teardown);

const uid = async (username) => (await h.db.one('SELECT id FROM users WHERE username = $1', [username])).id;
const obj = (name) => h.db.one('SELECT id, qr_token, lat, lng FROM objects WHERE name = $1', [name]);
const day = (n) => new Date(Date.now() + n * 86400000).toISOString().slice(0, 10);

test('Alleinarbeit: Check-in startet Lebenszeichen, Ausbleiben erzeugt genau einen Alarm, Rückmeldung setzt zurück', async () => {
  const lager = await obj('Lagerhalle Müller');
  // Yilmaz ist laut Demo-Daten im Dienst in der Lagerhalle (Lebenszeichen alle 30 Min.)
  const yilmaz = await uid('k.yilmaz');
  const s = await h.db.one('SELECT id, welfare_interval_min, welfare_due_at FROM shifts WHERE user_id = $1 AND ended_at IS NULL', [yilmaz]);
  assert.strictEqual(s.welfare_interval_min, 30);
  const emp = await h.login('k.yilmaz');
  let r = await emp.get('/api/my/status');
  assert.strictEqual(r.body.shift.welfareIntervalMin, 30);
  assert.ok(r.body.shift.welfareDueAt);

  // Fälligkeit in die Vergangenheit legen (über Toleranz hinaus)
  await h.db.query(`UPDATE shifts SET welfare_due_at = now() - interval '10 minutes', welfare_notified = FALSE WHERE id = $1`, [s.id]);
  await jobs.checkWelfare();
  await jobs.checkWelfare();
  const alerts = await h.db.many(`SELECT * FROM alerts WHERE type = 'welfare' AND shift_id = $1 AND acknowledged_at IS NULL`, [s.id]);
  assert.strictEqual(alerts.length, 1);
  assert.match(alerts[0].message, /KEINE RÜCKMELDUNG/);

  // Leitstelle sieht den Alarm im Vollbild-Overlay (wie Notruf)
  const a = await h.login('admin');
  r = await a.get('/api/alerts/sos-open');
  assert.ok(r.body.some((x) => x.type === 'welfare' && x.shift_id === Number(s.id)));
  // Subunternehmer-Admin Nordwacht sieht ihn auch (eigener Mitarbeiter)
  const sub = await h.login('nordwacht');
  assert.ok((await sub.get('/api/alerts/sos-open')).body.some((x) => x.type === 'welfare'));

  // Rückmeldung: neue Fälligkeit, Alarm erhält Vermerk
  r = await emp.post('/api/my/welfare');
  assert.strictEqual(r.status, 200);
  assert.ok(new Date(r.body.welfareDueAt) > new Date(Date.now() + 25 * 60000));
  const after1 = await h.db.one('SELECT message FROM alerts WHERE id = $1', [alerts[0].id]);
  assert.match(after1.message, /Rückmeldung erfolgt/);

  // Kontrollscan zählt ebenfalls als Lebenszeichen
  await h.db.query(`UPDATE shifts SET welfare_due_at = now() + interval '1 minute' WHERE id = $1`, [s.id]);
  r = await emp.post('/api/scan').send({ action: 'control', code: `https://stega.example.de/s/${lager.qr_token}`, lat: lager.lat, lng: lager.lng, accuracy: 10 });
  assert.strictEqual(r.status, 200, JSON.stringify(r.body));
  const s2 = await h.db.one('SELECT welfare_due_at FROM shifts WHERE id = $1', [s.id]);
  assert.ok(new Date(s2.welfare_due_at) > new Date(Date.now() + 25 * 60000));

  // Mitarbeiter ohne Lebenszeichen-Objekt
  const becker = await h.login('t.becker');
  const onDuty = await h.db.one('SELECT 1 FROM shifts WHERE user_id = $1 AND ended_at IS NULL', [await uid('t.becker')]);
  if (onDuty) assert.strictEqual((await becker.post('/api/my/welfare')).status, 400);
});

test('Abwesenheiten: Antrag, Freigabe gibt Schichten frei, Krankmeldung sofort, Plan warnt', async () => {
  const emp = await h.login('a.fischer');
  const fischer = await uid('a.fischer');
  // Urlaub in der Vergangenheit nicht möglich
  let r = await emp.post('/api/my/absences').send({ kind: 'vacation', from_date: day(-5), to_date: day(-4) });
  assert.strictEqual(r.status, 400);
  // geplante Schichten von Fischer in den nächsten Tagen
  const planned = await h.db.many(`SELECT id, starts_at FROM planned_shifts WHERE user_id = $1 AND starts_at > now() + interval '1 day' ORDER BY starts_at`, [fischer]);
  assert.ok(planned.length >= 1, 'Fischer hat geplante Schichten');
  const target = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Berlin' }).format(new Date(planned[0].starts_at));
  r = await emp.post('/api/my/absences').send({ kind: 'off', from_date: target, to_date: target, note: 'Umzug' });
  assert.strictEqual(r.status, 201, JSON.stringify(r.body));
  const absId = r.body.id;
  r = await emp.post('/api/my/absences').send({ kind: 'vacation', from_date: target, to_date: target });
  assert.strictEqual(r.status, 409, 'kein doppelter Antrag');
  // Sub-Admin darf fremde Anträge nicht entscheiden
  const sub = await h.login('nordwacht');
  assert.strictEqual((await sub.post(`/api/absences/${absId}/decide`).send({ status: 'approved' })).status, 404);
  const a = await h.login('admin');
  r = await a.get('/api/absences');
  assert.ok(r.body.pending >= 1);
  assert.ok(r.body.rows.find((x) => x.id === absId).planned_in_range >= 1);
  r = await a.post(`/api/absences/${absId}/decide`).send({ status: 'approved' });
  assert.strictEqual(r.status, 200);
  assert.ok(r.body.released >= 1);
  const p = await h.db.one('SELECT user_id FROM planned_shifts WHERE id = $1', [planned[0].id]);
  assert.strictEqual(p.user_id, null, 'Schicht ist wieder offen');
  const al = await h.db.one(`SELECT message FROM alerts WHERE type = 'absence' AND user_id = $1 ORDER BY id DESC LIMIT 1`, [fischer]);
  assert.match(al.message, /wieder offen/);
  // Einplanung trotz Abwesenheit -> Hinweis
  const ps = await h.db.one('SELECT starts_at, ends_at FROM planned_shifts WHERE id = $1', [planned[0].id]);
  r = await a.put(`/api/plan/${planned[0].id}`).send({ user_id: fischer });
  assert.strictEqual(r.status, 409);
  assert.match(r.body.warnings.join(' '), /abwesend/);
  assert.ok(ps);

  // Krankmeldung gilt sofort
  const emp2 = await h.login('t.becker');
  const becker = await uid('t.becker');
  r = await emp2.post('/api/my/absences').send({ kind: 'sick', from_date: day(0), to_date: day(2) });
  assert.strictEqual(r.status, 201);
  assert.strictEqual(r.body.status, 'approved');
  const st = await h.db.one('SELECT status FROM absences WHERE id = $1', [r.body.id]);
  assert.strictEqual(st.status, 'approved');
  const alert = await h.db.one(`SELECT count(*)::int AS n FROM alerts WHERE type = 'absence' AND user_id = $1`, [becker]);
  assert.ok(alert.n >= 1);
  r = await emp2.get('/api/my/absences');
  assert.ok(r.body.some((x) => x.kind === 'sick' && x.status === 'approved'));
  // offenen Antrag zurückziehen
  r = await emp2.post('/api/my/absences').send({ kind: 'vacation', from_date: day(40), to_date: day(45) });
  assert.strictEqual((await emp2.post(`/api/my/absences/${r.body.id}/cancel`)).status, 200);
});

test('Schichtbörse: nur passende offene Schichten, Übernahme mit Prüfung, kein Doppel', async () => {
  const a = await h.login('admin');
  const buero = await obj('Bürogebäude Neckarbogen');
  const logi = await obj('Logistikzentrum Neckarsulm');
  const base = new Date(Date.now() + 9 * 86400000);
  base.setUTCHours(8, 0, 0, 0);
  const mk = async (o, offsetH) => (await a.post('/api/plan').send({ object_id: o.id, starts_at: new Date(base.getTime() + offsetH * 3600000).toISOString(), ends_at: new Date(base.getTime() + (offsetH + 6) * 3600000).toISOString() })).body.ids[0];
  const bueroShift = await mk(buero, 0);
  const logiShift = await mk(logi, 48);

  // Schneider (Hauptfirma, alle Nachweise inkl. Zuverlässigkeitsprüfung fürs Büro)
  const s = await h.login('m.schneider');
  let r = await s.get('/api/my/open-shifts');
  assert.strictEqual(r.body.enabled, true);
  const mine = r.body.shifts.find((x) => x.id === bueroShift);
  assert.ok(mine && mine.can_claim, JSON.stringify(mine));
  // Wagner (Neckar Security): Büro gehört nicht zu seinen Objekten, Logistik ohne gültigen Ersthelfer
  const w = await h.login('l.wagner');
  r = await w.get('/api/my/open-shifts');
  assert.ok(!r.body.shifts.some((x) => x.id === bueroShift), 'fremdes Objekt nicht sichtbar');
  const lw = r.body.shifts.find((x) => x.id === logiShift);
  assert.ok(lw && !lw.can_claim);
  assert.match(lw.reasons.join(' '), /Ersthelfer/);
  assert.strictEqual((await w.post(`/api/my/open-shifts/${logiShift}/claim`)).status, 409);

  r = await s.post(`/api/my/open-shifts/${bueroShift}/claim`);
  assert.strictEqual(r.status, 200, JSON.stringify(r.body));
  assert.strictEqual((await h.db.one('SELECT user_id FROM planned_shifts WHERE id = $1', [bueroShift])).user_id, await uid('m.schneider'));
  const f = await h.login('a.fischer');
  assert.strictEqual((await f.post(`/api/my/open-shifts/${bueroShift}/claim`)).status, 404, 'schon vergeben');
  const au = await h.db.one(`SELECT count(*)::int AS n FROM audit_log WHERE action = 'shift_claim'`);
  assert.strictEqual(au.n, 1);

  // Schichtbörse abschaltbar
  const st = (await a.get('/api/settings')).body;
  await a.put('/api/settings').send({ ...st, allow_shift_claim: false });
  r = await s.get('/api/my/open-shifts');
  assert.strictEqual(r.body.enabled, false);
  assert.strictEqual((await s.post(`/api/my/open-shifts/${logiShift}/claim`)).status, 403);
  await a.put('/api/settings').send({ ...st, allow_shift_claim: true });
});
