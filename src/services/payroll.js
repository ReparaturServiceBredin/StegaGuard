'use strict';
/**
 * Abrechnung: Feiertage, Aufteilung der Dienstzeit in Normal-/Nacht-/Sonntags-/Feiertagsstunden,
 * Lohnliste (eigenes Personal), Subunternehmer-Abrechnung und Kundenrechnungen.
 *
 * Regeln (in den Einstellungen anpassbar): Nachtzuschlag im Zeitfenster night_start–night_end,
 * Sonntagszuschlag ganztägig, Feiertagszuschlag ganztägig (ersetzt den Sonntagszuschlag am selben Tag).
 * Nachtzuschlag kommt zusätzlich zu Sonn-/Feiertagszuschlag hinzu.
 */
const db = require('../db');
const config = require('../config');

const MIN = 60000;
const HOUR = 3600000;

/* ---------------- Feiertage ---------------- */

/** Ostersonntag (Gauß/anonymer gregorianischer Algorithmus) als UTC-Datum */
function easter(y) {
  const a = y % 19;
  const b = Math.floor(y / 100);
  const c = y % 100;
  const d = Math.floor(b / 4);
  const e = b % 4;
  const f = Math.floor((b + 8) / 25);
  const g = Math.floor((b - f + 1) / 3);
  const h = (19 * a + b - d - g + 15) % 30;
  const i = Math.floor(c / 4);
  const k = c % 4;
  const l = (32 + 2 * e + 2 * i - h - k) % 7;
  const m = Math.floor((a + 11 * h + 22 * l) / 451);
  const month = Math.floor((h + l - 7 * m + 114) / 31);
  const day = ((h + l - 7 * m + 114) % 31) + 1;
  return new Date(Date.UTC(y, month - 1, day));
}

const iso = (d) => d.toISOString().slice(0, 10);
const plus = (d, n) => new Date(d.getTime() + n * 86400000);

// Landesspezifische Feiertage zusätzlich zu den bundesweiten
const STATE_EXTRA = {
  BW: ['drei_koenige', 'fronleichnam', 'allerheiligen'],
  BY: ['drei_koenige', 'fronleichnam', 'mariae_himmelfahrt', 'allerheiligen'],
  HE: ['fronleichnam'],
  RP: ['fronleichnam', 'allerheiligen'],
  NW: ['fronleichnam', 'allerheiligen'],
  SL: ['fronleichnam', 'mariae_himmelfahrt', 'allerheiligen'],
  BE: ['frauentag'],
  HH: ['reformationstag'], HB: ['reformationstag'], NI: ['reformationstag'], SH: ['reformationstag'],
  BB: ['reformationstag'], MV: ['reformationstag', 'frauentag'], SN: ['reformationstag', 'buss_und_bettag'],
  ST: ['drei_koenige', 'reformationstag'], TH: ['reformationstag', 'weltkindertag'],
};
const STATES = Object.keys(STATE_EXTRA);

const cache = new Map();
/** Feiertage eines Jahres: Map 'YYYY-MM-DD' -> Name */
function holidays(year, state = 'BW') {
  const key = `${state}${year}`;
  if (cache.has(key)) return cache.get(key);
  const e = easter(year);
  const fix = (m, d) => iso(new Date(Date.UTC(year, m - 1, d)));
  const map = new Map([
    [fix(1, 1), 'Neujahr'],
    [iso(plus(e, -2)), 'Karfreitag'],
    [iso(plus(e, 1)), 'Ostermontag'],
    [fix(5, 1), 'Tag der Arbeit'],
    [iso(plus(e, 39)), 'Christi Himmelfahrt'],
    [iso(plus(e, 50)), 'Pfingstmontag'],
    [fix(10, 3), 'Tag der Deutschen Einheit'],
    [fix(12, 25), '1. Weihnachtstag'],
    [fix(12, 26), '2. Weihnachtstag'],
  ]);
  const extra = {
    drei_koenige: [fix(1, 6), 'Heilige Drei Könige'],
    fronleichnam: [iso(plus(e, 60)), 'Fronleichnam'],
    allerheiligen: [fix(11, 1), 'Allerheiligen'],
    mariae_himmelfahrt: [fix(8, 15), 'Mariä Himmelfahrt'],
    reformationstag: [fix(10, 31), 'Reformationstag'],
    frauentag: [fix(3, 8), 'Internationaler Frauentag'],
    weltkindertag: [fix(9, 20), 'Weltkindertag'],
    buss_und_bettag: (() => { // Mittwoch vor dem 23. November
      const d = new Date(Date.UTC(year, 10, 22));
      while (d.getUTCDay() !== 3) d.setUTCDate(d.getUTCDate() - 1);
      return [iso(d), 'Buß- und Bettag'];
    })(),
  };
  for (const k of STATE_EXTRA[state] || []) map.set(extra[k][0], extra[k][1]);
  cache.set(key, map);
  return map;
}

