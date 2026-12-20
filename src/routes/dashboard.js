'use strict';
/** Dashboard: Live-Übersicht, Warnungen, Dienste/Protokoll, Korrekturen. */
const express = require('express');
const db = require('../db');
const config = require('../config');
const v = require('../services/validate');
const { requireRole } = require('../middleware/auth');
const { bad, notFound } = require('../services/errors');
const { audit } = require('../services/audit');
const { shiftFilter } = require('../services/filters');
const { recordScope, objectScope, ADMIN_ROLES } = require('../services/scope');

const router = express.Router();
const ADMIN = requireRole(...ADMIN_ROLES);
const SUPER = requireRole('superadmin');

/** Scope-Bedingung für Tabellen mit user_id-Spalte (alias.user_id). */
const userCond = recordScope;

router.get('/dashboard/live', ADMIN, async (req, res) => {
  const params = [];
  const scope = userCond(req.user, params, 's');
  const shifts = await db.many(
    `SELECT s.id, s.user_id, s.started_at, s.next_control_due_at, s.control_interval_min, s.object_id,
            u.display_name, u.personnel_no, sub.name AS subcontractor_name,
            o.name AS object_name, o.address AS object_address, o.lat AS object_lat, o.lng AS object_lng, o.radius_m,
            b.name AS branch_name,
            COALESCE(o.max_shift_hours, c.max_shift_hours) AS max_shift_hours, c.control_grace_minutes,
            ls.type AS last_type, ls.created_at AS last_at, ls.lat AS last_lat, ls.lng AS last_lng,
            ls.inside_geofence AS last_inside, ls.distance_m AS last_distance,
            (SELECT count(*) FROM alerts a WHERE a.shift_id = s.id AND a.acknowledged_at IS NULL) AS open_alerts,
            tp.lat AS tracker_lat, tp.lng AS tracker_lng, tp.recorded_at AS tracker_at, tp.battery AS tracker_battery, tp.speed_kmh AS tracker_speed,
            tp.device_name AS tracker_name
       FROM shifts s
       JOIN users u ON u.id = s.user_id
       LEFT JOIN subcontractors sub ON sub.id = s.subcontractor_id
       JOIN objects o ON o.id = s.object_id
       JOIN branches b ON b.id = o.branch_id
       CROSS JOIN company c
       LEFT JOIN LATERAL (SELECT * FROM scans sc WHERE sc.shift_id = s.id ORDER BY sc.created_at DESC LIMIT 1) ls ON TRUE
       LEFT JOIN LATERAL (SELECT p.lat, p.lng, p.recorded_at, p.battery, p.speed_kmh, d.name AS device_name FROM tracker_positions p
                            JOIN tracker_devices d ON d.id = p.device_id
                           WHERE p.shift_id = s.id ORDER BY p.recorded_at DESC LIMIT 1) tp ON TRUE
      WHERE s.ended_at IS NULL AND ${scope}
      ORDER BY s.started_at`,
    params
  );
  const now = new Date();
  for (const s of shifts) {
    s.overdue_checkout = now - new Date(s.started_at) > s.max_shift_hours * 3600000;
    s.control_overdue = !!(s.next_control_due_at && now > new Date(s.next_control_due_at));
  }
  // Objekte für die Karte
  const p2 = [];
  const objScope = objectScope(req.user, p2, 'o');
  const objects = await db.many(`SELECT o.id, o.name, o.address, o.lat, o.lng, o.radius_m, b.name AS branch_name FROM objects o
    JOIN branches b ON b.id = o.branch_id WHERE o.active AND ${objScope} ORDER BY o.name`, p2);

  const p3 = [config.timezone];
  const aScope = userCond(req.user, p3, 'a');
  const stats = await db.one(
    `SELECT (SELECT count(*) FROM alerts a WHERE a.acknowledged_at IS NULL AND ${aScope}) AS open_alerts,
            (SELECT count(*) FROM shifts a WHERE a.started_at >= date_trunc('day', now() AT TIME ZONE $1) AT TIME ZONE $1 AND ${aScope}) AS shifts_today`,
    p3
  );
  // Unbesetzte Schichten der nächsten 48 Stunden (aus dem Dienstplan)
  const openPlanned = await db.one(
    `SELECT count(*)::int AS n FROM planned_shifts p JOIN objects o ON o.id = p.object_id
      WHERE p.user_id IS NULL AND p.ends_at > now() AND p.starts_at < now() + interval '48 hours' AND ${objScope}`, p2);
  res.json({ serverTime: now, shifts, objects, stats: { ...stats, on_duty: shifts.length, open_planned: openPlanned.n } });
});

