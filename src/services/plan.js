'use strict';
/** Schichtplanung: Erzeugen aus Auftragsmustern, Prüfungen bei Zuweisung, Soll/Ist-Status. */
const config = require('../config');

const MIN = 60000;

/**
 * Erzeugt geplante Schichten für einen Auftrag im Datumsbereich (inkl.).
 * Bereits vorhandene Schichten (gleicher Auftrag, gleicher Beginn) werden nicht doppelt angelegt.
 */
async function generateForOrder(q, orderId, from, to) {
  const r = await q.query(
    `INSERT INTO planned_shifts(order_id, object_id, starts_at, ends_at)
     SELECT o.id, o.object_id,
            (d::date + o.start_time) AT TIME ZONE $4,
            ((d::date + CASE WHEN o.end_time <= o.start_time THEN 1 ELSE 0 END) + o.end_time) AT TIME ZONE $4
       FROM orders o
       CROSS JOIN generate_series($2::date, $3::date, interval '1 day') d
       CROSS JOIN generate_series(1, 20) n
      WHERE o.id = $1 AND o.active AND o.kind = 'recurring' AND o.start_time IS NOT NULL AND o.end_time IS NOT NULL
        AND n <= o.headcount
        AND EXTRACT(ISODOW FROM d)::int = ANY(o.weekdays)
        AND d::date >= o.valid_from AND (o.valid_to IS NULL OR d::date <= o.valid_to)
        AND (SELECT count(*) FROM planned_shifts p
              WHERE p.order_id = o.id AND p.starts_at = (d::date + o.start_time) AT TIME ZONE $4) < n
     RETURNING id`,
    [orderId, from, to, config.timezone]
  );
  // Veranstaltungen: je Position × Anzahl × Veranstaltungstag (Wochentage spielen keine Rolle)
  const ev = await q.query(
    `INSERT INTO planned_shifts(order_id, object_id, position_id, starts_at, ends_at)
     SELECT o.id, o.object_id, pos.id,
            (d::date + pos.start_time) AT TIME ZONE $4,
            ((d::date + CASE WHEN pos.end_time <= pos.start_time THEN 1 ELSE 0 END) + pos.end_time) AT TIME ZONE $4
       FROM orders o
       JOIN order_positions pos ON pos.order_id = o.id
       CROSS JOIN generate_series($2::date, $3::date, interval '1 day') d
       CROSS JOIN generate_series(1, 50) n
      WHERE o.id = $1 AND o.active AND o.kind = 'event'
        AND n <= pos.headcount
        AND d::date >= o.valid_from AND d::date <= COALESCE(o.valid_to, o.valid_from)
        AND (SELECT count(*) FROM planned_shifts p
              WHERE p.position_id = pos.id AND p.starts_at = (d::date + pos.start_time) AT TIME ZONE $4) < n
     RETURNING id`,
    [orderId, from, to, config.timezone]
  );
  return r.rowCount + ev.rowCount;
}

/**
 * Prüft eine Zuweisung auf Überschneidung, Ruhezeit (11 h, § 5 ArbZG) und Schichtlänge (> 10 h, § 3 ArbZG).
 * Liefert eine Liste von Warnungen (leer = alles in Ordnung).
 */
async function checkAssignment(q, { userId, startsAt, endsAt, excludeId = null }) {
  const warnings = [];
  const s = new Date(startsAt);
  const e = new Date(endsAt);
  const hours = (e - s) / 3600000;
  if (hours > 10) warnings.push(`Schicht dauert ${hours.toLocaleString('de-DE', { maximumFractionDigits: 1 })} Std. – mehr als 10 Std. ist nach ArbZG nur mit tariflicher Ausnahme zulässig.`);
  const u = (await q.query('SELECT display_name, active FROM users WHERE id = $1', [userId])).rows[0];
  if (u && !u.active) warnings.push(`${u.display_name} ist gesperrt.`);
  const others = (await q.query(
    `SELECT p.starts_at, p.ends_at, o.name AS object_name FROM planned_shifts p JOIN objects o ON o.id = p.object_id
      WHERE p.user_id = $1 AND ($2::bigint IS NULL OR p.id <> $2)
        AND p.starts_at < $4::timestamptz + interval '11 hours' AND p.ends_at > $3::timestamptz - interval '11 hours'
      ORDER BY p.starts_at`,
    [userId, excludeId, s, e]
  )).rows;
  const fmt = (d) => new Date(d).toLocaleString('de-DE', { timeZone: config.timezone, day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });
  for (const o of others) {
    const os = new Date(o.starts_at);
    const oe = new Date(o.ends_at);
    if (os < e && oe > s) {
      warnings.push(`Überschneidung mit Schicht „${o.object_name}“ ${fmt(os)}–${fmt(oe)}.`);
    } else {
      const gap = os >= e ? (os - e) / 3600000 : (s - oe) / 3600000;
      warnings.push(`Nur ${gap.toLocaleString('de-DE', { maximumFractionDigits: 1 })} Std. Ruhezeit zur Schicht „${o.object_name}“ ${fmt(os)}–${fmt(oe)} (mind. 11 Std. nach § 5 ArbZG).`);
    }
  }
  const abs = (await q.query(
    `SELECT kind, to_char(from_date, 'DD.MM.') AS f, to_char(to_date, 'DD.MM.YYYY') AS t FROM absences
      WHERE user_id = $1 AND status = 'approved'
        AND from_date <= ($3::timestamptz AT TIME ZONE $4)::date AND to_date >= ($2::timestamptz AT TIME ZONE $4)::date LIMIT 1`,
    [userId, s, e, config.timezone])).rows[0];
  if (abs) warnings.push(`${u ? u.display_name : 'Mitarbeiter'} ist abwesend (${ABSENCE_KINDS[abs.kind]} ${abs.f}–${abs.t}).`);
  return warnings;
}

const ABSENCE_KINDS = { vacation: 'Urlaub', sick: 'krank', off: 'frei', other: 'abwesend' };

/**
 * Soll/Ist-Status einer geplanten Schicht.
 * row: starts_at, ends_at, user_id, actual_started_at, actual_ended_at
 */
function planStatus(row, now = new Date(), noshowMinutes = 15) {
  const s = new Date(row.starts_at);
  const e = new Date(row.ends_at);
  const flags = [];
  let status;
  if (row.actual_started_at) {
    const as = new Date(row.actual_started_at);
    const lateMin = Math.round((as - s) / MIN);
    if (lateMin > 10) flags.push({ type: 'late', minutes: lateMin });
    if (row.actual_ended_at) {
      const ae = new Date(row.actual_ended_at);
      const earlyMin = Math.round((e - ae) / MIN);
      if (earlyMin > 15) flags.push({ type: 'early', minutes: earlyMin });
      status = 'done';
    } else status = 'running';
  } else if (now > new Date(s.getTime() + noshowMinutes * MIN)) {
    status = row.user_id ? 'no_show' : 'unstaffed';
  } else {
    status = row.user_id ? 'planned' : 'open';
  }
  return { status, flags };
}

module.exports = { ABSENCE_KINDS, generateForOrder, checkAssignment, planStatus };
