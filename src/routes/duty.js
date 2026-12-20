'use strict';
/** Mitarbeiter im Dienst: eigener Dienstplan, Wachbuch, Unterschrift/Abschluss, Notruf (SOS). */
const express = require('express');
const db = require('../db');
const v = require('../services/validate');
const { requireRole } = require('../middleware/auth');
const { HttpError, bad, notFound, conflict } = require('../services/errors');
const report = require('../services/report');

const router = express.Router();
const EMP = requireRole('employee');

const CATEGORIES = ['Rundgang', 'Sicherheit', 'Schaden', 'Technik', 'Besucher', 'Brand/Notfall', 'Übergabe', 'Sonstiges'];
const MAX_PHOTOS = 5;
const MAX_PHOTO_BYTES = 1.5 * 1024 * 1024;

/* ---------------- Eigener Dienstplan ---------------- */

router.get('/my/plan', EMP, async (req, res) => {
  const rows = await db.many(
    `SELECT p.id, p.starts_at, p.ends_at, p.note, o.name AS object_name, o.address AS object_address, concat_ws(': ', ord.title, pos.title) AS order_title,
            s.id AS shift_id, s.started_at AS actual_started_at, s.ended_at AS actual_ended_at
       FROM planned_shifts p JOIN objects o ON o.id = p.object_id LEFT JOIN orders ord ON ord.id = p.order_id LEFT JOIN order_positions pos ON pos.id = p.position_id
       LEFT JOIN shifts s ON s.planned_shift_id = p.id
      WHERE p.user_id = $1 AND p.ends_at > now() - interval '2 days' AND p.starts_at < now() + interval '21 days'
      ORDER BY p.starts_at`, [req.user.id]);
  res.json(rows);
});

/* ---------------- Wachbuch ---------------- */

async function myOpenShift(userId) {
  return db.one('SELECT id, object_id FROM shifts WHERE user_id = $1 AND ended_at IS NULL', [userId]);
}

function decodePhoto(dataUrl) {
  const m = /^data:(image\/(jpeg|png|webp));base64,([A-Za-z0-9+/=]+)$/.exec(String(dataUrl || ''));
  if (!m) throw bad('Foto: nur JPEG, PNG oder WebP erlaubt.');
  const buf = Buffer.from(m[3], 'base64');
  if (buf.length > MAX_PHOTO_BYTES) throw bad('Foto zu groß (max. 1,5 MB).');
  // Signatur prüfen statt dem angegebenen Typ zu vertrauen
  const isJpeg = buf[0] === 0xff && buf[1] === 0xd8;
  const isPng = buf.slice(0, 4).toString('hex') === '89504e47';
  const isWebp = buf.slice(0, 4).toString() === 'RIFF' && buf.slice(8, 12).toString() === 'WEBP';
  if (!(isJpeg || isPng || isWebp)) throw bad('Foto: Dateiinhalt ist kein gültiges Bild.');
  return { mime: isJpeg ? 'image/jpeg' : isPng ? 'image/png' : 'image/webp', data: buf };
}

router.get('/my/incidents', EMP, async (req, res) => {
  const open = await myOpenShift(req.user.id);
  if (!open) return res.json([]);
  res.json(await db.many(
    `SELECT i.id, i.category, i.severity, i.text, i.created_at, u.display_name,
            (SELECT array_agg(id ORDER BY id) FROM incident_photos ph WHERE ph.incident_id = i.id) AS photo_ids
       FROM incidents i LEFT JOIN users u ON u.id = i.user_id WHERE i.shift_id = $1 ORDER BY i.created_at DESC`, [open.id]));
});