/* ---------------- Warnungen ---------------- */

router.get('/alerts', ADMIN, async (req, res) => {
  const params = [];
  const conds = [userCond(req.user, params, 'a')];
  if (req.query.status !== 'all') conds.push('a.acknowledged_at IS NULL');
  if (req.query.type) { params.push(String(req.query.type)); conds.push(`a.type = $${params.length}`); }
  const limit = v.int(req.query.limit, 'Limit', { min: 1, max: 1000 }) || 200;
  params.push(limit);
  res.json(await db.many(
    `SELECT a.*, u.display_name, o.name AS object_name, sub.name AS subcontractor_name, ack.display_name AS acknowledged_by_name
       FROM alerts a
       LEFT JOIN users u ON u.id = a.user_id
       LEFT JOIN subcontractors sub ON sub.id = u.subcontractor_id
       LEFT JOIN objects o ON o.id = a.object_id
       LEFT JOIN users ack ON ack.id = a.acknowledged_by
      WHERE ${conds.join(' AND ')}
      ORDER BY a.created_at DESC LIMIT $${params.length}`,
    params
  ));
});

router.post('/alerts/:id/ack', ADMIN, async (req, res) => {
  const id = v.int(req.params.id, 'ID', { required: true, min: 1 });
  const params = [id, req.user.id];
  const scope = userCond(req.user, params, 'alerts');
  const row = await db.one(
    `UPDATE alerts SET acknowledged_at = now(), acknowledged_by = $2 WHERE id = $1 AND acknowledged_at IS NULL AND ${scope} RETURNING id, type, message`, params);
  if (!row) throw notFound('Warnung nicht gefunden oder bereits quittiert.');
  await audit(req, 'alert_ack', 'alert', id, row);
  res.json({ ok: true });
});

router.post('/alerts/ack-all', ADMIN, async (req, res) => {
  const params = [req.user.id];
  const scope = userCond(req.user, params, 'alerts');
  const r = await db.query(`UPDATE alerts SET acknowledged_at = now(), acknowledged_by = $1 WHERE acknowledged_at IS NULL AND ${scope}`, params);
  await audit(req, 'alert_ack_all', 'alert', null, { anzahl: r.rowCount });
  res.json({ ok: true, count: r.rowCount });
});

/* ---------------- Dienste / Protokoll ---------------- */

const SHIFT_SELECT = `
  SELECT s.id, s.user_id, s.object_id, s.started_at, s.ended_at, s.corrected, s.closed_by_admin, s.note, s.control_interval_min, s.manual, s.manual_reason,
         (SELECT count(*) FROM scans sc WHERE sc.shift_id = s.id AND sc.source <> 'app') AS proxy_count,
         u.display_name, u.personnel_no, sub.name AS subcontractor_name, o.name AS object_name, b.name AS branch_name,
         CASE WHEN s.ended_at IS NULL THEN NULL ELSE EXTRACT(EPOCH FROM (s.ended_at - s.started_at)) / 3600 END AS hours,
         (SELECT count(*) FROM scans sc WHERE sc.shift_id = s.id AND sc.type = 'control') AS control_count,
         (SELECT count(*) FROM scans sc WHERE sc.shift_id = s.id AND NOT sc.inside_geofence) AS outside_count,
         (SELECT count(*) FROM alerts a WHERE a.shift_id = s.id AND a.type = 'missed_control') AS missed_count,
         (SELECT count(*) FROM alerts a WHERE a.shift_id = s.id AND a.type = 'missing_checkout') AS missing_checkout_count,
         (SELECT count(*) FROM tracker_positions tp WHERE tp.shift_id = s.id) AS track_count
    FROM shifts s
    JOIN users u ON u.id = s.user_id
    LEFT JOIN subcontractors sub ON sub.id = s.subcontractor_id
    JOIN objects o ON o.id = s.object_id
    JOIN branches b ON b.id = o.branch_id`;

