'use strict';
/**
 * Notfall-Stempeln, wenn das eigene Handy nicht geht (Akku leer, defekt, vergessen):
 *  - persönliche Stempel-PIN
 *  - Stempeln über das Handy eines Kollegen oder ein Filial-Tablet (Terminal) mit PIN
 *  - Nachtrag durch die Leitstelle (ohne Scan, deutlich gekennzeichnet)
 */
const express = require('express');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const { rateLimit } = require('express-rate-limit');
const db = require('../db');
const config = require('../config');
const v = require('../services/validate');
const { requireRole, requireAuth } = require('../middleware/auth');
const { HttpError, bad, notFound, conflict, forbidden } = require('../services/errors');
const { audit } = require('../services/audit');
const { objectScope, ownsUser, SUB_OBJECTS_SQL, ADMIN_ROLES } = require('../services/scope');
const { fmtDateTime, fmtTime } = require('../services/format');
const { performScan, scanInput, linkPlanned, privacyOk, openShift } = require('./scan');

const router = express.Router();
const ADMIN = requireRole(...ADMIN_ROLES);
const LEAD = requireRole('superadmin', 'branch_admin'); // Leitstelle / Filialleitung
const TERMINAL_ROLES = ['employee', 'superadmin', 'branch_admin', 'sub_admin'];
const PIN_RE = /^\d{4,6}$/;
// Bereits benutzte Terminal-Tickets (ein Ticket = ein Scan). Einträge verfallen mit dem Ticket.
const usedTickets = new Map();
function ticketUsed(jti) {
  const now = Date.now() / 1000;
  for (const [k, e] of usedTickets) if (e < now) usedTickets.delete(k);
  return usedTickets.has(jti);
}
const MAX_PIN_FAILS = 5;

const pinLimiter = rateLimit({
  windowMs: 10 * 60 * 1000,
  limit: config.isProd ? 30 : 1000,
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  message: { error: 'Zu viele PIN-Versuche von diesem Gerät. Bitte in einigen Minuten erneut versuchen.' },
});

function pinInput(x) {
  const pin = v.str(x, 'PIN', { required: true, max: 6 });
  if (!PIN_RE.test(pin)) throw bad('Die PIN muss aus 4 bis 6 Ziffern bestehen.');
  if (/^(\d)\1+$/.test(pin) || '0123456789'.includes(pin) || '9876543210'.includes(pin)) throw bad('Bitte keine einfache PIN wie 1111 oder 1234 verwenden.');
  return pin;
}

/* ---------------- PIN verwalten ---------------- */

router.post('/my/pin', requireRole('employee'), async (req, res) => {
  const pin = pinInput(req.body.pin);
  const pw = v.str(req.body.password, 'Passwort', { required: true, max: 200 });
  const row = await db.one('SELECT password_hash FROM users WHERE id = $1', [req.user.id]);
  if (!(await bcrypt.compare(pw, row.password_hash))) throw bad('Das Passwort ist falsch.');
  await db.query('UPDATE users SET pin_hash = $2, pin_failed = 0, pin_locked_until = NULL WHERE id = $1', [req.user.id, await bcrypt.hash(pin, 10)]);
  await audit(req, 'pin_set', 'user', req.user.id, {});
  res.json({ ok: true });
});

router.post('/users/:id/pin', ADMIN, async (req, res) => {
  const id = v.int(req.params.id, 'ID', { required: true, min: 1 });
  const u = await db.one('SELECT id, role, subcontractor_id, branch_id, display_name FROM users WHERE id = $1', [id]);
  if (!u || u.role !== 'employee' || !ownsUser(req.user, u)) throw notFound('Mitarbeiter nicht gefunden.');
  const remove = v.bool(req.body.remove);
  const hash = remove ? null : await bcrypt.hash(pinInput(req.body.pin), 10);
  await db.query('UPDATE users SET pin_hash = $2, pin_failed = 0, pin_locked_until = NULL WHERE id = $1', [id, hash]);
  await audit(req, remove ? 'pin_remove' : 'pin_reset', 'user', id, { mitarbeiter: u.display_name });
  res.json({ ok: true });
});

/* ---------------- Stempeln über fremdes Gerät ---------------- */

