'use strict';
/** Mobil-Ansicht der Mitarbeiter: Status, Scan (Check-in / Kontrolle / Check-out), eigene Historie. */
const express = require('express');
const db = require('../db');
const v = require('../services/validate');
const { requireRole } = require('../middleware/auth');
const { HttpError, bad, conflict } = require('../services/errors');
const { parseToken } = require('../services/qr');
const { distanceMeters } = require('../services/geo');
const { objectScope } = require('../services/scope');
const { fmtTime, fmtDateTime } = require('../services/format');
const report = require('../services/report');

const router = express.Router();
const EMP = requireRole('employee');

async function openShift(userId, client = db) {
  const r = await client.query(
    `SELECT s.*, o.name AS object_name, o.address AS object_address, o.lat, o.lng, o.radius_m,
            COALESCE(o.max_shift_hours, c.max_shift_hours) AS max_shift_hours, c.control_grace_minutes, c.welfare_grace_min
       FROM shifts s JOIN objects o ON o.id = s.object_id CROSS JOIN company c
      WHERE s.user_id = $1 AND s.ended_at IS NULL`,
    [userId]
  );
  return r.rows[0] || null;
}

router.get('/my/status', EMP, async (req, res) => {
  const s = await openShift(req.user.id);
  const now = (await db.one('SELECT now() AS now')).now;
  let shift = null;
  if (s) {
    const last = await db.one(
      `SELECT sc.type, sc.created_at, sc.inside_geofence, cp.name AS checkpoint_name FROM scans sc
       LEFT JOIN checkpoints cp ON cp.id = sc.checkpoint_id WHERE sc.shift_id = $1 ORDER BY sc.created_at DESC LIMIT 1`, [s.id]);
    const controls = await db.one(`SELECT count(*)::int AS n FROM scans WHERE shift_id = $1 AND type = 'control'`, [s.id]);
    const hours = (new Date(now) - new Date(s.started_at)) / 3600000;
    shift = {
      id: s.id,
      objectId: s.object_id,
      objectName: s.object_name,
      objectAddress: s.object_address,
      startedAt: s.started_at,
      controlIntervalMin: s.control_interval_min,
      nextControlDueAt: s.next_control_due_at,
      graceMinutes: s.control_grace_minutes,
      maxShiftHours: s.max_shift_hours,
      overdue: hours > s.max_shift_hours,
      controlCount: controls.n,
      lastScan: last,
      welfareIntervalMin: s.welfare_interval_min,
      welfareDueAt: s.welfare_due_at,
      welfareGraceMin: s.welfare_grace_min,
    };
    // Dienstanweisung (Auftrag + Objekthinweise) und Übergabe der Vorschicht
    const order = await report.orderForShift(db, s);
    const obj = await db.one('SELECT notes FROM objects WHERE id = $1', [s.object_id]);
    shift.instructions = [order && order.instructions, obj && obj.notes].filter(Boolean).join('\n\n') || null;
    shift.orderTitle = order ? order.title : null;
    shift.requireSignature = !!(order && order.require_signature);
    shift.handover = await db.many(
      `SELECT i.category, i.severity, i.text, i.created_at, u.display_name FROM incidents i LEFT JOIN users u ON u.id = i.user_id
        WHERE i.object_id = $1 AND i.shift_id <> $2 AND i.created_at > now() - interval '36 hours'
          AND (i.category = 'Übergabe' OR i.severity <> 'info')
        ORDER BY i.created_at DESC LIMIT 5`, [s.object_id, s.id]);
    shift.incidentCount = (await db.one('SELECT count(*)::int AS n FROM incidents WHERE shift_id = $1', [s.id])).n;
    const k = await db.one(`SELECT count(*)::int AS total, count(*) FILTER (WHERE holder_user_id = $2)::int AS mine
      FROM keys WHERE object_id = $1 AND active`, [s.object_id, req.user.id]);
    shift.keysTotal = k.total;
    shift.keysMine = k.mine;
  }
  const next = await db.one(
    `SELECT p.id, p.starts_at, p.ends_at, o.name AS object_name, o.address AS object_address FROM planned_shifts p JOIN objects o ON o.id = p.object_id
      WHERE p.user_id = $1 AND p.ends_at > now() AND NOT EXISTS (SELECT 1 FROM shifts x WHERE x.planned_shift_id = p.id)
      ORDER BY p.starts_at LIMIT 1`, [req.user.id]);
  const c = await db.one('SELECT emergency_phone FROM company WHERE id = 1');
  res.json({ serverTime: now, shift, nextPlanned: next, emergencyPhone: c.emergency_phone });
});