/** Feiertage im Datumsbereich (inkl.) als Objekt { 'YYYY-MM-DD': Name } */
function holidaysBetween(from, to, state = 'BW') {
  const out = {};
  for (let y = Number(from.slice(0, 4)); y <= Number(to.slice(0, 4)); y++) {
    for (const [d, n] of holidays(y, state)) if (d >= from && d <= to) out[d] = n;
  }
  return out;
}

/* ---------------- Aufteilung einer Dienstzeit ---------------- */

const offCache = new Map();
/** Offset der Anzeige-Zeitzone (ms) zu einem Zeitpunkt – gecacht je UTC-Stunde (Zeitumstellung erfolgt zur vollen Stunde). */
function tzOffset(t) {
  const h = Math.floor(t / HOUR);
  let o = offCache.get(h);
  if (o === undefined) {
    const p = Object.fromEntries(new Intl.DateTimeFormat('en-US', {
      timeZone: config.timezone, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit',
    }).formatToParts(new Date(h * HOUR)).map((x) => [x.type, x.value]));
    o = Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour, +p.minute, +p.second) - h * HOUR;
    if (offCache.size > 50000) offCache.clear();
    offCache.set(h, o);
  }
  return o;
}

const toMin = (hm) => {
  const [h, m] = String(hm).split(':').map(Number);
  return h * 60 + m;
};

/**
 * Teilt einen Dienst minutengenau auf. Liefert Stunden: total, night, sunday, holiday
 * sowie die Feiertagsnamen, die betroffen sind.
 */
function splitShift(start, end, rules) {
  const s = new Date(start).getTime();
  const e = new Date(end).getTime();
  const ns = toMin(rules.night_start);
  const ne = toMin(rules.night_end);
  const isNight = ns === ne ? () => false : ns > ne ? (m) => m >= ns || m < ne : (m) => m >= ns && m < ne;
  let total = 0;
  let night = 0;
  let sunday = 0;
  let holiday = 0;
  const names = new Set();
  for (let t = s; t < e; t += MIN) {
    const local = new Date(t + tzOffset(t));
    const mod = local.getUTCHours() * 60 + local.getUTCMinutes();
    const day = iso(local);
    const hol = holidays(local.getUTCFullYear(), rules.holiday_state || 'BW').get(day);
    total++;
    if (isNight(mod)) night++;
    if (hol) { holiday++; names.add(hol); } else if (local.getUTCDay() === 0) sunday++;
  }
  return { total: total / 60, night: night / 60, sunday: sunday / 60, holiday: holiday / 60, holidays: [...names] };
}

/* ---------------- Datenabfragen ---------------- */

async function rules() {
  return db.one(`SELECT to_char(night_start, 'HH24:MI') AS night_start, to_char(night_end, 'HH24:MI') AS night_end,
    night_pct, sunday_pct, holiday_pct, holiday_state, bill_sunday_holiday, vat_rate, payment_days, invoice_prefix,
    name, address, tax_number, vat_id, iban, bic, bank_name, reminders_enabled, reminder_after_days, reminder_max,
    datev_consultant_no, datev_client_no, datev_revenue_account, datev_debitor_start, auto_invoice_day FROM company WHERE id = 1`);
}

const monthRange = (month) => [`${month}-01`, config.timezone];
const MONTH_COND = (col) => `${col} >= ($1::date)::timestamp AT TIME ZONE $2 AND ${col} < (($1::date + interval '1 month')::timestamp) AT TIME ZONE $2`;

const round2 = (n) => Math.round(n * 100) / 100;