async function terminalAllowed(req) {
  if (!TERMINAL_ROLES.includes(req.user.role)) throw forbidden('Keine Berechtigung.');
  if (req.user.role === 'employee') {
    const c = await db.one('SELECT proxy_scan_enabled FROM company WHERE id = 1');
    if (!c.proxy_scan_enabled) throw forbidden('Das Stempeln für Kollegen ist in den Einstellungen abgeschaltet.');
  }
}

/** Mitarbeiter anhand Benutzername/Personalnummer + PIN prüfen. Liefert ein kurzlebiges Ticket für den Scan. */
router.post('/terminal/identify', requireAuth, pinLimiter, async (req, res) => {
  await terminalAllowed(req);
  const ident = v.str(req.body.identifier, 'Benutzername oder Personalnummer', { required: true, max: 60 });
  const pin = v.str(req.body.pin, 'PIN', { required: true, max: 6 });
  const u = await db.one(
    `SELECT u.id, u.display_name, u.username, u.role, u.active, u.subcontractor_id, u.branch_id, u.pin_hash, u.pin_failed, u.pin_locked_until,
            u.privacy_accepted_at, u.privacy_version, s.active AS sub_active
       FROM users u LEFT JOIN subcontractors s ON s.id = u.subcontractor_id
      WHERE u.role = 'employee' AND (lower(u.username) = lower($1) OR (u.personnel_no IS NOT NULL AND lower(u.personnel_no) = lower($1)))
      ORDER BY (lower(u.username) = lower($1)) DESC LIMIT 1`, [ident]);
  const fail = () => { throw bad('Benutzername/Personalnummer oder PIN ist falsch.'); };
  if (!u || !u.active || u.sub_active === false) fail();
  if (u.id === req.user.id) throw bad('Für sich selbst bitte normal über „Dienst beginnen“ stempeln.');
  if (!u.pin_hash) throw bad(`Für ${u.display_name} ist noch keine Stempel-PIN hinterlegt. Die PIN legt man unter „Konto“ fest oder lässt sie von der Einsatzleitung setzen.`);
  if (u.pin_locked_until && new Date(u.pin_locked_until) > new Date()) {
    throw new HttpError(429, `Die PIN ist nach zu vielen Fehlversuchen bis ${fmtTime(u.pin_locked_until)} Uhr gesperrt. Bitte die Einsatzleitung anrufen.`);
  }
  if (!(await bcrypt.compare(pin, u.pin_hash))) {
    const n = u.pin_failed + 1;
    await db.query(`UPDATE users SET pin_failed = CASE WHEN $2::int >= $3::int THEN 0 ELSE $2::int END,
      pin_locked_until = CASE WHEN $2::int >= $3::int THEN now() + interval '15 minutes' ELSE NULL END WHERE id = $1`,
      [u.id, n, MAX_PIN_FAILS]);
    if (n >= MAX_PIN_FAILS) await audit(req, 'pin_locked', 'user', u.id, { mitarbeiter: u.display_name });
    fail();
  }
  await db.query('UPDATE users SET pin_failed = 0, pin_locked_until = NULL WHERE id = $1', [u.id]);
  // Admin-Terminals: nur eigenes Personal (Filialleiter zusätzlich jeder Mitarbeiter an Objekten der Filiale – Prüfung beim Scan)
  if (req.user.role === 'sub_admin' && !ownsUser(req.user, u)) throw forbidden(`${u.display_name} gehört nicht zu Ihrem Personal.`);
  if (!(await privacyOk(u))) throw bad(`${u.display_name} hat den Hinweis zur Standorterfassung noch nicht bestätigt. Bitte einmal im eigenen Konto anmelden oder die Einsatzleitung anrufen.`);
  const open = await openShift(u.id);
  const ticket = jwt.sign({ sub: u.id, via: req.user.id, aud: 'terminal', jti: require('crypto').randomUUID() }, config.jwtSecret, { expiresIn: '5m' });
  res.json({
    ticket, name: u.display_name,
    onDuty: open ? { objectName: open.object_name, startedAt: open.started_at, controlIntervalMin: open.control_interval_min } : null,
  });
});