router.get('/my/shifts', EMP, async (req, res) => {
  const days = v.int(req.query.days, 'Tage', { min: 1, max: 365 }) || 30;
  const shifts = await db.many(
    `SELECT s.id, s.started_at, s.ended_at, s.corrected, s.note, o.name AS object_name, s.object_id, s.planned_shift_id,
            s.report_sent_at, s.signature_skipped_reason,
            EXISTS (SELECT 1 FROM shift_signatures g WHERE g.shift_id = s.id AND g.signer_role = 'customer') AS customer_signed,
            EXTRACT(EPOCH FROM (COALESCE(s.ended_at, now()) - s.started_at)) / 3600 AS hours,
            (SELECT count(*) FROM scans sc WHERE sc.shift_id = s.id AND sc.type = 'control') AS control_count,
            (SELECT count(*) FROM scans sc WHERE sc.shift_id = s.id AND NOT sc.inside_geofence) AS outside_count,
            (SELECT count(*) FROM alerts a WHERE a.shift_id = s.id AND a.type = 'missed_control') AS missed_count
       FROM shifts s JOIN objects o ON o.id = s.object_id
      WHERE s.user_id = $1 AND s.started_at > now() - make_interval(days => $2)
      ORDER BY s.started_at DESC`,
    [req.user.id, days]
  );
  // Offene Abschlüsse: Unterschrift erforderlich, Dienst vor < 24 Std. beendet, noch nicht erledigt
  for (const s of shifts) {
    s.needs_signoff = false;
    if (s.ended_at && Date.now() - new Date(s.ended_at) < 24 * 3600000 && !s.customer_signed && !s.signature_skipped_reason && !s.report_sent_at) {
      const order = await report.orderForShift(db, s);
      s.needs_signoff = !!(order && order.require_signature);
    }
  }
  const totals = shifts.reduce((t, s) => (s.ended_at ? t + Number(s.hours) : t), 0);
  res.json({ shifts, totalHours: totals });
});

router.get('/my/shifts/:id', EMP, async (req, res) => {
  const id = v.int(req.params.id, 'ID', { required: true, min: 1 });
  const s = await db.one(
    `SELECT s.*, o.name AS object_name FROM shifts s JOIN objects o ON o.id = s.object_id WHERE s.id = $1 AND s.user_id = $2`, [id, req.user.id]);
  if (!s) throw new HttpError(404, 'Dienst nicht gefunden.');
  const scans = await db.many(
    `SELECT sc.type, sc.created_at, sc.distance_m, sc.accuracy_m, sc.inside_geofence, cp.name AS checkpoint_name
       FROM scans sc LEFT JOIN checkpoints cp ON cp.id = sc.checkpoint_id WHERE sc.shift_id = $1 ORDER BY sc.created_at`, [id]);
  res.json({ ...s, scans });
});

