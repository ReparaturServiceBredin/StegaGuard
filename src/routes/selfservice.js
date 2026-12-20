'use strict';
/**
 * Stufe 3: Alleinarbeiterschutz (Lebenszeichen), Abwesenheiten (Urlaub/Krank) mit Freigabe
 * und Schichtbörse (offene Schichten selbst übernehmen).
 */
const express = require('express');
const db = require('../db');
const config = require('../config');
const v = require('../services/validate');
const { requireRole } = require('../middleware/auth');
const { bad, notFound, conflict, forbidden } = require('../services/errors');
const { audit } = require('../services/audit');
const { userScope, SUB_OBJECTS_SQL } = require('../services/scope');
const plan = require('../services/plan');
const quals = require('../services/quals');
const { fmtTime, fmtDate } = require('../services/format');

const router = express.Router();
const EMP = requireRole('employee');
const ADMIN = requireRole('superadmin', 'sub_admin', 'branch_admin');
const idParam = (req) => v.int(req.params.id, 'ID', { required: true, min: 1 });
const KINDS = plan.ABSENCE_KINDS;
const KIND_LABEL = { vacation: 'Urlaub', sick: 'Krankmeldung', off: 'Frei-Wunsch', other: 'Sonstige Abwesenheit' };

/* ===================== Lebenszeichen (Alleinarbeit) ===================== */

router.post('/my/welfare', EMP, async (req, res) => {
  const s = await db.one(
    `UPDATE shifts SET welfare_due_at = now() + make_interval(mins => welfare_interval_min), welfare_notified = FALSE, last_welfare_at = now()
      WHERE user_id = $1 AND ended_at IS NULL AND welfare_interval_min IS NOT NULL
      RETURNING id, welfare_due_at`, [req.user.id]);
  if (!s) throw bad('Für Ihren Dienst ist keine Lebenszeichen-Abfrage aktiv.');
  // Ein bereits ausgelöster Alarm bleibt bis zur Quittierung stehen, bekommt aber den Vermerk
  await db.query(`UPDATE alerts SET message = message || $2 WHERE shift_id = $1 AND type = 'welfare' AND acknowledged_at IS NULL
    AND message NOT LIKE '%Rückmeldung erfolgt%'`, [s.id, ` – Rückmeldung erfolgt um ${fmtTime(new Date())} Uhr`]);
  res.json({ ok: true, welfareDueAt: s.welfare_due_at });
});

/* ===================== Abwesenheiten ===================== */

const dateParam = (x, label) => {
  const s = v.str(x, label, { required: true, max: 10 });
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s) || Number.isNaN(Date.parse(s))) throw bad(`${label}: Datum im Format JJJJ-MM-TT erwartet.`);
  return s;
};

/** Geplante, noch nicht angetretene Schichten im Zeitraum freigeben (wieder offen). */
async function releaseShifts(t, userId, from, to) {
  const r = await t.query(
    `UPDATE planned_shifts p SET user_id = NULL
      WHERE p.user_id = $1 AND (p.starts_at AT TIME ZONE $4)::date BETWEEN $2::date AND $3::date AND p.starts_at > now()
        AND NOT EXISTS (SELECT 1 FROM shifts x WHERE x.planned_shift_id = p.id)
      RETURNING p.id, p.starts_at, (SELECT name FROM objects o WHERE o.id = p.object_id) AS object_name`,
    [userId, from, to, config.timezone]);
  return r.rows;
}

async function approve(t, absence, deciderId, note) {
  const released = await releaseShifts(t, absence.user_id, absence.from_date, absence.to_date);
  await t.query(`UPDATE absences SET status = 'approved', decided_by = $2, decided_at = now(), decision_note = $3, released_shifts = $4 WHERE id = $1`,
    [absence.id, deciderId, note, released.length]);
  if (released.length) {
    const u = (await t.query('SELECT display_name FROM users WHERE id = $1', [absence.user_id])).rows[0];
    await t.query(`INSERT INTO alerts(type, user_id, message) VALUES ('absence', $1, $2)`, [absence.user_id,
      `${KIND_LABEL[absence.kind]} ${u.display_name}: ${released.length} Schicht(en) wieder offen – ${released.slice(0, 4).map((x) => `${fmtDate(x.starts_at)} ${x.object_name}`).join(', ')}${released.length > 4 ? ' …' : ''}`]);
  }
  return released.length;
}

const ABS_SELECT = `SELECT a.id, a.user_id, a.kind, to_char(a.from_date, 'YYYY-MM-DD') AS from_date, to_char(a.to_date, 'YYYY-MM-DD') AS to_date,
    a.status, a.note, a.created_at, a.decided_at, a.decision_note, a.released_shifts, (a.to_date - a.from_date + 1) AS days,
    u.display_name, u.personnel_no, s.name AS subcontractor_name, d.display_name AS decided_by_name,
    (SELECT count(*)::int FROM planned_shifts p WHERE p.user_id = a.user_id AND p.starts_at > now()
       AND (p.starts_at AT TIME ZONE '${config.timezone.replace(/'/g, '')}')::date BETWEEN a.from_date AND a.to_date) AS planned_in_range
  FROM absences a JOIN users u ON u.id = a.user_id LEFT JOIN subcontractors s ON s.id = u.subcontractor_id LEFT JOIN users d ON d.id = a.decided_by`;