router.post('/terminal/scan', requireAuth, async (req, res) => {
  await terminalAllowed(req);
  let payload;
  try {
    payload = jwt.verify(String(req.body.ticket || ''), config.jwtSecret, { audience: 'terminal' });
  } catch {
    throw bad('Die Anmeldung ist abgelaufen. Bitte Benutzername und PIN erneut eingeben.', { code: 'ticket' });
  }
  if (payload.via !== req.user.id) throw bad('Ungültiges Ticket.', { code: 'ticket' });
  if (ticketUsed(payload.jti)) throw bad('Diese Anmeldung wurde bereits für einen Scan verwendet. Bitte erneut mit PIN anmelden.', { code: 'ticket' });
  const target = await db.one(
    `SELECT u.id, u.display_name, u.role, u.subcontractor_id, u.branch_id, u.active FROM users u WHERE u.id = $1`, [payload.sub]);
  if (!target || !target.active || target.role !== 'employee') throw bad('Mitarbeiter nicht gefunden oder gesperrt.');
  const input = scanInput(req.body);
  // Filialleiter-Terminal: nur Objekte der eigenen Filiale
  if (req.user.role === 'branch_admin') {
    const { parseToken } = require('../services/qr');
    const p = parseToken(input.code);
    const params = [p && p.token];
    const scope = objectScope(req.user, params, 'o');
    const ok = p && await db.one(`SELECT 1 FROM objects o WHERE (o.qr_token = $1 OR o.id IN (SELECT object_id FROM checkpoints WHERE qr_token = $1)) AND ${scope}`, params);
    if (!ok) throw forbidden('Dieses Objekt gehört nicht zu Ihrer Filiale.');
  }
  const source = req.user.role === 'employee' ? 'proxy' : 'terminal';
  const r = await performScan(target, { ...input, ua: String(req.get('user-agent') || '').slice(0, 400), source, viaUserId: req.user.id });
  usedTickets.set(payload.jti, payload.exp); // nach erfolgreichem Scan verbraucht
  await audit(req, 'proxy_scan', 'shift', r.shiftId, { mitarbeiter: target.display_name, aktion: input.action, objekt: r.objectName, geraet_von: req.user.display_name, art: source });
  res.json(r);
});

/* ---------------- Nachtrag durch die Leitstelle ---------------- */