/** Lohnliste für eigenes Personal (Mitarbeiter ohne Subunternehmer). */
async function payroll(month, { userId = null } = {}) {
  const r = await rules();
  const params = monthRange(month);
  let extra = '';
  if (userId) { params.push(userId); extra = ` AND s.user_id = $${params.length}`; }
  const shifts = await db.many(
    `SELECT s.id, s.user_id, s.started_at, s.ended_at, s.corrected, o.name AS object_name
       FROM shifts s JOIN objects o ON o.id = s.object_id
      WHERE s.ended_at IS NOT NULL AND s.subcontractor_id IS NULL AND ${MONTH_COND('s.started_at')}${extra}
      ORDER BY s.started_at`, params);
  const users = await db.many(
    `SELECT id, display_name, personnel_no, hourly_wage, bewacher_id FROM users
      WHERE role = 'employee' AND subcontractor_id IS NULL ${userId ? 'AND id = $1' : ''} ORDER BY display_name`, userId ? [userId] : []);
  const byUser = new Map(users.map((u) => [u.id, {
    user_id: u.id, display_name: u.display_name, personnel_no: u.personnel_no, hourly_wage: u.hourly_wage, bewacher_id: u.bewacher_id,
    shifts: 0, total: 0, night: 0, sunday: 0, holiday: 0, lines: [],
  }]));
  for (const s of shifts) {
    const row = byUser.get(s.user_id);
    if (!row) continue;
    const sp = splitShift(s.started_at, s.ended_at, r);
    row.shifts++;
    row.total += sp.total; row.night += sp.night; row.sunday += sp.sunday; row.holiday += sp.holiday;
    row.lines.push({ shift_id: s.id, started_at: s.started_at, ended_at: s.ended_at, object_name: s.object_name, corrected: s.corrected, ...sp });
  }
  const rows = [...byUser.values()].filter((x) => x.shifts > 0 || userId).map((raw) => {
    // mit gerundeten Stunden rechnen, damit Stunden × Satz in der Liste nachvollziehbar aufgeht
    const x = { ...raw, total: round2(raw.total), night: round2(raw.night), sunday: round2(raw.sunday), holiday: round2(raw.holiday) };
    const w = x.hourly_wage == null ? null : Number(x.hourly_wage);
    const base = w == null ? null : round2(x.total * w);
    const sn = w == null ? null : round2(x.night * w * r.night_pct / 100);
    const ss = w == null ? null : round2(x.sunday * w * r.sunday_pct / 100);
    const sh = w == null ? null : round2(x.holiday * w * r.holiday_pct / 100);
    return {
      ...x, base, sur_night: sn, sur_sunday: ss, sur_holiday: sh, gross: w == null ? null : round2(base + sn + ss + sh), missing_wage: w == null,
    };
  });
  const sum = (k) => round2(rows.reduce((t, x) => t + (x[k] || 0), 0));
  return { month, rules: r, rows, totals: { total: sum('total'), night: sum('night'), sunday: sum('sunday'), holiday: sum('holiday'), gross: sum('gross') } };
}

/** Stunden je Subunternehmer (Kontrolle der Subunternehmer-Rechnung). */
async function subcontractorStatement(month) {
  const r = await rules();
  const subs = await db.many('SELECT id, name, hourly_rate FROM subcontractors ORDER BY name');
  const shifts = await db.many(
    `SELECT s.id, s.subcontractor_id, s.user_id, s.started_at, s.ended_at FROM shifts s
      WHERE s.ended_at IS NOT NULL AND s.subcontractor_id IS NOT NULL AND ${MONTH_COND('s.started_at')}`, monthRange(month));
  const rows = subs.map((s) => ({ subcontractor_id: s.id, name: s.name, hourly_rate: s.hourly_rate, shifts: 0, staff: new Set(), total: 0, night: 0, sunday: 0, holiday: 0 }));
  const by = new Map(rows.map((x) => [x.subcontractor_id, x]));
  for (const s of shifts) {
    const x = by.get(s.subcontractor_id);
    if (!x) continue;
    const sp = splitShift(s.started_at, s.ended_at, r);
    x.shifts++; x.staff.add(s.user_id);
    x.total += sp.total; x.night += sp.night; x.sunday += sp.sunday; x.holiday += sp.holiday;
  }
  return {
    month,
    rows: rows.map((x) => ({
      ...x, staff: x.staff.size, total: round2(x.total), night: round2(x.night), sunday: round2(x.sunday), holiday: round2(x.holiday),
      amount: x.hourly_rate == null ? null : round2(round2(x.total) * Number(x.hourly_rate)),
    })),
  };
}

