'use strict';
/** Schlüssel & Ausrüstung je Objekt mit lückenlosem Übergabeprotokoll (Unterschrift des Empfängers). */
const express = require('express');
const PDFDocument = require('pdfkit');
const db = require('../db');
const v = require('../services/validate');
const { requireRole } = require('../middleware/auth');
const { bad, notFound, forbidden } = require('../services/errors');
const { audit } = require('../services/audit');
const { objectScope, ADMIN_ROLES } = require('../services/scope');
const { validStrokes } = require('./duty');
const { drawSignature, header } = require('../services/report');
const { toBuffer } = require('../services/pdf');
const { fmtDateTime } = require('../services/format');

const router = express.Router();
const ADMIN = requireRole(...ADMIN_ROLES);
const LEAD = requireRole('superadmin', 'branch_admin');
const EMP = requireRole('employee');
const KINDS = ['key', 'card', 'radio', 'device', 'document', 'other'];
const idParam = (req) => v.int(req.params.id, 'ID', { required: true, min: 1 });

const KEY_SELECT = `
  SELECT k.id, k.object_id, k.label, k.code, k.kind, k.home, k.active, k.holder_user_id, k.holder_name, k.held_since,
         hu.display_name AS holder_display, o.name AS object_name,
         (SELECT count(*) FROM key_handover_items i WHERE i.key_id = k.id) AS handover_count
    FROM keys k JOIN objects o ON o.id = k.object_id LEFT JOIN users hu ON hu.id = k.holder_user_id`;

const holderText = (k) => k.holder_display || k.holder_name || null;

async function visibleObjectId(user, objectId) {
  const params = [objectId];
  const o = await db.one(`SELECT o.id, o.name FROM objects o WHERE o.id = $1 AND ${objectScope(user, params, 'o')}`, params);
  if (!o) throw notFound('Objekt nicht gefunden.');
  return o;
}

/* ---------------- Verwaltung ---------------- */

router.get('/keys', ADMIN, async (req, res) => {
  const params = [];
  const conds = [objectScope(req.user, params, 'o')];
  const oid = v.int(req.query.object_id, 'Objekt', { min: 1 });
  if (oid) { params.push(oid); conds.push(`k.object_id = $${params.length}`); }
  if (req.query.all !== '1') conds.push('k.active');
  const rows = await db.many(`${KEY_SELECT} WHERE ${conds.join(' AND ')} ORDER BY o.name, k.label`, params);
  res.json(rows.map((k) => ({ ...k, holder: holderText(k) })));
});

function keyInput(b) {
  return {
    label: v.str(b.label, 'Bezeichnung', { required: true, max: 120 }),
    code: v.str(b.code, 'Nummer', { max: 60 }),
    kind: v.oneOf(b.kind || 'key', 'Art', KINDS),
    home: v.str(b.home, 'Aufbewahrungsort', { max: 160 }),
    active: v.bool(b.active, true),
  };
}

router.post('/keys', LEAD, async (req, res) => {
  const o = await visibleObjectId(req.user, v.int(req.body.object_id, 'Objekt', { required: true, min: 1 }));
  const k = keyInput(req.body);
  const row = await db.one(`INSERT INTO keys(object_id, label, code, kind, home, active) VALUES ($1,$2,$3,$4,$5,$6) RETURNING *`,
    [o.id, k.label, k.code, k.kind, k.home, k.active]);
  await audit(req, 'create', 'key', row.id, { objekt: o.name, ...k });
  res.status(201).json(row);
});

router.put('/keys/:id', LEAD, async (req, res) => {
  const id = idParam(req);
  const old = await db.one('SELECT * FROM keys WHERE id = $1', [id]);
  if (!old) throw notFound();
  await visibleObjectId(req.user, old.object_id);
  const k = keyInput(req.body);
  const row = await db.one(`UPDATE keys SET label=$2, code=$3, kind=$4, home=$5, active=$6 WHERE id=$1 RETURNING *`, [id, k.label, k.code, k.kind, k.home, k.active]);
  await audit(req, 'update', 'key', id, k);
  res.json(row);
});