router.post('/shifts/manual', LEAD, async (req, res) => {
  const b = req.body;
  const userId = v.int(b.user_id, 'Mitarbeiter', { required: true, min: 1 });
  const objectId = v.int(b.object_id, 'Objekt', { required: true, min: 1 });
  const startedAt = v.date(b.started_at, 'Dienstbeginn', { required: true });
  const endedAt = v.date(b.ended_at, 'Dienstende');
  const reason = v.str(b.reason, 'Grund', { required: true, min: 5, max: 500 });
  const now = Date.now();
  if (startedAt > new Date(now + 5 * 60000)) throw bad('Der Dienstbeginn darf nicht in der Zukunft liegen.');
  if (endedAt && endedAt <= startedAt) throw bad('Das Dienstende muss nach dem Dienstbeginn liegen.');
  if (endedAt && endedAt > new Date(now + 5 * 60000)) throw bad('Das Dienstende darf nicht in der Zukunft liegen.');
  if (startedAt < new Date(now - 31 * 86400000)) throw bad('Nachträge sind höchstens 31 Tage rückwirkend möglich.');
  if (endedAt && (endedAt - startedAt) / 3600000 > 24) throw bad('Ein Dienst darf höchstens 24 Stunden dauern.');

  const params = [objectId];
  const obj = await db.one(`SELECT o.id, o.name, o.control_interval_min, o.welfare_interval_min FROM objects o WHERE o.id = $1 AND o.active AND ${objectScope(req.user, params, 'o')}`, params);
  if (!obj) throw notFound('Objekt nicht gefunden.');
  const u = await db.one('SELECT id, display_name, role, subcontractor_id, branch_id, active FROM users WHERE id = $1', [userId]);
  if (!u || u.role !== 'employee') throw notFound('Mitarbeiter nicht gefunden.');
  if (req.user.role === 'branch_admin' && u.subcontractor_id) {
    // Subunternehmer-Personal an eigenen Objekten ist erlaubt, wenn der Sub dem Objekt zugeordnet ist
    const ok = await db.one(`SELECT 1 WHERE $2::int IN ${SUB_OBJECTS_SQL('$1')}`, [u.subcontractor_id, objectId]);
    if (!ok) throw bad(`${u.display_name} ist diesem Objekt nicht zugeordnet.`);
  }

  const row = await db.tx(async (t) => {
    await t.query('SELECT id FROM users WHERE id = $1 FOR UPDATE', [userId]);
    const overlap = (await t.query(
      `SELECT s.started_at, s.ended_at, o.name FROM shifts s JOIN objects o ON o.id = s.object_id
        WHERE s.user_id = $1 AND s.started_at < COALESCE($3::timestamptz, 'infinity') AND COALESCE(s.ended_at, 'infinity') > $2::timestamptz LIMIT 1`,
      [userId, startedAt, endedAt])).rows[0];
    if (overlap) throw conflict(`Überschneidung mit einem vorhandenen Dienst bei „${overlap.name}“ (${fmtDateTime(overlap.started_at)}${overlap.ended_at ? ` – ${fmtTime(overlap.ended_at)}` : ', läuft noch'}).`);
    const sh = (await t.query(
      `INSERT INTO shifts(user_id, object_id, subcontractor_id, started_at, ended_at, control_interval_min, next_control_due_at,
                          welfare_interval_min, welfare_due_at, corrected, manual, manual_reason, manual_by, note, closed_by_admin)
       VALUES ($1,$2,$3,$4,$5,$6,
               CASE WHEN $5::timestamptz IS NULL AND $6::int IS NOT NULL THEN now() + make_interval(mins => $6::int) END,
               $7, CASE WHEN $5::timestamptz IS NULL AND $7::int IS NOT NULL THEN now() + make_interval(mins => $7::int) END,
               TRUE, TRUE, $8, $9, $10, $5::timestamptz IS NOT NULL) RETURNING id`,
      [userId, objectId, u.subcontractor_id, startedAt, endedAt, obj.control_interval_min, obj.welfare_interval_min, reason, req.user.id,
        `Nachtrag Leitstelle: ${reason}`])).rows[0];
    await linkPlanned(t, sh.id, objectId, userId, startedAt);
    await t.query(`UPDATE alerts SET acknowledged_at = now(), acknowledged_by = $2
      WHERE type = 'no_show' AND acknowledged_at IS NULL AND planned_shift_id = (SELECT planned_shift_id FROM shifts WHERE id = $1)`, [sh.id, req.user.id]);
    await t.query(`INSERT INTO alerts(type, shift_id, user_id, object_id, message, acknowledged_at, acknowledged_by)
      VALUES ('manual_entry', $1, $2, $3, $4, now(), $5)`,
    [sh.id, userId, objectId, `Dienst manuell nachgetragen von ${req.user.display_name}: ${reason}`, req.user.id]);
    return sh;
  }).catch((e) => {
    if (e.code === '23505') throw conflict(`${u.display_name} hat bereits einen laufenden Dienst.`);
    throw e;
  });
  await audit(req, 'shift_manual', 'shift', row.id, { mitarbeiter: u.display_name, objekt: obj.name, beginn: startedAt, ende: endedAt, grund: reason });
  res.status(201).json({ id: row.id });
});

/** Mitarbeiter und Objekte für den Nachtrag (nur, was die Leitstelle/Filialleitung sehen darf). */
router.get('/shifts/manual/options', LEAD, async (req, res) => {
  const p1 = [];
  const objects = await db.many(`SELECT o.id, o.name FROM objects o WHERE o.active AND ${objectScope(req.user, p1, 'o')} ORDER BY o.name`, p1);
  const users = req.user.role === 'superadmin'
    ? await db.many(`SELECT u.id, u.display_name, u.personnel_no, s.name AS subcontractor_name FROM users u LEFT JOIN subcontractors s ON s.id = u.subcontractor_id
        WHERE u.role = 'employee' AND u.active ORDER BY s.name NULLS FIRST, u.display_name`)
    : await db.many(`SELECT u.id, u.display_name, u.personnel_no, s.name AS subcontractor_name FROM users u LEFT JOIN subcontractors s ON s.id = u.subcontractor_id
        WHERE u.role = 'employee' AND u.active AND ((u.branch_id = $1 AND u.subcontractor_id IS NULL)
          OR u.subcontractor_id IN (SELECT so.subcontractor_id FROM subcontractor_objects so JOIN objects o ON o.id = so.object_id WHERE o.branch_id = $1
                                    UNION SELECT subcontractor_id FROM subcontractor_branches WHERE branch_id = $1))
        ORDER BY s.name NULLS FIRST, u.display_name`, [req.user.branch_id]);
  res.json({ objects, users });
});

module.exports = router;