/** Rechnungspositionen für einen Kunden und Monat (Vorschau oder Grundlage der Rechnung). */
/**
 * Rechnungsentwurf für einen Kunden: alle beendeten Dienste eines Monats – oder (orderId) alle Dienste einer Veranstaltung.
 * Gruppiert nach Auftrag und Position; der Stundensatz der Position hat Vorrang vor dem des Auftrags.
 */
async function invoiceDraft(customerId, month, { orderId = null } = {}) {
  const r = await rules();
  const report = require('./report');
  const customer = await db.one('SELECT id, name, contact_name, address, email FROM customers WHERE id = $1', [customerId]);
  if (!customer) return null;
  const params = orderId ? [orderId, customerId] : [...monthRange(month), customerId];
  const where = orderId
    ? 'p.order_id = $1 AND o.customer_id = $2'
    : `o.customer_id = $3 AND ${MONTH_COND('s.started_at')}`;
  const shifts = await db.many(
    `SELECT s.id, s.object_id, s.planned_shift_id, s.started_at, s.ended_at, o.name AS object_name,
            pos.id AS position_id, pos.title AS position_title, pos.hourly_rate AS position_rate
       FROM shifts s JOIN objects o ON o.id = s.object_id
       LEFT JOIN planned_shifts p ON p.id = s.planned_shift_id
       LEFT JOIN order_positions pos ON pos.id = p.position_id
      WHERE s.ended_at IS NOT NULL AND ${where} ORDER BY s.started_at`, params);
  const running = await db.one(
    `SELECT count(*)::int AS n FROM shifts s JOIN objects o ON o.id = s.object_id LEFT JOIN planned_shifts p ON p.id = s.planned_shift_id
      WHERE s.ended_at IS NULL AND ${where}`, params);
  const groups = new Map();
  const unpriced = [];
  let first = null;
  let last = null;
  for (const s of shifts) {
    const order = await report.orderForShift(db, s);
    const rate = s.position_rate != null ? s.position_rate : order && order.hourly_rate;
    if (!order || rate == null) { unpriced.push({ shift_id: s.id, object_name: s.object_name, started_at: s.started_at }); continue; }
    const key = `${order.id}:${s.position_id || 0}`;
    const title = s.position_title ? `${order.title}: ${s.position_title}` : order.title;
    const g = groups.get(key) || { order_id: order.id, title, object_name: s.object_name, rate: Number(rate), shifts: 0, total: 0, sunday: 0, holiday: 0 };
    const sp = splitShift(s.started_at, s.ended_at, r);
    g.shifts++; g.total += sp.total; g.sunday += sp.sunday; g.holiday += sp.holiday;
    groups.set(key, g);
    if (!first || s.started_at < first) first = s.started_at;
    if (!last || s.ended_at > last) last = s.ended_at;
  }
  const lines = [];
  for (const g of groups.values()) {
    const total = round2(g.total);
    lines.push({ text: `${g.title} – ${g.object_name} (${g.shifts} Dienste)`, qty: total, unit: 'Std.', price: g.rate, amount: round2(total * g.rate) });
    if (r.bill_sunday_holiday) {
      if (g.sunday > 0) {
        const q = round2(g.sunday);
        const p = round2(g.rate * r.sunday_pct / 100);
        lines.push({ text: `Sonntagszuschlag ${Number(r.sunday_pct)} % – ${g.title}`, qty: q, unit: 'Std.', price: p, amount: round2(q * p) });
      }
      if (g.holiday > 0) {
        const q = round2(g.holiday);
        const p = round2(g.rate * r.holiday_pct / 100);
        lines.push({ text: `Feiertagszuschlag ${Number(r.holiday_pct)} % – ${g.title}`, qty: q, unit: 'Std.', price: p, amount: round2(q * p) });
      }
    }
  }
  const net = round2(lines.reduce((t, l) => t + l.amount, 0));
  const vat = round2(net * Number(r.vat_rate) / 100);
  const confirmation = month ? await db.one(
    `SELECT confirmed_name, created_at FROM report_confirmations WHERE customer_id = $1 AND month = $2::date`, [customerId, `${month}-01`]) : null;
  return { customer, month, lines, net, vat_rate: Number(r.vat_rate), vat, gross: round2(net + vat), unpriced, running: running.n, confirmation, rules: r, first, last };
}

module.exports = { easter, holidays, holidaysBetween, splitShift, payroll, subcontractorStatement, invoiceDraft, rules, STATES, round2 };
