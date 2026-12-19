'use strict';
const { test, before, after } = require('node:test');
const assert = require('node:assert');
const h = require('./helpers');

before(h.setup);
after(h.teardown);

const binary = (req) => req.buffer(true).parse((res, cb) => { const c = []; res.on('data', (d) => c.push(d)); res.on('end', () => cb(null, Buffer.concat(c))); });

test('Live-Übersicht zeigt laufende Dienste und Warnungen', async () => {
  const s = await h.login('admin');
  const r = await s.get('/api/dashboard/live');
  assert.strictEqual(r.status, 200);
  assert.strictEqual(r.body.shifts.length, 4);
  assert.ok(r.body.shifts.some((x) => x.overdue_checkout), 'vergessener Check-out sichtbar');
  assert.ok(r.body.stats.open_alerts > 0);
  assert.strictEqual(r.body.objects.length, 4);
});

test('Subunternehmer-Admin sieht live nur eigene Leute', async () => {
  const s = await h.login('nordwacht');
  const r = await s.get('/api/dashboard/live');
  assert.deepStrictEqual(r.body.shifts.map((x) => x.display_name), ['Kemal Yilmaz']);
  assert.ok(r.body.objects.every((o) => ['Lagerhalle Müller', 'Bürogebäude Neckarbogen'].includes(o.name)));
  const alerts = await s.get('/api/alerts?status=all');
  assert.ok(alerts.body.every((a) => a.subcontractor_name === 'Nordwacht Sicherheit GmbH'));
  const shifts = await s.get('/api/shifts');
  assert.ok(shifts.body.length > 0 && shifts.body.every((x) => x.subcontractor_name === 'Nordwacht Sicherheit GmbH'));
});

test('Protokoll mit Filtern', async () => {
  const s = await h.login('admin');
  const o = await h.db.one(`SELECT id FROM objects WHERE name = 'Lagerhalle Müller'`);
  const r = await s.get(`/api/shifts?object_id=${o.id}`);
  assert.ok(r.body.length > 5 && r.body.every((x) => x.object_name === 'Lagerhalle Müller'));
  const main = await s.get('/api/shifts?subcontractor_id=none');
  assert.ok(main.body.every((x) => !x.subcontractor_name));
  const scans = await s.get('/api/scans?only_issues=1');
  assert.ok(scans.body.length > 0 && scans.body.every((x) => !x.inside_geofence));
  const bad = await s.get('/api/shifts?from=gestern');
  assert.strictEqual(bad.status, 400);
});

test('Warnung quittieren', async () => {
  const s = await h.login('admin');
  const open = await s.get('/api/alerts');
  const id = open.body[0].id;
  assert.strictEqual((await s.post(`/api/alerts/${id}/ack`).send({})).status, 200);
  assert.strictEqual((await s.post(`/api/alerts/${id}/ack`).send({})).status, 404);
});

test('Korrektur eines vergessenen Check-outs wird protokolliert', async () => {
  const s = await h.login('admin');
  const sh = await h.db.one(`SELECT s.id, s.started_at FROM shifts s JOIN users u ON u.id = s.user_id WHERE u.username = 't.becker' AND s.ended_at IS NULL`);
  const end = new Date(new Date(sh.started_at).getTime() + 10 * 3600000);
  let r = await s.put(`/api/shifts/${sh.id}`).send({ started_at: sh.started_at, ended_at: end.toISOString(), reason: '' });
  assert.strictEqual(r.status, 400, 'Begründung Pflicht');
  r = await s.put(`/api/shifts/${sh.id}`).send({ started_at: sh.started_at, ended_at: end.toISOString(), reason: 'Laut Dienstbuch 10h' });
  assert.strictEqual(r.status, 200, JSON.stringify(r.body));
  const d = await s.get(`/api/shifts/${sh.id}`);
  assert.strictEqual(d.body.corrected, true);
  assert.strictEqual(d.body.corrections.length, 1);
  assert.ok(Math.abs(Number(d.body.hours) - 10) < 0.01);
  assert.ok(d.body.alerts.filter((a) => a.type === 'missing_checkout').every((a) => a.acknowledged_at));
  const audit = await s.get('/api/audit?entity=shift');
  assert.ok(audit.body.some((a) => a.action === 'shift_correct' && a.entity_id === String(sh.id)));
  // Sub-Admin darf nicht korrigieren
  const sub = await h.login('nordwacht');
  assert.strictEqual((await sub.put(`/api/shifts/${sh.id}`).send({ started_at: sh.started_at, reason: 'xxxxxx' })).status, 403);
});

test('Stundenauswertung je Gruppierung', async () => {
  const s = await h.login('admin');
  for (const g of ['user', 'subcontractor', 'object', 'branch']) {
    const r = await s.get(`/api/reports/hours?group=${g}`);
    assert.strictEqual(r.status, 200);
    assert.ok(r.body.totalHours > 50, `${g}: ${r.body.totalHours}`);
  }
  const subs = await s.get('/api/reports/hours?group=subcontractor');
  assert.ok(subs.body.rows.some((r) => r.name.startsWith('Hauptfirma')));
  const nw = await h.login('nordwacht');
  const own = await nw.get('/api/reports/hours?group=subcontractor');
  assert.deepStrictEqual(own.body.rows.map((r) => r.name), ['Nordwacht Sicherheit GmbH']);
});

test('Exporte CSV und PDF', async () => {
  const s = await h.login('admin');
  for (const kind of ['shifts', 'scans', 'hours']) {
    const c = await s.get(`/api/export/${kind}.csv`);
    assert.strictEqual(c.status, 200);
    assert.match(c.headers['content-type'], /text\/csv/);
    assert.ok(c.text.startsWith('\uFEFF'));
    assert.ok(c.text.split('\r\n').length > 2, kind);
    const p = await binary(s.get(`/api/export/${kind}.pdf?group=object`));
    assert.strictEqual(p.status, 200);
    assert.strictEqual(p.body.subarray(0, 4).toString(), '%PDF');
  }
});