router.post('/my/incidents', EMP, async (req, res) => {
  const open = await myOpenShift(req.user.id);
  if (!open) throw conflict('Einträge ins Wachbuch sind nur während eines laufenden Dienstes möglich.', { code: 'not_on_duty' });
  const b = req.body;
  const category = v.oneOf(b.category, 'Kategorie', CATEGORIES, { required: true });
  const severity = v.oneOf(b.severity || 'info', 'Dringlichkeit', ['info', 'important', 'critical']);
  const text = v.str(b.text, 'Beschreibung', { required: true, max: 4000, min: 3 });
  const photos = Array.isArray(b.photos) ? b.photos : [];
  if (photos.length > MAX_PHOTOS) throw bad(`Höchstens ${MAX_PHOTOS} Fotos pro Eintrag.`);
  const decoded = photos.map(decodePhoto);
  const lat = v.num(b.lat, 'Breitengrad', { min: -90, max: 90 });
  const lng = v.num(b.lng, 'Längengrad', { min: -180, max: 180 });
  const acc = v.num(b.accuracy, 'Genauigkeit', { min: 0, max: 100000 });
  const row = await db.tx(async (t) => {
    const inc = (await t.query(
      `INSERT INTO incidents(shift_id, user_id, object_id, category, severity, text, lat, lng, accuracy_m)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING id, created_at`,
      [open.id, req.user.id, open.object_id, category, severity, text, lat, lng, acc])).rows[0];
    for (const p of decoded) await t.query('INSERT INTO incident_photos(incident_id, mime, data) VALUES ($1,$2,$3)', [inc.id, p.mime, p.data]);
    if (severity === 'critical') {
      await t.query(`INSERT INTO alerts(type, shift_id, user_id, object_id, incident_id, message, lat, lng, accuracy_m)
        VALUES ('incident',$1,$2,$3,$4,$5,$6,$7,$8)`,
        [open.id, req.user.id, open.object_id, inc.id, `Kritisches Ereignis im Wachbuch (${category}): ${text.slice(0, 80)}`, lat, lng, acc]);
    }
    return inc;
  });
  res.status(201).json({ id: row.id, createdAt: row.created_at, photos: decoded.length });
});

/* ---------------- Unterschrift & Abschluss ---------------- */

async function ownRecentShift(userId, id) {
  const s = await db.one(
    `SELECT s.*, o.name AS object_name FROM shifts s JOIN objects o ON o.id = s.object_id WHERE s.id = $1 AND s.user_id = $2`, [id, userId]);
  if (!s) throw notFound('Dienst nicht gefunden.');
  if (s.ended_at && Date.now() - new Date(s.ended_at) > 24 * 3600000) throw bad('Unterschriften sind nur bis 24 Stunden nach Dienstende möglich.');
  return s;
}

function validStrokes(st) {
  if (!st || typeof st !== 'object') throw bad('Unterschrift fehlt.');
  const w = Number(st.w);
  const h = Number(st.h);
  if (!(w > 10 && w <= 3000 && h > 10 && h <= 3000)) throw bad('Unterschrift: ungültiges Format.');
  if (!Array.isArray(st.strokes) || !st.strokes.length || st.strokes.length > 200) throw bad('Bitte im Feld unterschreiben.');
  let points = 0;
  const strokes = st.strokes.map((line) => {
    if (!Array.isArray(line)) throw bad('Unterschrift: ungültiges Format.');
    return line.map((pt) => {
      points++;
      if (!Array.isArray(pt) || pt.length < 2) throw bad('Unterschrift: ungültiges Format.');
      const x = Math.round(Number(pt[0]));
      const y = Math.round(Number(pt[1]));
      if (!Number.isFinite(x) || !Number.isFinite(y) || x < -5 || y < -5 || x > w + 5 || y > h + 5) throw bad('Unterschrift: ungültige Koordinaten.');
      return [x, y];
    });
  });
  if (points > 8000) throw bad('Unterschrift zu umfangreich.');
  if (points < 8) throw bad('Die Unterschrift ist zu kurz. Bitte deutlich unterschreiben.');
  return { w: Math.round(w), h: Math.round(h), strokes };
}

router.get('/my/shifts/:id/signoff', EMP, async (req, res) => {
  const id = v.int(req.params.id, 'ID', { required: true, min: 1 });
  const s = await ownRecentShift(req.user.id, id);
  const order = await report.orderForShift(db, s);
  const sigs = await db.many('SELECT signer_role, signer_name, created_at FROM shift_signatures WHERE shift_id = $1', [id]);
  res.json({
    shiftId: s.id, objectName: s.object_name, startedAt: s.started_at, endedAt: s.ended_at,
    requireSignature: !!(order && order.require_signature), reportMode: order ? order.report_mode : 'shift',
    signatures: sigs, reportSentAt: s.report_sent_at, reportSentTo: s.report_sent_to, reportError: s.report_error,
    skipped: s.signature_skipped_reason,
  });
});

