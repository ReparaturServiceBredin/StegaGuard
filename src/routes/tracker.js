'use strict';
/**
 * Schnittstelle für GPS-Tracker (eigene Geräte statt Handy-GPS).
 *
 * Zwei Wege, Positionen zu empfangen:
 *  1. OsmAnd-Protokoll direkt: GET/POST /api/tracker/osmand/<Geräte-Schlüssel>?id=…&lat=…&lon=…&timestamp=…
 *     (Traccar-Client-App, viele 4G-Tracker mit HTTP-Upload).
 *  2. Traccar-Server als Vermittler (für Tracker mit eigenen Binärprotokollen wie GT06, Teltonika, Queclink …):
 *     Traccar leitet jede Position per „Position Forwarding“ als JSON an POST /api/tracker/traccar weiter,
 *     abgesichert mit „Authorization: Bearer <Webhook-Schlüssel>“.
 *
 * Datenschutz: Positionen werden NUR gespeichert, solange der zugeordnete Mitarbeiter im Dienst ist
 * (offener Check-in). Außerhalb des Dienstes wird lediglich „zuletzt gesehen“ und der Akkustand vermerkt.
 * Aufbewahrung: company.tracker_retention_days (Standard 30 Tage).
 */
const express = require('express');
const crypto = require('crypto');
const rateLimit = require('express-rate-limit');
const db = require('../db');
const config = require('../config');
const v = require('../services/validate');
const { requireRole } = require('../middleware/auth');
const { bad, notFound, conflict } = require('../services/errors');
const { audit } = require('../services/audit');
const { recordScope } = require('../services/scope');

/* ===================== Empfang (ohne Login) ===================== */

const pub = express.Router();
pub.use(express.urlencoded({ extended: false, limit: '20kb' }));
pub.use(rateLimit({ windowMs: 60 * 1000, limit: config.isProd ? 600 : 100000, standardHeaders: true, legacyHeaders: false }));

const safeEq = (a, b) => {
  const x = Buffer.from(String(a || ''));
  const y = Buffer.from(String(b || ''));
  return x.length === y.length && x.length > 0 && crypto.timingSafeEqual(x, y);
};

function num(x) {
  if (x === undefined || x === null || x === '') return null;
  const n = Number(x);
  return Number.isFinite(n) ? n : null;
}

/** Zeitstempel: Unix-Sekunden, Unix-Millisekunden oder ISO-Text. Unplausible Werte → Empfangszeit. */
function parseTime(x) {
  const now = Date.now();
  let t = null;
  if (x != null && x !== '') {
    const n = Number(x);
    if (Number.isFinite(n)) t = n > 1e12 ? n : n * 1000;
    else { const d = Date.parse(String(x)); if (!Number.isNaN(d)) t = d; }
  }
  if (t == null || t > now + 5 * 60000 || t < now - 7 * 86400000) return new Date(now);
  return new Date(t);
}

/**
 * Verarbeitet eine Position. p: { lat, lng, at, accuracy, speedKmh, battery, alarm }
 * Liefert { stored, reason? }.
 */