/** Löst einen QR-Code zu Objekt/Kontrollpunkt auf (ohne Token-Leak). */
async function resolveCode(user, code, client) {
  const p = parseToken(code);
  if (!p) throw bad('Ungültiger QR-Code. Bitte nur StegaGuard-Codes scannen.');
  let row;
  if (p.kind === 'o') {
    row = (await client.query(
      `SELECT o.*, NULL::int AS checkpoint_id, NULL AS checkpoint_name FROM objects o WHERE o.qr_token = $1 AND o.qr_active AND o.active`, [p.token])).rows[0];
  } else {
    row = (await client.query(
      `SELECT o.*, cp.id AS checkpoint_id, cp.name AS checkpoint_name FROM checkpoints cp JOIN objects o ON o.id = cp.object_id
        WHERE cp.qr_token = $1 AND cp.active AND o.active`, [p.token])).rows[0];
  }
  if (!row) throw bad('Dieser QR-Code ist gesperrt oder wurde ersetzt. Bitte die Einsatzleitung informieren.');
  // Subunternehmer-Mitarbeiter dürfen nur zugewiesene Objekte nutzen
  const params = [row.id];
  const scope = objectScope(user, params, 'o');
  const ok = (await client.query(`SELECT 1 FROM objects o WHERE o.id = $1 AND ${scope}`, params)).rows[0];
  if (!ok) throw new HttpError(403, 'Sie sind für dieses Objekt nicht eingeteilt.');
  return row;
}

/** Prüft und normalisiert die Scan-Eingaben (Aktion, QR-Code, GPS). */
function scanInput(b) {
  const action = v.oneOf(b.action, 'Aktion', ['check_in', 'check_out', 'control'], { required: true });
  const code = v.str(b.code, 'QR-Code', { required: true, max: 500 });
  const lat = Number(b.lat);
  const lng = Number(b.lng);
  if (b.lat == null || b.lng == null || !Number.isFinite(lat) || !Number.isFinite(lng) || Math.abs(lat) > 90 || Math.abs(lng) > 180) {
    throw new HttpError(400, 'Ohne GPS-Standort ist kein Scan möglich. Bitte Standortfreigabe erlauben.', { code: 'gps' });
  }
  return { action, code, lat, lng, accuracy: v.num(b.accuracy, 'GPS-Genauigkeit', { min: 0, max: 100000 }) };
}

/**
 * Kern des Stempelns. `user` ist der Mitarbeiter, für den gestempelt wird.
 * `source`: app (eigenes Handy), proxy (Handy eines Kollegen), terminal (Filial-Tablet).
 */