async function listShifts(user, q) {
  const f = shiftFilter(user, q);
  let rows = await db.many(`${SHIFT_SELECT} WHERE ${f.where} ORDER BY s.started_at DESC LIMIT 5000`, f.params);
  if (q.only_issues === '1' || q.only_issues === 'true') {
    rows = rows.filter((r) => r.outside_count > 0 || r.missed_count > 0 || r.missing_checkout_count > 0 || r.corrected || r.manual || r.proxy_count > 0 || !r.ended_at);
  }
  return { rows, from: f.from, to: f.to };
}

const SCAN_SELECT = `
  SELECT sc.id, sc.shift_id, sc.type, sc.created_at, sc.lat, sc.lng, sc.accuracy_m, sc.distance_m, sc.inside_geofence, sc.user_agent,
         u.display_name, u.personnel_no, sub.name AS subcontractor_name, o.name AS object_name, o.radius_m, b.name AS branch_name,
         cp.name AS checkpoint_name
    FROM scans sc
    JOIN shifts s ON s.id = sc.shift_id
    JOIN users u ON u.id = sc.user_id
    LEFT JOIN subcontractors sub ON sub.id = s.subcontractor_id
    JOIN objects o ON o.id = sc.object_id
    JOIN branches b ON b.id = o.branch_id
    LEFT JOIN checkpoints cp ON cp.id = sc.checkpoint_id`;

async function listScans(user, q) {
  const f = shiftFilter(user, q);
  let where = f.where;
  if (q.only_issues === '1' || q.only_issues === 'true') where += ' AND NOT sc.inside_geofence';
  if (q.type) {
    f.params.push(v.oneOf(q.type, 'Typ', ['check_in', 'check_out', 'control']));
    where += ` AND sc.type = $${f.params.length}`;
  }
  const rows = await db.many(`${SCAN_SELECT} WHERE ${where} ORDER BY sc.created_at DESC LIMIT 10000`, f.params);
  return { rows, from: f.from, to: f.to };
}

router.get('/shifts', ADMIN, async (req, res) => {
  res.json((await listShifts(req.user, req.query)).rows);
});

router.get('/scans', ADMIN, async (req, res) => {
  res.json((await listScans(req.user, req.query)).rows);
});

async function visibleShift(user, id) {
  const params = [id];
  const scope = userCond(user, params, 's');
  const s = await db.one(`${SHIFT_SELECT} WHERE s.id = $1 AND ${scope}`, params);
  if (!s) throw notFound('Dienst nicht gefunden.');
  return s;
}