router.post('/my/shifts/:id/signature', EMP, async (req, res) => {
  const id = v.int(req.params.id, 'ID', { required: true, min: 1 });
  const s = await ownRecentShift(req.user.id, id);
  const role = v.oneOf(req.body.signer_role || 'customer', 'Unterzeichner', ['customer', 'guard']);
  const name = role === 'guard' ? req.user.display_name : v.str(req.body.signer_name, 'Name des Unterzeichners', { required: true, max: 120, min: 2 });
  const strokes = validStrokes(req.body.strokes);
  await db.query(
    `INSERT INTO shift_signatures(shift_id, signer_name, signer_role, strokes, created_by) VALUES ($1,$2,$3,$4,$5)
     ON CONFLICT (shift_id, signer_role) DO UPDATE SET signer_name = EXCLUDED.signer_name, strokes = EXCLUDED.strokes, created_at = now(), created_by = EXCLUDED.created_by`,
    [id, name, role, JSON.stringify(strokes), req.user.id]);
  let reportResult = null;
  // Kundenunterschrift nach Dienstende -> Bericht sofort verschicken
  if (role === 'customer' && s.ended_at) reportResult = await sendIfDue(s);
  res.json({ ok: true, report: reportResult });
});

async function sendIfDue(s) {
  const order = await report.orderForShift(db, s);
  if (order && order.report_mode === 'none') return { sent: false, reason: 'Für diesen Auftrag ist kein Berichtsversand vorgesehen.' };
  return report.sendShiftReport(s.id);
}

/** Abschluss ohne Kundenunterschrift (z. B. niemand vor Ort) – Bericht wird trotzdem versendet. */
router.post('/my/shifts/:id/finish', EMP, async (req, res) => {
  const id = v.int(req.params.id, 'ID', { required: true, min: 1 });
  const s = await ownRecentShift(req.user.id, id);
  if (!s.ended_at) throw bad('Der Dienst läuft noch.');
  const reason = v.str(req.body.reason, 'Grund', { max: 300 });
  const hasCustomer = await db.one(`SELECT 1 FROM shift_signatures WHERE shift_id = $1 AND signer_role = 'customer'`, [id]);
  if (!hasCustomer) {
    if (!reason) throw bad('Bitte angeben, warum keine Unterschrift möglich war.');
    await db.query('UPDATE shifts SET signature_skipped_reason = $2 WHERE id = $1', [id, reason]);
  }
  const r = s.report_sent_at ? { sent: true, already: true } : await sendIfDue(s);
  res.json({ ok: true, report: r });
});

/* ---------------- Notruf ---------------- */

router.post('/sos', EMP, async (req, res) => {
  const lat = v.num(req.body.lat, 'Breitengrad', { min: -90, max: 90 });
  const lng = v.num(req.body.lng, 'Längengrad', { min: -180, max: 180 });
  const acc = v.num(req.body.accuracy, 'Genauigkeit', { min: 0, max: 100000 });
  const c = await db.one('SELECT emergency_phone FROM company WHERE id = 1');
  const shift = await db.one('SELECT s.id, s.object_id, o.name FROM shifts s JOIN objects o ON o.id = s.object_id WHERE s.user_id = $1 AND s.ended_at IS NULL', [req.user.id]);
  // Mehrfaches Drücken innerhalb kurzer Zeit erzeugt keinen neuen Alarm, aktualisiert aber den Standort
  const recent = await db.one(`SELECT id FROM alerts WHERE type = 'sos' AND user_id = $1 AND acknowledged_at IS NULL AND created_at > now() - interval '5 minutes'`, [req.user.id]);
  let id;
  if (recent) {
    id = recent.id;
    if (lat != null) await db.query('UPDATE alerts SET lat = $2, lng = $3, accuracy_m = $4 WHERE id = $1', [id, lat, lng, acc]);
  } else {
    const where = shift ? ` – ${shift.name}` : '';
    id = (await db.one(
      `INSERT INTO alerts(type, shift_id, user_id, object_id, message, lat, lng, accuracy_m) VALUES ('sos',$1,$2,$3,$4,$5,$6,$7) RETURNING id`,
      [shift ? shift.id : null, req.user.id, shift ? shift.object_id : null, `NOTRUF von ${req.user.display_name}${where}${lat == null ? ' (ohne Standort)' : ''}`, lat, lng, acc])).id;
  }
  res.json({ ok: true, alertId: id, emergencyPhone: c ? c.emergency_phone : null, withLocation: lat != null });
});

router.get('/sos/:id', EMP, async (req, res) => {
  const id = v.int(req.params.id, 'ID', { required: true, min: 1 });
  const a = await db.one(`SELECT a.id, a.acknowledged_at, u.display_name AS acknowledged_by_name FROM alerts a
    LEFT JOIN users u ON u.id = a.acknowledged_by WHERE a.id = $1 AND a.user_id = $2 AND a.type = 'sos'`, [id, req.user.id]);
  if (!a) throw new HttpError(404, 'Notruf nicht gefunden.');
  res.json(a);
});

module.exports = router;
module.exports.CATEGORIES = CATEGORIES;
module.exports.validStrokes = validStrokes;