async function performScan(user, { action, code, lat, lng, accuracy, ua, source = 'app', viaUserId = null }) {
  const result = await db.tx(async (t) => {
    // Benutzerzeile sperren: verhindert parallele Doppel-Scans
    await t.query('SELECT id FROM users WHERE id = $1 FOR UPDATE', [user.id]);
    const obj = await resolveCode(user, code, t);
    const company = (await t.query('SELECT geofence_mode FROM company WHERE id = 1')).rows[0];
    const now = (await t.query('SELECT now() AS now')).rows[0].now;
    const distance = Math.round(distanceMeters(lat, lng, obj.lat, obj.lng));
    const inside = distance <= obj.radius_m;
    const mode = obj.geofence_mode || company.geofence_mode;
    const open = await openShift(user.id, t);

    if (action === 'check_in' && open) {
      throw conflict(`${source === 'app' ? 'Sie sind' : `${user.display_name} ist`} bereits seit ${fmtTime(open.started_at)} Uhr bei „${open.object_name}“ im Dienst. Bitte zuerst den Dienst beenden.`, { code: 'already_on_duty' });
    }
    if (action !== 'check_in') {
      if (!open) throw conflict(`${source === 'app' ? 'Sie sind' : `${user.display_name} ist`} derzeit nicht im Dienst. Bitte zuerst „Dienst beginnen“.`, { code: 'not_on_duty' });
      if (open.object_id !== obj.id) {
        throw bad(`Dieser QR-Code gehört zu „${obj.name}“, der Dienst läuft aber bei „${open.object_name}“.`, { code: 'wrong_object' });
      }
    }
    if (action === 'control') {
      const last = (await t.query(
        `SELECT created_at FROM scans WHERE shift_id = $1 AND type = 'control' AND created_at > $2::timestamptz - interval '60 seconds'
          AND checkpoint_id IS NOT DISTINCT FROM $3 LIMIT 1`, [open.id, now, obj.checkpoint_id])).rows[0];
      if (last) throw conflict('Dieser Kontrollpunkt wurde gerade eben bereits gescannt.', { code: 'duplicate' });
    }

    const label = { check_in: 'Check-in', check_out: 'Check-out', control: 'Kontrollscan' }[action];
    const viaText = source === 'app' ? '' : ` (über ${source === 'proxy' ? 'Kollegen-Handy' : 'Stempel-Terminal'})`;
    if (!inside && mode === 'block') {
      await t.query(
        `INSERT INTO alerts(type, shift_id, user_id, object_id, message, created_at) VALUES ('blocked_scan', $1, $2, $3, $4, $5)`,
        [open ? open.id : null, user.id, obj.id, `${label}${viaText} blockiert: ${distance} m entfernt (erlaubt ${obj.radius_m} m)`, now]
      );
      return { blocked: true, distance, radius: obj.radius_m, objectName: obj.name };
    }

    let shiftId = open ? open.id : null;
    if (action === 'check_in') {
      const sh = (await t.query(
        `INSERT INTO shifts(user_id, object_id, subcontractor_id, started_at, control_interval_min, next_control_due_at, welfare_interval_min, welfare_due_at, last_welfare_at)
         VALUES ($1,$2,$3,$4,$5, CASE WHEN $5::int IS NULL THEN NULL ELSE $4::timestamptz + make_interval(mins => $5::int) END,
                 $6, CASE WHEN $6::int IS NULL THEN NULL ELSE $4::timestamptz + make_interval(mins => $6::int) END, $4) RETURNING id`,
        [user.id, obj.id, user.subcontractor_id, now, obj.control_interval_min, obj.welfare_interval_min]
      )).rows[0];
      shiftId = sh.id;
      await linkPlanned(t, shiftId, obj.id, user.id, now);
    } else if (action === 'check_out') {
      await t.query('UPDATE shifts SET ended_at = $2, next_control_due_at = NULL, welfare_due_at = NULL WHERE id = $1', [shiftId, now]);
    } else if (open.control_interval_min) {
      await t.query('UPDATE shifts SET next_control_due_at = $2::timestamptz + make_interval(mins => control_interval_min) WHERE id = $1', [shiftId, now]);
    }
    // Jeder Kontrollscan gilt auch als Lebenszeichen (Alleinarbeit)
    if (action === 'control' && open.welfare_interval_min) {
      await t.query(`UPDATE shifts SET welfare_due_at = $2::timestamptz + make_interval(mins => welfare_interval_min), welfare_notified = FALSE,
        last_welfare_at = $2 WHERE id = $1`, [shiftId, now]);
    }
    const scan = (await t.query(
      `INSERT INTO scans(shift_id, user_id, object_id, checkpoint_id, type, created_at, lat, lng, accuracy_m, distance_m, inside_geofence, user_agent, source, via_user_id)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14) RETURNING id`,
      [shiftId, user.id, obj.id, obj.checkpoint_id, action, now, lat, lng, accuracy, distance, inside, ua, source, viaUserId]
    )).rows[0];
    if (!inside) {
      await t.query(
        `INSERT INTO alerts(type, shift_id, scan_id, user_id, object_id, message, created_at) VALUES ('outside_radius', $1, $2, $3, $4, $5, $6)`,
        [shiftId, scan.id, user.id, obj.id, `${label}${viaText} außerhalb des Radius (${distance} m, erlaubt ${obj.radius_m} m)`, now]
      );
    }
    let hours = null;
    let signoff = null;
    let keysHeld = [];
    if (action === 'check_out') {
      hours = (new Date(now) - new Date(open.started_at)) / 3600000;
      signoff = await report.afterCheckout(t, open);
      keysHeld = (await t.query(`SELECT id, label FROM keys WHERE holder_user_id = $1 AND object_id = $2 AND active ORDER BY label`, [user.id, obj.id])).rows;
      if (keysHeld.length) {
        await t.query(`INSERT INTO alerts(type, shift_id, user_id, object_id, message, created_at) VALUES ('keys', $1, $2, $3, $4, $5)`,
          [shiftId, user.id, obj.id, `Dienst beendet, aber noch ${keysHeld.length} Schlüssel/Ausrüstung nicht übergeben: ${keysHeld.map((k) => k.label).join(', ')}`, now]);
      }
    }
    return {
      ok: true, action, shiftId, time: now, timeText: fmtDateTime(now), objectName: obj.name, checkpointName: obj.checkpoint_name,
      inside, distance, radius: obj.radius_m, accuracy, hours, signoff, keysHeld, employeeName: user.display_name,
    };
  }).catch((e) => {
    if (e.code === '23505') throw conflict('Bereits im Dienst (Doppel-Check-in verhindert).', { code: 'already_on_duty' });
    throw e;
  });

  if (result.blocked) {
    throw new HttpError(403, `Scan abgelehnt: ${result.distance} m vom Objekt „${result.objectName}“ entfernt (erlaubt sind ${result.radius} m). Bitte direkt am Objekt scannen.`, { code: 'outside_blocked', distance: result.distance, radius: result.radius });
  }
  if (result.signoff && result.signoff.sendNow) report.queueReport(result.shiftId);
  return result;
}