router.get('/shifts/:id', ADMIN, async (req, res) => {
  const id = v.int(req.params.id, 'ID', { required: true, min: 1 });
  const s = await visibleShift(req.user, id);
  const o = await db.one('SELECT lat, lng, radius_m FROM objects WHERE id = $1', [s.object_id]);
  const scans = await db.many(
    `SELECT sc.id, sc.type, sc.created_at, sc.lat, sc.lng, sc.accuracy_m, sc.distance_m, sc.inside_geofence, sc.user_agent, sc.source,
            vu.display_name AS via_name, cp.name AS checkpoint_name
       FROM scans sc LEFT JOIN checkpoints cp ON cp.id = sc.checkpoint_id LEFT JOIN users vu ON vu.id = sc.via_user_id WHERE sc.shift_id = $1 ORDER BY sc.created_at`, [id]);
  const alerts = await db.many('SELECT * FROM alerts WHERE shift_id = $1 ORDER BY created_at', [id]);
  const corrections = await db.many(
    `SELECT c.*, u.display_name AS admin_name FROM shift_corrections c LEFT JOIN users u ON u.id = c.admin_id WHERE c.shift_id = $1 ORDER BY c.created_at`, [id]);
  const extra = await db.one(
    `SELECT s.report_sent_at, s.report_sent_to, s.report_error, s.signature_skipped_reason,
            p.starts_at AS planned_start, p.ends_at AS planned_end, ord.title AS order_title, cu.name AS customer_name
       FROM shifts s JOIN objects ob ON ob.id = s.object_id LEFT JOIN customers cu ON cu.id = ob.customer_id
       LEFT JOIN planned_shifts p ON p.id = s.planned_shift_id LEFT JOIN orders ord ON ord.id = p.order_id WHERE s.id = $1`, [id]);
  const incidents = await db.many(
    `SELECT i.id, i.category, i.severity, i.text, i.created_at,
            (SELECT array_agg(ph.id ORDER BY ph.id) FROM incident_photos ph WHERE ph.incident_id = i.id) AS photo_ids
       FROM incidents i WHERE i.shift_id = $1 ORDER BY i.created_at`, [id]);
  const signatures = await db.many('SELECT signer_name, signer_role, strokes, created_at FROM shift_signatures WHERE shift_id = $1 ORDER BY signer_role', [id]);
  res.json({ ...s, ...extra, object: o, scans, alerts, corrections, incidents, signatures });
});

/** Nachträgliche Korrektur (z. B. vergessener Check-out). Wird protokolliert. */
router.put('/shifts/:id', requireRole('superadmin', 'branch_admin'), async (req, res) => {
  const id = v.int(req.params.id, 'ID', { required: true, min: 1 });
  await visibleShift(req.user, id);
  const startedAt = v.date(req.body.started_at, 'Dienstbeginn', { required: true });
  const endedAt = v.date(req.body.ended_at, 'Dienstende');
  const reason = v.str(req.body.reason, 'Begründung', { required: true, min: 5, max: 500 });
  if (endedAt && endedAt < startedAt) throw bad('Das Dienstende muss nach dem Dienstbeginn liegen.');
  if (endedAt && endedAt > new Date(Date.now() + 5 * 60000)) throw bad('Das Dienstende darf nicht in der Zukunft liegen.');
  const result = await db.tx(async (t) => {
    const old = (await t.query('SELECT * FROM shifts WHERE id = $1 FOR UPDATE', [id])).rows[0];
    if (!old) throw notFound('Dienst nicht gefunden.');
    if (!endedAt && old.ended_at) throw bad('Ein beendeter Dienst kann nicht wieder geöffnet werden.');
    await t.query(
      `UPDATE shifts SET started_at = $2, ended_at = $3, corrected = TRUE,
         closed_by_admin = closed_by_admin OR ($3::timestamptz IS NOT NULL AND ended_at IS NULL),
         next_control_due_at = CASE WHEN $3::timestamptz IS NULL THEN next_control_due_at ELSE NULL END,
         note = $4 WHERE id = $1`,
      [id, startedAt, endedAt, reason]
    );
    await t.query(
      `INSERT INTO shift_corrections(shift_id, admin_id, old_started_at, old_ended_at, new_started_at, new_ended_at, reason)
       VALUES ($1,$2,$3,$4,$5,$6,$7)`,
      [id, req.user.id, old.started_at, old.ended_at, startedAt, endedAt, reason]
    );
    if (endedAt && !old.ended_at) {
      // offene Warnung "Check-out fehlt" automatisch quittieren
      await t.query(`UPDATE alerts SET acknowledged_at = now(), acknowledged_by = $2 WHERE shift_id = $1 AND type = 'missing_checkout' AND acknowledged_at IS NULL`, [id, req.user.id]);
    }
    await audit(req, 'shift_correct', 'shift', id, {
      alt: { beginn: old.started_at, ende: old.ended_at }, neu: { beginn: startedAt, ende: endedAt }, begruendung: reason,
    }, t);
    return { ok: true };
  });
  res.json(result);
});

module.exports = router;
module.exports.listShifts = listShifts;
module.exports.listScans = listScans;