async function ingest(device, p) {
  const c = await db.one('SELECT tracker_enabled FROM company WHERE id = 1');
  if (!c || !c.tracker_enabled) return { stored: false, reason: 'Tracker-Schnittstelle ist abgeschaltet.' };
  if (!device.active) return { stored: false, reason: 'Gerät ist deaktiviert.' };
  if (p.lat == null || p.lng == null || Math.abs(p.lat) > 90 || Math.abs(p.lng) > 180 || (p.lat === 0 && p.lng === 0)) {
    return { stored: false, reason: 'Ungültige Position.' };
  }
  const shift = device.user_id ? await db.one(
    `SELECT s.id, s.object_id, s.started_at, u.display_name, o.name AS object_name FROM shifts s
       JOIN users u ON u.id = s.user_id JOIN objects o ON o.id = s.object_id
      WHERE s.user_id = $1 AND s.ended_at IS NULL`, [device.user_id]) : null;
  await db.query('UPDATE tracker_devices SET last_seen_at = now(), last_battery = COALESCE($2, last_battery), last_in_shift = $3 WHERE id = $1',
    [device.id, p.battery, !!shift]);
  if (!shift) return { stored: false, reason: 'Kein laufender Dienst – Position wird nicht gespeichert.' };
  const at = p.at < new Date(shift.started_at) ? null : p.at;
  if (!at) return { stored: false, reason: 'Position liegt vor Dienstbeginn.' };
  await db.query(
    `INSERT INTO tracker_positions(device_id, user_id, shift_id, recorded_at, lat, lng, accuracy_m, speed_kmh, battery)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
    [device.id, device.user_id, shift.id, at, p.lat, p.lng, p.accuracy, p.speedKmh, p.battery]);

  // Notruf-Taste am Tracker
  if (p.alarm && /sos|panic|emergency/i.test(String(p.alarm))) {
    const recent = await db.one(`SELECT id FROM alerts WHERE type = 'sos' AND user_id = $1 AND acknowledged_at IS NULL AND created_at > now() - interval '5 minutes'`, [device.user_id]);
    if (recent) await db.query('UPDATE alerts SET lat = $2, lng = $3, accuracy_m = $4 WHERE id = $1', [recent.id, p.lat, p.lng, p.accuracy]);
    else {
      await db.query(
        `INSERT INTO alerts(type, shift_id, user_id, object_id, message, lat, lng, accuracy_m) VALUES ('sos',$1,$2,$3,$4,$5,$6,$7)`,
        [shift.id, device.user_id, shift.object_id, `NOTRUF (GPS-Tracker „${device.name}“) von ${shift.display_name} – ${shift.object_name}`, p.lat, p.lng, p.accuracy]);
    }
  }
  // Akku fast leer: einmal pro Dienst melden
  if (p.battery != null && p.battery <= 15) {
    const had = await db.one(`SELECT id FROM alerts WHERE type = 'tracker' AND shift_id = $1`, [shift.id]);
    if (!had) {
      await db.query(`INSERT INTO alerts(type, shift_id, user_id, object_id, message) VALUES ('tracker',$1,$2,$3,$4)`,
        [shift.id, device.user_id, shift.object_id, `Akku des GPS-Trackers „${device.name}“ (${shift.display_name}) bei ${Math.round(p.battery)} %`]);
    }
  }
  return { stored: true };
}

/** OsmAnd-Protokoll: Parameter in Query-String oder Formular. Geschwindigkeit in Knoten. */
async function osmand(req, res) {
  const q = { ...req.query, ...(req.body && typeof req.body === 'object' ? req.body : {}) };
  const device = await db.one('SELECT * FROM tracker_devices WHERE token = $1', [String(req.params.token || '')]);
  if (!device) return res.status(404).send('unbekanntes Gerät');
  const speed = num(q.speed);
  const r = await ingest(device, {
    lat: num(q.lat), lng: num(q.lon ?? q.lng), at: parseTime(q.timestamp),
    accuracy: num(q.accuracy ?? q.hdop), speedKmh: speed == null ? null : Math.round(speed * 1.852 * 10) / 10,
    battery: num(q.batt ?? q.battery), alarm: q.alarm,
  });
  res.status(200).json(r);
}
pub.get('/osmand/:token', osmand);
pub.post('/osmand/:token', osmand);

/** Traccar „Position Forwarding“ (forward.json=true). */
pub.post('/traccar', express.json({ limit: '50kb' }), async (req, res) => {
  const c = await db.one('SELECT tracker_webhook_token FROM company WHERE id = 1');
  const auth = String(req.get('authorization') || '').replace(/^Bearer\s+/i, '');
  if (!c || !c.tracker_webhook_token || !safeEq(auth, c.tracker_webhook_token)) return res.status(401).json({ error: 'Nicht autorisiert.' });
  const pos = (req.body && req.body.position) || {};
  const dev = (req.body && req.body.device) || {};
  const ident = String(dev.uniqueId || pos.deviceId || '').slice(0, 64);
  const device = ident ? await db.one('SELECT * FROM tracker_devices WHERE identifier = $1', [ident]) : null;
  if (!device) return res.status(200).json({ stored: false, reason: 'Gerät ist in StegaGuard nicht angelegt.' });
  const a = pos.attributes || {};
  const speed = num(pos.speed);
  const r = await ingest(device, {
    lat: num(pos.latitude), lng: num(pos.longitude), at: parseTime(pos.fixTime || pos.deviceTime),
    accuracy: num(pos.accuracy), speedKmh: speed == null ? null : Math.round(speed * 1.852 * 10) / 10,
    battery: num(a.batteryLevel), alarm: a.alarm,
  });
  res.status(200).json(r);
});

/* ===================== Verwaltung ===================== */

const router = express.Router();
const SUPER = requireRole('superadmin');
const ADMIN = requireRole('superadmin', 'sub_admin', 'branch_admin');
const idParam = (req) => v.int(req.params.id, 'ID', { required: true, min: 1 });

const setupUrl = (token) => `${config.publicUrl}/api/tracker/osmand/${token}`;

router.get('/trackers', SUPER, async (req, res) => {
  const c = await db.one('SELECT tracker_enabled, tracker_webhook_token, tracker_retention_days FROM company WHERE id = 1');
  const rows = await db.many(
    `SELECT d.id, d.name, d.identifier, d.token, d.user_id, d.active, d.last_seen_at, d.last_battery, d.last_in_shift, d.created_at,
            u.display_name, sub.name AS subcontractor_name,
            (SELECT count(*) FROM tracker_positions p WHERE p.device_id = d.id AND p.recorded_at > now() - interval '24 hours')::int AS positions_24h
       FROM tracker_devices d LEFT JOIN users u ON u.id = d.user_id LEFT JOIN subcontractors sub ON sub.id = u.subcontractor_id
      ORDER BY d.active DESC, d.name`);
  res.json({
    enabled: c.tracker_enabled, retention_days: c.tracker_retention_days,
    webhook_url: `${config.publicUrl}/api/tracker/traccar`, webhook_token: c.tracker_webhook_token,
    devices: rows.map((d) => ({ ...d, setup_url: setupUrl(d.token) })),
  });
});

function deviceInput(b) {
  const identifier = v.str(b.identifier, 'Geräte-ID', { required: true, max: 64 });
  if (!/^[\w.:-]+$/.test(identifier)) throw bad('Geräte-ID: nur Buchstaben, Ziffern, Punkt, Doppelpunkt, Binde- und Unterstrich.');
  return {
    name: v.str(b.name, 'Bezeichnung', { required: true, max: 80 }),
    identifier,
    user_id: v.int(b.user_id, 'Mitarbeiter', { min: 1 }),
    active: v.bool(b.active, true),
  };
}

async function checkUser(userId) {
  if (!userId) return;
  const u = await db.one(`SELECT id FROM users WHERE id = $1 AND role = 'employee'`, [userId]);
  if (!u) throw bad('Bitte einen Mitarbeiter auswählen.');
}

router.post('/trackers', SUPER, async (req, res) => {
  const d = deviceInput(req.body);
  await checkUser(d.user_id);
  const token = config.randomToken(24);
  const row = await db.one(
    `INSERT INTO tracker_devices(name, identifier, token, user_id, active) VALUES ($1,$2,$3,$4,$5)
     ON CONFLICT (identifier) DO NOTHING RETURNING id`, [d.name, d.identifier, token, d.user_id, d.active]);
  if (!row) throw conflict('Ein Gerät mit dieser Geräte-ID ist bereits angelegt.');
  await audit(req, 'create', 'tracker', row.id, d);
  res.status(201).json({ id: row.id, setup_url: setupUrl(token) });
});

router.put('/trackers/:id', SUPER, async (req, res) => {
  const id = idParam(req);
  const d = deviceInput(req.body);
  await checkUser(d.user_id);
  const old = await db.one('SELECT name, identifier, user_id, active FROM tracker_devices WHERE id = $1', [id]);
  if (!old) throw notFound('Gerät nicht gefunden.');
  const dup = await db.one('SELECT id FROM tracker_devices WHERE identifier = $1 AND id <> $2', [d.identifier, id]);
  if (dup) throw conflict('Ein Gerät mit dieser Geräte-ID ist bereits angelegt.');
  await db.query('UPDATE tracker_devices SET name=$1, identifier=$2, user_id=$3, active=$4 WHERE id=$5', [d.name, d.identifier, d.user_id, d.active, id]);
  const ch = {};
  for (const k of Object.keys(d)) if (String(old[k]) !== String(d[k])) ch[k] = { alt: old[k], neu: d[k] };
  await audit(req, 'update', 'tracker', id, ch);
  res.json({ ok: true });
});

router.delete('/trackers/:id', SUPER, async (req, res) => {
  const id = idParam(req);
  const row = await db.one('DELETE FROM tracker_devices WHERE id = $1 RETURNING id, name, identifier', [id]);
  if (!row) throw notFound();
  await audit(req, 'delete', 'tracker', id, row);
  res.json({ ok: true });
});

/** Neuen Geräte-Schlüssel erzeugen (z. B. wenn die Adresse in falsche Hände geraten ist). */
router.post('/trackers/:id/token', SUPER, async (req, res) => {
  const id = idParam(req);
  const token = config.randomToken(24);
  const row = await db.one('UPDATE tracker_devices SET token = $2 WHERE id = $1 RETURNING id, name', [id, token]);
  if (!row) throw notFound();
  await audit(req, 'tracker_token', 'tracker', id, { name: row.name });
  res.json({ setup_url: setupUrl(token) });
});

router.post('/trackers/webhook-token', SUPER, async (req, res) => {
  const token = config.randomToken(32);
  await db.query('UPDATE company SET tracker_webhook_token = $1 WHERE id = 1', [token]);
  await audit(req, 'tracker_webhook_token', 'company', 1, { erneuert: true });
  res.json({ webhook_token: token });
});

/** Mitarbeiter, denen ein Tracker zugeordnet werden kann. */
router.get('/trackers/users', SUPER, async (req, res) => {
  res.json(await db.many(`SELECT u.id, u.display_name, sub.name AS subcontractor_name FROM users u LEFT JOIN subcontractors sub ON sub.id = u.subcontractor_id
    WHERE u.role = 'employee' AND u.active ORDER BY u.display_name`));
});

/** Wegstrecke eines Dienstes (nur Positionen während des Dienstes). */
router.get('/shifts/:id/track', ADMIN, async (req, res) => {
  const id = idParam(req);
  const params = [id];
  const scope = recordScope(req.user, params, 's');
  const s = await db.one(`SELECT s.id FROM shifts s WHERE s.id = $1 AND ${scope}`, params);
  if (!s) throw notFound('Dienst nicht gefunden.');
  const points = await db.many(
    `SELECT p.recorded_at, p.lat, p.lng, p.accuracy_m, p.speed_kmh, p.battery, d.name AS device_name
       FROM tracker_positions p JOIN tracker_devices d ON d.id = p.device_id WHERE p.shift_id = $1 ORDER BY p.recorded_at LIMIT 5000`, [id]);
  res.json({ points });
});

module.exports = { publicRouter: pub, router, ingest, parseTime };
