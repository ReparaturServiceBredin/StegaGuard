'use strict';
/**
 * Hintergrundaufgaben (laufen im App-Prozess):
 *  - verpasste Kontrollgänge erkennen (jede Minute)
 *  - fehlende Check-outs erkennen (jede Minute)
 *  - Löschfrist durchsetzen (stündlich)
 */
const db = require('../db');
const config = require('../config');

const fmtTime = (d) => new Date(d).toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit', timeZone: config.timezone });

async function checkMissedControls(now = new Date()) {
  const c = await db.one('SELECT control_grace_minutes FROM company WHERE id = 1');
  if (!c) return 0;
  let created = 0;
  // Pro Durchlauf höchstens ein Intervall je Dienst weiterschalten; Schleife holt Rückstände auf
  for (let guard = 0; guard < 500; guard++) {
    const rows = await db.many(
      `SELECT s.id, s.user_id, s.object_id, s.next_control_due_at, s.control_interval_min
         FROM shifts s
        WHERE s.ended_at IS NULL AND s.control_interval_min IS NOT NULL AND s.next_control_due_at IS NOT NULL
          AND s.next_control_due_at + make_interval(mins => $1) < $2
        LIMIT 200`,
      [c.control_grace_minutes, now]
    );
    if (!rows.length) break;
    for (const r of rows) {
      await db.tx(async (t) => {
        const upd = await t.query(
          `UPDATE shifts SET next_control_due_at = next_control_due_at + make_interval(mins => control_interval_min)
            WHERE id = $1 AND next_control_due_at = $2 AND ended_at IS NULL`,
          [r.id, r.next_control_due_at]
        );
        if (!upd.rowCount) return;
        await t.query(
          `INSERT INTO alerts(type, shift_id, user_id, object_id, message, due_at, created_at)
           VALUES ('missed_control', $1, $2, $3, $4, $5, $6)`,
          [r.id, r.user_id, r.object_id, `Kontrollgang fällig um ${fmtTime(r.next_control_due_at)} Uhr wurde nicht durchgeführt`, r.next_control_due_at, now]
        );
        created++;
      });
    }
  }
  return created;
}

async function checkMissingCheckouts(now = new Date()) {
  const rows = await db.many(
    `UPDATE shifts s SET overdue_notified = TRUE
       FROM objects o, company c
      WHERE o.id = s.object_id AND c.id = 1 AND s.ended_at IS NULL AND NOT s.overdue_notified
        AND s.started_at + make_interval(hours => COALESCE(o.max_shift_hours, c.max_shift_hours)) < $1
      RETURNING s.id, s.user_id, s.object_id, COALESCE(o.max_shift_hours, c.max_shift_hours) AS hours`,
    [now]
  );
  for (const r of rows) {
    await db.query(
      `INSERT INTO alerts(type, shift_id, user_id, object_id, message, created_at) VALUES ('missing_checkout', $1, $2, $3, $4, $5)`,
      [r.id, r.user_id, r.object_id, `Kein Check-out nach ${r.hours} Stunden`, now]
    );
  }
  return rows.length;
}

/** Geplante Schichten, die nicht angetreten wurden (bzw. unbesetzt sind), als Warnung melden. */
async function checkNoShows(now = new Date()) {
  const rows = await db.many(
    `UPDATE planned_shifts p SET noshow_notified = TRUE
       FROM company c, objects o
      WHERE c.id = 1 AND o.id = p.object_id AND NOT p.noshow_notified
        AND p.starts_at + make_interval(mins => c.noshow_minutes) < $1
        AND p.starts_at > $1::timestamptz - interval '24 hours' AND p.ends_at > $1
        AND NOT EXISTS (SELECT 1 FROM shifts s WHERE s.planned_shift_id = p.id)
        AND NOT EXISTS (SELECT 1 FROM shifts s WHERE s.user_id = p.user_id AND s.object_id = p.object_id AND s.ended_at IS NULL)
      RETURNING p.id, p.user_id, p.object_id, p.starts_at, o.name AS object_name`,
    [now]
  );
  for (const r of rows) {
    const msg = r.user_id
      ? `Dienst ${fmtTime(r.starts_at)} Uhr nicht angetreten`
      : `Schicht ${fmtTime(r.starts_at)} Uhr ist unbesetzt`;
    await db.query(
      `INSERT INTO alerts(type, planned_shift_id, user_id, object_id, message, due_at, created_at) VALUES ('no_show', $1, $2, $3, $4, $5, $6)`,
      [r.id, r.user_id, r.object_id, msg, r.starts_at, now]
    );
  }
  return rows.length;
}