router.get('/my/absences', EMP, async (req, res) => {
  res.json(await db.many(`${ABS_SELECT} WHERE a.user_id = $1 AND a.to_date >= current_date - 60 ORDER BY a.from_date DESC`, [req.user.id]));
});

router.post('/my/absences', EMP, async (req, res) => {
  const b = req.body;
  const kind = v.oneOf(b.kind, 'Art', ['vacation', 'sick', 'off', 'other'], { required: true });
  const from = dateParam(b.from_date, 'Von');
  const to = dateParam(b.to_date || b.from_date, 'Bis');
  if (to < from) throw bad('„Bis“ liegt vor „Von“.');
  if ((Date.parse(to) - Date.parse(from)) / 86400000 > 92) throw bad('Höchstens 3 Monate am Stück.');
  const today = quals.ymd(new Date());
  if (kind !== 'sick' && from < today) throw bad('Urlaub/Frei kann nur für die Zukunft beantragt werden.');
  if (kind === 'sick' && from < quals.ymd(new Date(Date.now() - 3 * 86400000))) throw bad('Krankmeldung: höchstens 3 Tage rückwirkend – sonst bitte die Einsatzleitung anrufen.');
  const dup = await db.one(`SELECT 1 FROM absences WHERE user_id = $1 AND status IN ('requested','approved') AND from_date <= $3 AND to_date >= $2`, [req.user.id, from, to]);
  if (dup) throw conflict('Für diesen Zeitraum gibt es bereits einen Antrag bzw. eine Abwesenheit.');
  const note = v.str(b.note, 'Bemerkung', { max: 500 });
  const result = await db.tx(async (t) => {
    const a = (await t.query(`INSERT INTO absences(user_id, kind, from_date, to_date, note, created_by) VALUES ($1,$2,$3,$4,$5,$1) RETURNING *`,
      [req.user.id, kind, from, to, note])).rows[0];
    // Krankmeldung gilt sofort; geplante Schichten werden freigegeben und die Leitstelle informiert
    let released = 0;
    if (kind === 'sick') {
      released = await approve(t, a, null, 'Krankmeldung über die App');
      if (!released) {
        await t.query(`INSERT INTO alerts(type, user_id, message) VALUES ('absence', $1, $2)`,
          [req.user.id, `Krankmeldung ${req.user.display_name || ''} ${fmtDate(from)}–${fmtDate(to)} (keine geplanten Schichten betroffen)`]);
      }
    }
    await audit(req, kind === 'sick' ? 'sick_report' : 'absence_request', 'absence', a.id, { art: KIND_LABEL[kind], von: from, bis: to, freigegebene_schichten: released }, t);
    return { ...a, status: kind === 'sick' ? 'approved' : a.status, released };
  });
  res.status(201).json(result);
});

router.post('/my/absences/:id/cancel', EMP, async (req, res) => {
  const row = await db.one(`UPDATE absences SET status = 'cancelled' WHERE id = $1 AND user_id = $2 AND status = 'requested' RETURNING id`, [idParam(req), req.user.id]);
  if (!row) throw notFound('Nur offene Anträge können zurückgezogen werden.');
  await audit(req, 'absence_cancel', 'absence', row.id, {});
  res.json({ ok: true });
});

router.get('/absences', ADMIN, async (req, res) => {
  const params = [];
  const conds = [userScope(req.user, params, 'u')];
  if (req.query.status) { params.push(v.oneOf(req.query.status, 'Status', ['requested', 'approved', 'rejected', 'cancelled'])); conds.push(`a.status = $${params.length}`); }
  if (req.query.upcoming !== 'false') conds.push('a.to_date >= current_date - 30');
  const rows = await db.many(`${ABS_SELECT} WHERE ${conds.join(' AND ')} ORDER BY (a.status = 'requested') DESC, a.from_date LIMIT 300`, params);
  res.json({ rows, pending: rows.filter((r) => r.status === 'requested').length });
});

async function scopedUser(req, userId) {
  const params = [userId];
  const u = await db.one(`SELECT u.id, u.display_name FROM users u WHERE u.id = $1 AND u.role = 'employee' AND ${userScope(req.user, params, 'u')}`, params);
  if (!u) throw notFound('Mitarbeiter nicht gefunden.');
  return u;
}