router.delete('/keys/:id', LEAD, async (req, res) => {
  const id = idParam(req);
  const old = await db.one(`${KEY_SELECT} WHERE k.id = $1`, [id]);
  if (!old) throw notFound();
  await visibleObjectId(req.user, old.object_id);
  if (Number(old.handover_count) > 0) {
    await db.query('UPDATE keys SET active = FALSE WHERE id = $1', [id]);
    await audit(req, 'deactivate', 'key', id, { bezeichnung: old.label });
    return res.json({ ok: true, deactivated: true });
  }
  await db.query('DELETE FROM keys WHERE id = $1', [id]);
  await audit(req, 'delete', 'key', id, { bezeichnung: old.label });
  res.json({ ok: true });
});

const HANDOVER_SELECT = `
  SELECT h.id, h.object_id, h.shift_id, h.from_label, h.to_label, h.to_kind, h.signer_name, h.note, h.created_at,
         (h.strokes IS NOT NULL) AS signed, o.name AS object_name, cb.display_name AS created_by_name,
         (SELECT json_agg(i.key_label ORDER BY i.key_label) FROM key_handover_items i WHERE i.handover_id = h.id) AS items
    FROM key_handovers h JOIN objects o ON o.id = h.object_id LEFT JOIN users cb ON cb.id = h.created_by`;

router.get('/keys/handovers', ADMIN, async (req, res) => {
  const params = [];
  const conds = [objectScope(req.user, params, 'o')];
  const oid = v.int(req.query.object_id, 'Objekt', { min: 1 });
  if (oid) { params.push(oid); conds.push(`h.object_id = $${params.length}`); }
  const kid = v.int(req.query.key_id, 'Schlüssel', { min: 1 });
  if (kid) { params.push(kid); conds.push(`h.id IN (SELECT handover_id FROM key_handover_items WHERE key_id = $${params.length})`); }
  res.json(await db.many(`${HANDOVER_SELECT} WHERE ${conds.join(' AND ')} ORDER BY h.created_at DESC LIMIT 300`, params));
});

/**
 * Führt eine Übergabe durch. `from` beschreibt den bisherigen Besitzer (wird je Schlüssel geprüft),
 * `to` den Empfänger. Bei Übergabe an Personen ist eine Unterschrift des Empfängers Pflicht.
 */
async function handover(t, req, { keyIds, objectId, fromUserId, fromLabel, mustHold, to, signerName, strokes, note, shiftId }) {
  keyIds = [...new Set(keyIds)];
  const keys = (await t.query(`SELECT * FROM keys WHERE id = ANY($1::int[]) AND object_id = $2 AND active FOR UPDATE`, [keyIds, objectId])).rows;
  if (keys.length !== keyIds.length) throw bad('Mindestens ein Schlüssel gehört nicht zu diesem Objekt oder ist deaktiviert.');
  for (const k of keys) {
    if (mustHold === 'user' && k.holder_user_id !== fromUserId) throw bad(`„${k.label}“ ist nicht in Ihrem Besitz.`);
    if (mustHold === 'storage' && (k.holder_user_id || k.holder_name)) throw bad(`„${k.label}“ ist nicht in der Aufbewahrung (aktuell bei ${k.holder_name || 'einem Mitarbeiter'}).`);
  }
  const h = (await t.query(
    `INSERT INTO key_handovers(object_id, shift_id, from_user_id, from_label, to_user_id, to_label, to_kind, signer_name, strokes, note, created_by)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) RETURNING id, created_at`,
    [objectId, shiftId || null, fromUserId || null, fromLabel, to.userId || null, to.label, to.kind, signerName || null,
      strokes ? JSON.stringify(strokes) : null, note || null, req.user.id])).rows[0];
  for (const k of keys) {
    await t.query('INSERT INTO key_handover_items(handover_id, key_id, key_label) VALUES ($1,$2,$3)', [h.id, k.id, k.code ? `${k.label} (${k.code})` : k.label]);
    await t.query(`UPDATE keys SET holder_user_id = $2, holder_name = $3, held_since = $4 WHERE id = $1`,
      [k.id, to.kind === 'employee' ? to.userId : null, to.kind === 'external' ? to.label : null, to.kind === 'storage' ? null : h.created_at]);
  }
  // Offene Schlüssel-Warnungen erledigen sich, wenn der Mitarbeiter nichts mehr am Objekt hält
  if (fromUserId) {
    const still = (await t.query('SELECT 1 FROM keys WHERE holder_user_id = $1 AND object_id = $2 AND active LIMIT 1', [fromUserId, objectId])).rows[0];
    if (!still) {
      await t.query(`UPDATE alerts SET acknowledged_at = now(), acknowledged_by = $3, message = message || ' – inzwischen übergeben'
        WHERE type = 'keys' AND user_id = $1 AND object_id = $2 AND acknowledged_at IS NULL`, [fromUserId, objectId, req.user.id]);
    }
  }
  return { id: h.id, keys: keys.map((k) => k.label) };
}