/** Ist-Dienst mit geplanter Schicht verknüpfen: eigene Schicht im Zeitfenster, sonst eine offene (unbesetzte) übernehmen. */
async function linkPlanned(t, shiftId, objectId, userId, at) {
  const planned = (await t.query(
    `SELECT p.id, p.user_id FROM planned_shifts p
      WHERE p.object_id = $1 AND (p.user_id = $2 OR p.user_id IS NULL)
        AND $3::timestamptz BETWEEN p.starts_at - interval '2 hours' AND p.ends_at
        AND NOT EXISTS (SELECT 1 FROM shifts x WHERE x.planned_shift_id = p.id)
      ORDER BY (p.user_id IS NULL), abs(EXTRACT(EPOCH FROM (p.starts_at - $3::timestamptz))) LIMIT 1 FOR UPDATE OF p`,
    [objectId, userId, at])).rows[0];
  if (!planned) return null;
  if (!planned.user_id) await t.query('UPDATE planned_shifts SET user_id = $2 WHERE id = $1', [planned.id, userId]);
  await t.query('UPDATE shifts SET planned_shift_id = $2 WHERE id = $1', [shiftId, planned.id]);
  // Eine evtl. schon gemeldete No-Show-Warnung erledigt sich durch den (verspäteten) Dienstantritt
  await t.query(`UPDATE alerts SET message = message || $2 WHERE planned_shift_id = $1 AND type = 'no_show' AND acknowledged_at IS NULL`,
    [planned.id, ` – verspätet angetreten um ${fmtTime(at)} Uhr`]);
  return planned.id;
}

async function privacyOk(u) {
  const pv = await db.one('SELECT privacy_version FROM company WHERE id = 1');
  return !!u.privacy_accepted_at && u.privacy_version === pv.privacy_version;
}

router.post('/scan', EMP, async (req, res) => {
  if (!(await privacyOk(req.user))) throw new HttpError(403, 'Bitte zuerst den Hinweis zur Standorterfassung bestätigen.', { code: 'privacy' });
  const input = scanInput(req.body);
  res.json(await performScan(req.user, { ...input, ua: String(req.get('user-agent') || '').slice(0, 400) }));
});

module.exports = router;
module.exports.performScan = performScan;
module.exports.scanInput = scanInput;
module.exports.linkPlanned = linkPlanned;
module.exports.privacyOk = privacyOk;
module.exports.openShift = openShift;
