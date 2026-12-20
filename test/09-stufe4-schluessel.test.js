'use strict';
const { test, before, after } = require('node:test');
const assert = require('node:assert');
const h = require('./helpers');
const { tokenUrl } = require('../src/services/qr');

before(h.setup);
after(h.teardown);

const uid = async (username) => (await h.db.one('SELECT id FROM users WHERE username = $1', [username])).id;
const key = (label) => h.db.one('SELECT * FROM keys WHERE label = $1', [label]);
const sig = { w: 600, h: 220, strokes: [[[10, 10], [40, 30], [80, 60], [120, 70], [160, 90], [200, 100], [240, 120], [280, 130], [300, 140]]] };

test('Mitarbeiter sieht Schlüssel am Objekt, übernimmt aus der Aufbewahrung und übergibt mit Unterschrift', async () => {
  const y = await h.login('k.yilmaz'); // im Dienst in der Lagerhalle, hält Generalschlüssel + Funkgerät
  let r = await y.get('/api/my/keys');
  assert.strictEqual(r.status, 200);
  assert.deepStrictEqual(r.body.mine.map((k) => k.label).sort(), ['Funkgerät 1', 'Generalschlüssel Halle']);
  const st = (await y.get('/api/my/status')).body.shift;
  assert.strictEqual(st.keysMine, 2);
  const tor = await key('Schlüssel Rolltor Süd');
  r = await y.post('/api/my/keys/take').send({ key_ids: [tor.id] });
  assert.strictEqual(r.status, 201);
  assert.strictEqual((await key('Schlüssel Rolltor Süd')).holder_user_id, await uid('k.yilmaz'));
  // Doppelt übernehmen geht nicht
  r = await y.post('/api/my/keys/take').send({ key_ids: [tor.id] });
  assert.strictEqual(r.status, 400);
  // Übergabe an Kollegin ohne Unterschrift -> abgelehnt
  const koch = await uid('j.koch');
  r = await y.post('/api/my/keys/handover').send({ key_ids: [tor.id], to_kind: 'employee', to_user_id: koch });
  assert.strictEqual(r.status, 400);
  r = await y.post('/api/my/keys/handover').send({ key_ids: [tor.id], to_kind: 'employee', to_user_id: koch, strokes: sig, note: 'Ablösung' });
  assert.strictEqual(r.status, 201, JSON.stringify(r.body));
  assert.strictEqual((await key('Schlüssel Rolltor Süd')).holder_user_id, koch);
  // Fremden Schlüssel kann man nicht übergeben
  r = await y.post('/api/my/keys/handover').send({ key_ids: [tor.id], to_kind: 'storage' });
  assert.strictEqual(r.status, 400);
  // Protokoll-PDF für Beteiligte abrufbar, für Unbeteiligte nicht
  const pdf = await y.get(`/api/keys/handovers/${r.body.id || (await h.db.one('SELECT max(id) AS id FROM key_handovers')).id}.pdf`);
  assert.strictEqual(pdf.status, 200);
  assert.match(pdf.headers['content-type'], /pdf/);
  const other = await h.login('d.richter');
  assert.strictEqual((await other.get(`/api/keys/handovers/${(await h.db.one('SELECT max(id) AS id FROM key_handovers')).id}.pdf`)).status, 403);
});

test('Dienstende mit Schlüsseln erzeugt Warnung; Rückgabe in die Aufbewahrung erledigt sie', async () => {
  const lager = await h.db.one(`SELECT qr_token, lat, lng FROM objects WHERE name = 'Lagerhalle Müller'`);
  const y = await h.login('k.yilmaz');
  let r = await y.post('/api/scan').send({ action: 'check_out', code: tokenUrl(lager.qr_token), lat: lager.lat, lng: lager.lng, accuracy: 8 });
  assert.strictEqual(r.status, 200);
  assert.strictEqual(r.body.keysHeld.length, 2);
  const yid = await uid('k.yilmaz');
  let a = await h.db.one(`SELECT * FROM alerts WHERE type = 'keys' AND user_id = $1 ORDER BY id DESC LIMIT 1`, [yid]);
  assert.ok(a && !a.acknowledged_at);
  const ids = (await h.db.many('SELECT id FROM keys WHERE holder_user_id = $1', [yid])).map((x) => x.id);
  r = await y.post('/api/my/keys/handover').send({ key_ids: ids, to_kind: 'storage' });
  assert.strictEqual(r.status, 201, JSON.stringify(r.body));
  a = await h.db.one('SELECT acknowledged_at FROM alerts WHERE id = $1', [a.id]);
  assert.ok(a.acknowledged_at);
  assert.strictEqual((await h.db.one('SELECT count(*)::int AS n FROM keys WHERE holder_user_id = $1', [yid])).n, 0);
});

test('Verwaltung: Liste, Anlegen, Ausgabe an Kunden, Sichtbarkeit nach Filiale', async () => {
  const a = await h.login('admin');
  const lager = await h.db.one(`SELECT id FROM objects WHERE name = 'Lagerhalle Müller'`);
  let r = await a.post('/api/keys').send({ object_id: lager.id, label: 'Ersatzschlüssel Büro', code: 'S-09', kind: 'key', home: 'Tresor' });
  assert.strictEqual(r.status, 201);
  const k = r.body;
  r = await a.post('/api/keys/handover').send({ key_ids: [k.id], to_kind: 'external', to_label: 'Herr Müller (Kunde)', strokes: sig });
  assert.strictEqual(r.status, 201);
  assert.strictEqual((await key('Ersatzschlüssel Büro')).holder_name, 'Herr Müller (Kunde)');
  const list = (await a.get('/api/keys')).body;
  assert.ok(list.find((x) => x.id === k.id).holder === 'Herr Müller (Kunde)');
  // Löschen mit Protokoll -> nur deaktiviert
  r = await a.del(`/api/keys/${k.id}`);
  assert.strictEqual(r.body.deactivated, true);
  // Filialleitung Heilbronn sieht keine Schlüssel aus Neckarsulm
  const fl = await h.login('filiale.hn');
  const fk = (await fl.get('/api/keys')).body;
  assert.ok(fk.length > 0);
  assert.ok(fk.every((x) => ['Lagerhalle Müller', 'Bürogebäude Neckarbogen'].includes(x.object_name)));
  // Subunternehmer-Admin darf nichts anlegen
  const sub = await h.login('nordwacht');
  r = await sub.post('/api/keys').send({ object_id: lager.id, label: 'Test' });
  assert.strictEqual(r.status, 403);
  // Kunde sieht Protokoll des eigenen Objekts
  const kd = await h.login('kunde.mueller');
  const hid = (await h.db.one(`SELECT max(h.id) AS id FROM key_handovers h JOIN objects o ON o.id = h.object_id WHERE o.name = 'Lagerhalle Müller'`)).id;
  assert.strictEqual((await kd.get(`/api/keys/handovers/${hid}.pdf`)).status, 200);
});