async function recipient(b, objectId) {
  const kind = v.oneOf(b.to_kind, 'Empfänger', ['employee', 'external', 'storage'], { required: true });
  if (kind === 'storage') {
    const o = await db.one('SELECT name FROM objects WHERE id = $1', [objectId]);
    return { kind, label: v.str(b.to_label, 'Aufbewahrungsort', { max: 160 }) || `Aufbewahrung ${o.name}` };
  }
  if (kind === 'employee') {
    const u = await db.one(`SELECT id, display_name, active FROM users WHERE id = $1 AND role = 'employee'`, [v.int(b.to_user_id, 'Mitarbeiter', { required: true, min: 1 })]);
    if (!u || !u.active) throw bad('Empfänger nicht gefunden.');
    return { kind, userId: u.id, label: u.display_name };
  }
  return { kind, label: v.str(b.to_label, 'Name des Empfängers', { required: true, min: 2, max: 160 }) };
}

/** Ausgabe/Rücknahme im Büro bzw. durch die Leitstelle (z. B. Schlüssel an Kunde zurück). */
router.post('/keys/handover', LEAD, async (req, res) => {
  const b = req.body;
  const keyIds = v.intArray(b.key_ids || [], 'Schlüssel');
  if (!keyIds.length) throw bad('Bitte mindestens einen Schlüssel auswählen.');
  const first = await db.one('SELECT object_id FROM keys WHERE id = $1', [keyIds[0]]);
  if (!first) throw notFound('Schlüssel nicht gefunden.');
  const o = await visibleObjectId(req.user, first.object_id);
  const to = await recipient(b, o.id);
  const strokes = to.kind === 'storage' ? null : validStrokes(b.strokes);
  const signerName = to.kind === 'storage' ? null : (to.kind === 'employee' ? to.label : v.str(b.signer_name, 'Name des Unterzeichners', { max: 120 }) || to.label);
  const r = await db.tx(async (t) => {
    // Bisherige Besitzer je Schlüssel ins Protokoll (Leitstelle übernimmt die Übergabe)
    const cur = (await t.query(`SELECT DISTINCT COALESCE(u.display_name, k.holder_name, 'Aufbewahrung') AS h FROM keys k LEFT JOIN users u ON u.id = k.holder_user_id WHERE k.id = ANY($1::int[])`, [keyIds])).rows;
    return handover(t, req, { keyIds, objectId: o.id, fromLabel: `${cur.map((x) => x.h).join(', ')} (über ${req.user.display_name})`, to, signerName, strokes, note: v.str(b.note, 'Bemerkung', { max: 500 }) });
  });
  await audit(req, 'key_handover', 'key_handover', r.id, { objekt: o.name, an: to.label, schluessel: r.keys });
  res.status(201).json(r);
});

/* ---------------- Mitarbeiter-App ---------------- */