/** Alleinarbeit: Lebenszeichen überfällig (Fälligkeit + Toleranz) -> roter Alarm in der Leitstelle. */
async function checkWelfare(now = new Date()) {
  const rows = await db.many(
    `SELECT s.id, s.user_id, s.object_id, s.welfare_due_at, s.last_welfare_at, u.display_name, o.name AS object_name,
            (SELECT row_to_json(x) FROM (SELECT lat, lng, accuracy_m FROM scans WHERE shift_id = s.id ORDER BY created_at DESC LIMIT 1) x) AS pos
       FROM shifts s JOIN users u ON u.id = s.user_id JOIN objects o ON o.id = s.object_id CROSS JOIN company c
      WHERE s.ended_at IS NULL AND s.welfare_due_at IS NOT NULL AND NOT s.welfare_notified
        AND s.welfare_due_at + make_interval(mins => c.welfare_grace_min) < $1`, [now]);
  const t = new Intl.DateTimeFormat('de-DE', { timeZone: config.timezone, hour: '2-digit', minute: '2-digit' });
  for (const r of rows) {
    const p = r.pos || {};
    await db.tx(async (q) => {
      const upd = await q.query('UPDATE shifts SET welfare_notified = TRUE WHERE id = $1 AND NOT welfare_notified', [r.id]);
      if (!upd.rowCount) return;
      await q.query(`INSERT INTO alerts(type, shift_id, user_id, object_id, message, due_at, created_at, lat, lng, accuracy_m)
        VALUES ('welfare', $1, $2, $3, $4, $5, $6, $7, $8, $9)`,
      [r.id, r.user_id, r.object_id, `KEINE RÜCKMELDUNG (Alleinarbeit): ${r.display_name} hat seit ${t.format(new Date(r.last_welfare_at))} Uhr kein Lebenszeichen gegeben (fällig ${t.format(new Date(r.welfare_due_at))} Uhr). Sofort anrufen!`,
        r.welfare_due_at, now, p.lat ?? null, p.lng ?? null, p.accuracy_m ?? null]);
    });
  }
  return rows.length;
}

/** Ablaufende (30 Tage) und abgelaufene Nachweise einmalig als Warnung melden. */
async function checkQualifications(now = new Date()) {
  const day = new Intl.DateTimeFormat('sv-SE', { timeZone: config.timezone }).format(now);
  const rows = await db.many(
    `SELECT eq.id, eq.user_id, eq.notified, to_char(eq.valid_until, 'YYYY-MM-DD') AS until, t.name,
            (eq.valid_until < $1::date) AS expired
       FROM employee_qualifications eq JOIN qualification_types t ON t.id = eq.type_id JOIN users u ON u.id = eq.user_id
      WHERE eq.valid_until IS NOT NULL AND u.active AND t.active
        AND ((eq.valid_until < $1::date AND eq.notified IS DISTINCT FROM 'expired')
          OR (eq.valid_until <= $1::date + 30 AND eq.valid_until >= $1::date AND eq.notified IS NULL))`, [day]);
  for (const r of rows) {
    const de = r.until.split('-').reverse().join('.');
    const days = Math.round((new Date(r.until) - new Date(day)) / 86400000);
    const msg = r.expired ? `Nachweis „${r.name}“ ist abgelaufen (seit ${de})` : `Nachweis „${r.name}“ läuft in ${days} Tagen ab (${de})`;
    await db.tx(async (t) => {
      await t.query(`INSERT INTO alerts(type, user_id, message, created_at) VALUES ('qualification', $1, $2, $3)`, [r.user_id, msg, now]);
      await t.query('UPDATE employee_qualifications SET notified = $2 WHERE id = $1', [r.id, r.expired ? 'expired' : 'soon']);
    });
  }
  return rows.length;
}