/** Leitstelle trägt eine Abwesenheit direkt ein (gilt sofort). */
router.post('/absences', ADMIN, async (req, res) => {
  const b = req.body;
  const u = await scopedUser(req, v.int(b.user_id, 'Mitarbeiter', { required: true, min: 1 }));
  const kind = v.oneOf(b.kind, 'Art', ['vacation', 'sick', 'off', 'other'], { required: true });
  const from = dateParam(b.from_date, 'Von');
  const to = dateParam(b.to_date || b.from_date, 'Bis');
  if (to < from) throw bad('„Bis“ liegt vor „Von“.');
  const r = await db.tx(async (t) => {
    const a = (await t.query(`INSERT INTO absences(user_id, kind, from_date, to_date, note, created_by) VALUES ($1,$2,$3,$4,$5,$6) RETURNING *`,
      [u.id, kind, from, to, v.str(b.note, 'Bemerkung', { max: 500 }), req.user.id])).rows[0];
    const released = await approve(t, a, req.user.id, null);
    await audit(req, 'absence_create', 'absence', a.id, { mitarbeiter: u.display_name, art: KIND_LABEL[kind], von: from, bis: to, freigegebene_schichten: released }, t);
    return { id: a.id, released };
  });
  res.status(201).json(r);
});

router.post('/absences/:id/decide', ADMIN, async (req, res) => {
  const id = idParam(req);
  const status = v.oneOf(req.body.status, 'Entscheidung', ['approved', 'rejected'], { required: true });
  const note = v.str(req.body.note, 'Bemerkung', { max: 300 });
  const a = await db.one('SELECT a.*, to_char(a.from_date, \'YYYY-MM-DD\') AS from_date, to_char(a.to_date, \'YYYY-MM-DD\') AS to_date FROM absences a WHERE a.id = $1', [id]);
  if (!a) throw notFound();
  const u = await scopedUser(req, a.user_id);
  if (a.status !== 'requested' && !(a.status === 'approved' && status === 'rejected')) throw bad('Dieser Antrag wurde bereits entschieden.');
  const r = await db.tx(async (t) => {
    let released = 0;
    if (status === 'approved') released = await approve(t, a, req.user.id, note);
    else await t.query(`UPDATE absences SET status = 'rejected', decided_by = $2, decided_at = now(), decision_note = $3 WHERE id = $1`, [id, req.user.id, note]);
    await audit(req, status === 'approved' ? 'absence_approve' : 'absence_reject', 'absence', id, { mitarbeiter: u.display_name, art: KIND_LABEL[a.kind], von: a.from_date, bis: a.to_date, freigegebene_schichten: released }, t);
    return { ok: true, released };
  });
  res.json(r);
});

/* ===================== Schichtbörse ===================== */

async function openShiftsFor(user) {
  const params = [];
  let objCond = 'TRUE';
  if (user.subcontractor_id) { params.push(user.subcontractor_id); objCond = `p.object_id IN ${SUB_OBJECTS_SQL('$1')}`; }
  const rows = await db.many(
    `SELECT p.id, p.object_id, p.starts_at, p.ends_at, p.note, o.name AS object_name, o.address AS object_address, concat_ws(': ', ord.title, pos.title) AS order_title
       FROM planned_shifts p JOIN objects o ON o.id = p.object_id LEFT JOIN orders ord ON ord.id = p.order_id LEFT JOIN order_positions pos ON pos.id = p.position_id
      WHERE p.user_id IS NULL AND o.active AND p.starts_at > now() + interval '30 minutes' AND p.starts_at < now() + interval '21 days'
        AND NOT EXISTS (SELECT 1 FROM shifts x WHERE x.planned_shift_id = p.id) AND ${objCond}
      ORDER BY p.starts_at LIMIT 60`, params);
  const check = await quals.loader(db, [user.id], [...new Set(rows.map((r) => r.object_id))]);
  for (const r of rows) {
    const issues = check(user.id, r.object_id, r.starts_at);
    const warnings = await plan.checkAssignment(db, { userId: user.id, startsAt: r.starts_at, endsAt: r.ends_at });
    r.reasons = [...issues, ...warnings];
    r.can_claim = r.reasons.length === 0;
  }
  return rows;
}

router.get('/my/open-shifts', EMP, async (req, res) => {
  const c = await db.one('SELECT allow_shift_claim FROM company WHERE id = 1');
  if (!c.allow_shift_claim) return res.json({ enabled: false, shifts: [] });
  res.json({ enabled: true, shifts: await openShiftsFor(req.user) });
});

router.post('/my/open-shifts/:id/claim', EMP, async (req, res) => {
  const c = await db.one('SELECT allow_shift_claim FROM company WHERE id = 1');
  if (!c.allow_shift_claim) throw forbidden('Die Schichtbörse ist deaktiviert.');
  const id = idParam(req);
  const mine = (await openShiftsFor(req.user)).find((x) => x.id === id);
  if (!mine) throw notFound('Diese Schicht ist nicht mehr frei.');
  if (!mine.can_claim) throw conflict(`Übernahme nicht möglich: ${mine.reasons.join(' ')}`, { code: 'not_allowed', reasons: mine.reasons });
  const row = await db.one('UPDATE planned_shifts SET user_id = $2 WHERE id = $1 AND user_id IS NULL RETURNING id', [id, req.user.id]);
  if (!row) throw conflict('Diese Schicht wurde gerade von jemand anderem übernommen.');
  await audit(req, 'shift_claim', 'planned_shift', id, { objekt: mine.object_name, beginn: mine.starts_at, ende: mine.ends_at });
  res.json({ ok: true });
});

module.exports = router;