async function currentShift(userId) {
  return db.one('SELECT s.id, s.object_id, o.name AS object_name FROM shifts s JOIN objects o ON o.id = s.object_id WHERE s.user_id = $1 AND s.ended_at IS NULL', [userId]);
}

router.get('/my/keys', EMP, async (req, res) => {
  const s = await currentShift(req.user.id);
  const mine = await db.many(`${KEY_SELECT} WHERE k.holder_user_id = $1 AND k.active ORDER BY o.name, k.label`, [req.user.id]);
  let objectKeys = [];
  let colleagues = [];
  if (s) {
    objectKeys = (await db.many(`${KEY_SELECT} WHERE k.object_id = $1 AND k.active ORDER BY k.label`, [s.object_id])).map((k) => ({ ...k, holder: holderText(k) }));
    // Mögliche Empfänger: wer gerade am Objekt im Dienst ist oder die nächste geplante Schicht hat
    colleagues = await db.many(
      `SELECT DISTINCT u.id, u.display_name FROM users u
        WHERE u.id <> $2 AND u.active AND u.role = 'employee' AND (
          u.id IN (SELECT user_id FROM shifts WHERE object_id = $1 AND ended_at IS NULL)
          OR u.id IN (SELECT user_id FROM planned_shifts WHERE object_id = $1 AND user_id IS NOT NULL AND starts_at BETWEEN now() - interval '2 hours' AND now() + interval '18 hours'))
        ORDER BY u.display_name`, [s.object_id, req.user.id]);
  }
  res.json({ shift: s, mine, objectKeys, colleagues });
});

/** Schlüssel aus der Aufbewahrung übernehmen (eigene Bestätigung genügt). */
router.post('/my/keys/take', EMP, async (req, res) => {
  const s = await currentShift(req.user.id);
  if (!s) throw bad('Schlüssel können nur während eines Dienstes übernommen werden.');
  const keyIds = v.intArray(req.body.key_ids || [], 'Schlüssel');
  if (!keyIds.length) throw bad('Bitte mindestens einen Schlüssel auswählen.');
  const r = await db.tx((t) => handover(t, req, {
    keyIds, objectId: s.object_id, fromLabel: 'Aufbewahrung', mustHold: 'storage', shiftId: s.id,
    to: { kind: 'employee', userId: req.user.id, label: req.user.display_name }, signerName: req.user.display_name,
  }));
  await audit(req, 'key_take', 'key_handover', r.id, { objekt: s.object_name, schluessel: r.keys });
  res.status(201).json(r);
});

/** Eigene Schlüssel übergeben: an Kollegen/Ablösung, an Externe (Kunde/Hausmeister) oder zurück in die Aufbewahrung. */
router.post('/my/keys/handover', EMP, async (req, res) => {
  const b = req.body;
  const keyIds = v.intArray(b.key_ids || [], 'Schlüssel');
  if (!keyIds.length) throw bad('Bitte mindestens einen Schlüssel auswählen.');
  const first = await db.one('SELECT object_id FROM keys WHERE id = $1 AND holder_user_id = $2', [keyIds[0], req.user.id]);
  if (!first) throw bad('Dieser Schlüssel ist nicht in Ihrem Besitz.');
  const to = await recipient(b, first.object_id);
  if (to.kind === 'employee' && to.userId === req.user.id) throw bad('Bitte einen anderen Empfänger wählen.');
  const strokes = to.kind === 'storage' ? null : validStrokes(b.strokes);
  const s = await currentShift(req.user.id);
  const r = await db.tx((t) => handover(t, req, {
    keyIds, objectId: first.object_id, fromUserId: req.user.id, fromLabel: req.user.display_name, mustHold: 'user',
    to, signerName: to.kind === 'storage' ? null : (to.kind === 'employee' ? to.label : v.str(b.signer_name, 'Name', { max: 120 }) || to.label),
    strokes, note: v.str(b.note, 'Bemerkung', { max: 500 }), shiftId: s && s.object_id === first.object_id ? s.id : null,
  }));
  await audit(req, 'key_handover', 'key_handover', r.id, { an: to.label, schluessel: r.keys });
  res.status(201).json(r);
});