async function enforceRetention(now = new Date()) {
  const c = await db.one('SELECT retention_days, tracker_retention_days FROM company WHERE id = 1');
  if (!c) return null;
  const cutoff = new Date(now.getTime() - c.retention_days * 86400000);
  return db.tx(async (t) => {
    // Nur abgeschlossene Dienste löschen; Scans/Warnungen/Korrekturen hängen per CASCADE daran
    const shifts = await t.query('DELETE FROM shifts WHERE ended_at IS NOT NULL AND ended_at < $1', [cutoff]);
    const scans = await t.query('DELETE FROM scans WHERE created_at < $1 AND shift_id IS NULL', [cutoff]);
    const alerts = await t.query('DELETE FROM alerts WHERE created_at < $1', [cutoff]);
    const planned = await t.query('DELETE FROM planned_shifts WHERE ends_at < $1', [cutoff]);
    // GPS-Tracker-Positionen haben eine eigene, meist kürzere Frist
    const tracker = await t.query('DELETE FROM tracker_positions WHERE recorded_at < $1',
      [new Date(now.getTime() - Math.min(c.tracker_retention_days, c.retention_days) * 86400000)]);
    // Audit-Log wird länger aufbewahrt (Nachweis von Admin-Änderungen), standardmäßig 2 Jahre
    const auditDays = Math.max(c.retention_days, parseInt(process.env.AUDIT_RETENTION_DAYS || '730', 10));
    const audit = await t.query('DELETE FROM audit_log WHERE created_at < $1', [new Date(now.getTime() - auditDays * 86400000)]);
    return { shifts: shifts.rowCount, scans: scans.rowCount, alerts: alerts.rowCount, planned: planned.rowCount, tracker: tracker.rowCount, audit: audit.rowCount };
  });
}

/** Rechnungsautomatik: Monatsrechnungen, Abrechnung je Veranstaltung, Zahlungserinnerungen. */
async function billing() {
  const invoicing = require('./invoicing');
  await invoicing.runMonthly();
  await invoicing.runPerEvent();
  await invoicing.runReminders();
}

let timers = [];
function start() {
  const safe = (fn, name) => () => fn().catch((e) => console.error(`Job ${name} fehlgeschlagen:`, e.message));
  const minute = () => Promise.all([checkMissedControls(), checkMissingCheckouts(), checkNoShows(), checkWelfare()]);
  timers.push(setInterval(safe(minute, 'Kontrollen'), 60 * 1000));
  timers.push(setInterval(safe(enforceRetention, 'Löschfrist'), 60 * 60 * 1000));
  timers.push(setInterval(safe(checkQualifications, 'Qualifikationen'), 60 * 60 * 1000));
  timers.push(setInterval(safe(billing, 'Rechnungsautomatik'), 30 * 60 * 1000));
  setTimeout(safe(billing, 'Rechnungsautomatik'), 20000);
  setTimeout(safe(checkQualifications, 'Qualifikationen'), 15000);
  setTimeout(safe(minute, 'Kontrollen'), 3000);
  setTimeout(safe(enforceRetention, 'Löschfrist'), 10000);
}
function stop() {
  timers.forEach(clearInterval);
  timers = [];
}

module.exports = { start, stop, checkMissedControls, checkMissingCheckouts, checkNoShows, checkWelfare, checkQualifications, enforceRetention };