/* ---------------- Protokoll als PDF ---------------- */

router.get('/keys/handovers/:id.pdf', requireRole(...ADMIN_ROLES, 'employee', 'customer'), async (req, res) => {
  const h = await db.one(`SELECT h.*, o.name AS object_name, o.address AS object_address, o.customer_id, o.branch_id, cb.display_name AS created_by_name
    FROM key_handovers h JOIN objects o ON o.id = h.object_id LEFT JOIN users cb ON cb.id = h.created_by WHERE h.id = $1`, [idParam(req)]);
  if (!h) throw notFound();
  const u = req.user;
  let allowed;
  if (u.role === 'employee') allowed = [h.from_user_id, h.to_user_id, h.created_by].includes(u.id);
  else if (u.role === 'customer') allowed = h.customer_id === u.customer_id;
  else {
    const p = [h.object_id];
    const sc = objectScope(u, p, 'o');
    allowed = !!(await db.one(`SELECT 1 FROM objects o WHERE o.id = $1 AND ${sc}`, p));
  }
  if (!allowed) throw forbidden('Keine Berechtigung.');
  const items = await db.many('SELECT key_label FROM key_handover_items WHERE handover_id = $1 ORDER BY key_label', [h.id]);
  const company = await db.one('SELECT name, address FROM company WHERE id = 1');
  const doc = new PDFDocument({ size: 'A4', margin: 40, info: { Title: `Übergabeprotokoll ${h.id}`, Author: company.name } });
  header(doc, company, 'Übergabeprotokoll Schlüssel & Ausrüstung');
  const kind = { employee: 'Mitarbeiter', external: 'Externer Empfänger', storage: 'Aufbewahrung' }[h.to_kind];
  const rows = [
    ['Protokoll-Nr.', String(h.id)], ['Objekt', `${h.object_name}${h.object_address ? `, ${h.object_address}` : ''}`], ['Zeitpunkt', `${fmtDateTime(h.created_at)} Uhr`],
    ['Übergeben von', h.from_label], ['Übergeben an', `${h.to_label} (${kind})`], ['Erfasst durch', h.created_by_name || '–'],
  ];
  let y = 140;
  for (const [k, val] of rows) {
    doc.font('Helvetica-Bold').fontSize(9.5).fillColor('#5b5456').text(k, 40, y, { width: 120 });
    doc.font('Helvetica').fontSize(9.5).fillColor('#231f20').text(val, 165, y, { width: 390 });
    y = doc.y + 6;
  }
  doc.font('Helvetica-Bold').fontSize(11).fillColor('#231f20').text('Übergebene Gegenstände', 40, y + 8);
  doc.font('Helvetica').fontSize(10);
  for (const i of items) doc.text(`•  ${i.key_label}`, 50, doc.y + 4);
  if (h.note) doc.moveDown(0.6).font('Helvetica-Oblique').fontSize(9.5).text(`Bemerkung: ${h.note}`, 40);
  doc.moveDown(1.2);
  if (h.strokes) {
    const sy = doc.y;
    drawSignature(doc, { strokes: h.strokes }, 40, sy, 260, 90);
    doc.font('Helvetica').fontSize(8.5).fillColor('#5b5456').text(`Empfang bestätigt: ${h.signer_name || h.to_label}, ${fmtDateTime(h.created_at)} Uhr`, 40, sy + 94);
  } else {
    doc.font('Helvetica').fontSize(9).fillColor('#5b5456').text(h.to_kind === 'storage' ? 'Rückgabe in die Aufbewahrung, bestätigt durch den Abgebenden in der App.' : 'Übernahme aus der Aufbewahrung, bestätigt durch den Mitarbeiter in der App.', 40);
  }
  res.setHeader('Content-Disposition', `inline; filename="Uebergabeprotokoll-${h.id}.pdf"`);
  res.type('pdf').send(await toBuffer(doc));
});

module.exports = router;
