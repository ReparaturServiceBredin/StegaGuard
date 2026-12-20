'use strict';
/** Kunden, Aufträge und Dienstplan (Soll) inkl. Soll/Ist-Abgleich. */
const express = require('express');
const db = require('../db');
const config = require('../config');
const v = require('../services/validate');
const { requireRole } = require('../middleware/auth');
const { bad, notFound, conflict, forbidden } = require('../services/errors');
const { audit } = require('../services/audit');
const { objectScope, userScope, ownsUser, SUB_OBJECTS_SQL } = require('../services/scope');
const plan = require('../services/plan');
const quals = require('../services/quals');
const payroll = require('../services/payroll');
const { tablePdf } = require('../services/pdf');
const { fmtDate } = require('../services/format');

const router = express.Router();
const SUPER = requireRole('superadmin');
const ADMIN = requireRole('superadmin', 'sub_admin', 'branch_admin');
const idParam = (req) => v.int(req.params.id, 'ID', { required: true, min: 1 });

const diff = (old, neu) => {
  const ch = {};
  for (const k of Object.keys(neu)) if (String(old[k]) !== String(neu[k])) ch[k] = { alt: old[k], neu: neu[k] };
  return ch;
};

/* ===================== Kunden ===================== */

router.get('/customers', SUPER, async (req, res) => {
  res.json(await db.many(
    `SELECT c.*, (SELECT count(*) FROM objects o WHERE o.customer_id = c.id) AS object_count,
            (SELECT string_agg(o.name, ', ' ORDER BY o.name) FROM objects o WHERE o.customer_id = c.id) AS object_names,
            (SELECT count(*) FROM users u WHERE u.customer_id = c.id) AS portal_users
       FROM customers c ORDER BY c.active DESC, c.name`));
});

function customerInput(b) {
  return {
    name: v.str(b.name, 'Name', { required: true, max: 160 }),
    contact_name: v.str(b.contact_name, 'Ansprechpartner', { max: 120 }),
    email: v.str(b.email, 'E-Mail', { max: 200 }),
    phone: v.str(b.phone, 'Telefon', { max: 50 }),
    address: v.str(b.address, 'Adresse', { max: 300 }),
    report_email: v.str(b.report_email, 'Berichts-E-Mail', { max: 500 }),
    notes: v.str(b.notes, 'Notizen', { max: 2000 }),
    active: v.bool(b.active, true),
    invoice_mode: v.oneOf(b.invoice_mode || 'manual', 'Abrechnung', ['manual', 'monthly', 'per_event']),
    invoice_auto_send: v.bool(b.invoice_auto_send, false),
    debitor_no: v.int(b.debitor_no, 'Debitorennummer', { min: 1, max: 999999999 }),
  };
}
const emailOk = (s) => !s || s.split(/[,;]\s*/).every((e) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e));

router.post('/customers', SUPER, async (req, res) => {
  const c = customerInput(req.body);
  if (!emailOk(c.email) || !emailOk(c.report_email)) throw bad('Bitte eine gültige E-Mail-Adresse angeben.');
  const row = await db.one(
    `INSERT INTO customers(name, contact_name, email, phone, address, report_email, notes, active, invoice_mode, invoice_auto_send, debitor_no)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) RETURNING *`, Object.values(c));
  await audit(req, 'create', 'customer', row.id, c);
  res.status(201).json(row);
});

router.put('/customers/:id', SUPER, async (req, res) => {
  const id = idParam(req);
  const c = customerInput(req.body);
  if (!emailOk(c.email) || !emailOk(c.report_email)) throw bad('Bitte eine gültige E-Mail-Adresse angeben.');
  const old = await db.one('SELECT * FROM customers WHERE id = $1', [id]);
  if (!old) throw notFound('Kunde nicht gefunden.');
  const row = await db.one(
    `UPDATE customers SET name=$1, contact_name=$2, email=$3, phone=$4, address=$5, report_email=$6, notes=$7, active=$8,
       invoice_mode=$9, invoice_auto_send=$10, debitor_no=$11 WHERE id=$12 RETURNING *`, [...Object.values(c), id]);
  await audit(req, 'update', 'customer', id, diff(old, c));
  res.json(row);
});

router.delete('/customers/:id', SUPER, async (req, res) => {
  const id = idParam(req);
  const n = await db.one('SELECT (SELECT count(*) FROM objects WHERE customer_id = $1) + (SELECT count(*) FROM users WHERE customer_id = $1) AS n', [id]);
  if (Number(n.n) > 0) throw bad('Dem Kunden sind noch Objekte oder Portal-Zugänge zugeordnet. Bitte stattdessen deaktivieren.');
  const row = await db.one('DELETE FROM customers WHERE id = $1 RETURNING id, name', [id]);
  if (!row) throw notFound();
  await audit(req, 'delete', 'customer', id, row);
  res.json({ ok: true });
});

/* ===================== Aufträge ===================== */

router.get('/orders', SUPER, async (req, res) => {
  res.json(await db.many(
    `SELECT ord.*, to_char(ord.start_time, 'HH24:MI') AS start_hm, to_char(ord.end_time, 'HH24:MI') AS end_hm,
            to_char(ord.valid_from, 'YYYY-MM-DD') AS valid_from, to_char(ord.valid_to, 'YYYY-MM-DD') AS valid_to,
            o.name AS object_name, c.id AS customer_id, c.name AS customer_name,
            (SELECT count(*) FROM planned_shifts p WHERE p.order_id = ord.id AND p.starts_at > now()) AS upcoming,
            (SELECT count(*) FROM planned_shifts p WHERE p.order_id = ord.id AND p.starts_at > now() AND p.user_id IS NULL) AS upcoming_open,
            (SELECT count(*) FROM planned_shifts p WHERE p.order_id = ord.id) AS planned_total,
            (SELECT count(*) FROM planned_shifts p WHERE p.order_id = ord.id AND p.user_id IS NOT NULL) AS planned_staffed,
            COALESCE((SELECT json_agg(json_build_object('id', pos.id, 'title', pos.title, 'headcount', pos.headcount,
                       'start_time', to_char(pos.start_time, 'HH24:MI'), 'end_time', to_char(pos.end_time, 'HH24:MI'), 'hourly_rate', pos.hourly_rate) ORDER BY pos.sort, pos.id)
                FROM order_positions pos WHERE pos.order_id = ord.id), '[]') AS positions
       FROM orders ord JOIN objects o ON o.id = ord.object_id LEFT JOIN customers c ON c.id = o.customer_id
      ORDER BY ord.active DESC, c.name NULLS LAST, o.name, ord.title`));
});

const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;
function orderInput(b) {
  const weekdays = v.intArray(b.weekdays || [], 'Wochentage');
  if (weekdays.some((d) => d < 1 || d > 7)) throw bad('Wochentage ungültig.');
  const start = v.str(b.start_time, 'Beginn', { max: 5 });
  const end = v.str(b.end_time, 'Ende', { max: 5 });
  if ((start && !TIME_RE.test(start)) || (end && !TIME_RE.test(end))) throw bad('Uhrzeit bitte im Format HH:MM angeben.');
  if (!!start !== !!end) throw bad('Bitte Beginn und Ende der Schicht angeben (oder beides leer lassen).');
  if (start && start === end) throw bad('Beginn und Ende dürfen nicht gleich sein.');
  const vf = v.str(b.valid_from, 'Gültig ab', { required: true, max: 10 });
  const vt = v.str(b.valid_to, 'Gültig bis', { max: 10 });
  if (!/^\d{4}-\d{2}-\d{2}$/.test(vf) || (vt && !/^\d{4}-\d{2}-\d{2}$/.test(vt))) throw bad('Datum im Format JJJJ-MM-TT erwartet.');
  if (vt && vt < vf) throw bad('„Gültig bis“ liegt vor „Gültig ab“.');
  const kind = v.oneOf(b.kind || 'recurring', 'Auftragsart', ['recurring', 'event']);
  let positions = [];
  let headcount = v.int(b.headcount, 'Anzahl Wachpersonen', { min: 1, max: 20 }) || 1;
  let st = start;
  let en = end;
  if (kind === 'event') {
    if (!vt) throw bad('Bitte das Ende der Veranstaltung („Gültig bis“) angeben.');
    if ((new Date(vt) - new Date(vf)) / 86400000 > 30) throw bad('Eine Veranstaltung darf höchstens 31 Tage dauern.');
    positions = positionsInput(b.positions);
    if (!positions.length) throw bad('Bitte mindestens eine Position anlegen (z. B. „Einlass“, 2 Personen).');
    headcount = Math.min(20, positions.reduce((t, x) => t + x.headcount, 0));
    st = positions[0].start_time;
    en = positions[0].end_time;
  }
  return {
    object_id: v.int(b.object_id, 'Objekt', { required: true, min: 1 }),
    title: v.str(b.title, 'Bezeichnung', { required: true, max: 160 }),
    valid_from: vf,
    valid_to: vt,
    scope: v.str(b.scope, 'Leistungsumfang', { max: 4000 }),
    instructions: v.str(b.instructions, 'Dienstanweisung', { max: 4000 }),
    hourly_rate: v.num(b.hourly_rate, 'Stundensatz', { min: 0, max: 10000 }),
    report_mode: v.oneOf(b.report_mode || 'shift', 'Berichtsversand', ['shift', 'none']),
    require_signature: v.bool(b.require_signature, false),
    weekdays: weekdays.length ? [...new Set(weekdays)].sort() : [1, 2, 3, 4, 5, 6, 7],
    start_time: st,
    end_time: en,
    headcount,
    active: v.bool(b.active, true),
    kind,
    _positions: positions,
  };
}

/** Positionen einer Veranstaltung (z. B. 2× Einlass 17–23 Uhr, 6× Ordner). */
function positionsInput(list) {
  if (!Array.isArray(list)) return [];
  if (list.length > 30) throw bad('Höchstens 30 Positionen je Veranstaltung.');
  return list.map((x, i) => {
    const label = `Position ${i + 1}`;
    const pst = v.str(x.start_time, `${label}: Beginn`, { required: true, max: 5 });
    const pen = v.str(x.end_time, `${label}: Ende`, { required: true, max: 5 });
    if (!TIME_RE.test(pst) || !TIME_RE.test(pen)) throw bad(`${label}: Uhrzeit bitte im Format HH:MM angeben.`);
    if (pst === pen) throw bad(`${label}: Beginn und Ende dürfen nicht gleich sein.`);
    return {
      id: x.id ? v.int(x.id, 'Positions-ID', { min: 1 }) : null,
      title: v.str(x.title, `${label}: Bezeichnung`, { required: true, max: 80 }),
      headcount: v.int(x.headcount, `${label}: Anzahl`, { required: true, min: 1, max: 50 }),
      start_time: pst,
      end_time: pen,
      hourly_rate: v.num(x.hourly_rate, `${label}: Stundensatz`, { min: 0, max: 10000 }),
      sort: i,
    };
  });
}

/** Positionen speichern: vorhandene aktualisieren, neue anlegen, entfernte löschen (samt künftiger, unbesetzter Schichten). */
async function savePositions(t, orderId, kind, positions) {
  const keep = positions.filter((x) => x.id).map((x) => x.id);
  const gone = (await t.query(
    `SELECT id FROM order_positions WHERE order_id = $1 AND ($2 = 'recurring' OR NOT (id = ANY($3::int[])))`, [orderId, kind, keep])).rows.map((r) => r.id);
  if (gone.length) {
    await t.query(`DELETE FROM planned_shifts p WHERE p.position_id = ANY($1::int[]) AND p.starts_at > now()
      AND NOT EXISTS (SELECT 1 FROM shifts s WHERE s.planned_shift_id = p.id)`, [gone]);
    await t.query('DELETE FROM order_positions WHERE id = ANY($1::int[])', [gone]);
  }
  if (kind !== 'event') return;
  for (const x of positions) {
    const vals = [x.title, x.headcount, x.start_time, x.end_time, x.hourly_rate, x.sort];
    const upd = x.id ? (await t.query(
      `UPDATE order_positions SET title=$1, headcount=$2, start_time=$3, end_time=$4, hourly_rate=$5, sort=$6 WHERE id=$7 AND order_id=$8 RETURNING id`,
      [...vals, x.id, orderId])).rows[0] : null;
    if (!upd) await t.query(`INSERT INTO order_positions(order_id, title, headcount, start_time, end_time, hourly_rate, sort) VALUES ($1,$2,$3,$4,$5,$6,$7)`, [orderId, ...vals]);
  }
}

router.post('/orders', SUPER, async (req, res) => {
  const { _positions, ...o } = orderInput(req.body);
  const row = await db.tx(async (t) => {
    const r = (await t.query(
      `INSERT INTO orders(object_id, title, valid_from, valid_to, scope, instructions, hourly_rate, report_mode, require_signature,
                          weekdays, start_time, end_time, headcount, active, kind)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15) RETURNING id`, Object.values(o))).rows[0];
    await savePositions(t, r.id, o.kind, _positions);
    return r;
  });
  await audit(req, 'create', 'order', row.id, { ...o, positionen: _positions.map((x) => `${x.headcount}× ${x.title}`) });
  res.status(201).json(row);
});

router.put('/orders/:id', SUPER, async (req, res) => {
  const id = idParam(req);
  const { _positions, ...o } = orderInput(req.body);
  const old = await db.one(`SELECT *, to_char(valid_from,'YYYY-MM-DD') AS valid_from, to_char(valid_to,'YYYY-MM-DD') AS valid_to,
    to_char(start_time,'HH24:MI') AS start_time, to_char(end_time,'HH24:MI') AS end_time FROM orders WHERE id = $1`, [id]);
  if (!old) throw notFound('Auftrag nicht gefunden.');
  await db.tx(async (t) => {
    await t.query(
      `UPDATE orders SET object_id=$1, title=$2, valid_from=$3, valid_to=$4, scope=$5, instructions=$6, hourly_rate=$7, report_mode=$8,
         require_signature=$9, weekdays=$10, start_time=$11, end_time=$12, headcount=$13, active=$14, kind=$15 WHERE id=$16`, [...Object.values(o), id]);
    await savePositions(t, id, o.kind, _positions);
  });
  await audit(req, 'update', 'order', id, { ...diff(old, o), ...(o.kind === 'event' ? { positionen: _positions.map((x) => `${x.headcount}× ${x.title}`) } : {}) });
  res.json({ ok: true });
});

router.delete('/orders/:id', SUPER, async (req, res) => {
  const id = idParam(req);
  const row = await db.tx(async (t) => {
    // Künftige, nicht angetretene Schichten mitlöschen; vergangene bleiben als Nachweis (order_id wird NULL)
    await t.query('DELETE FROM planned_shifts p WHERE p.order_id = $1 AND p.starts_at > now() AND NOT EXISTS (SELECT 1 FROM shifts s WHERE s.planned_shift_id = p.id)', [id]);
    return (await t.query('DELETE FROM orders WHERE id = $1 RETURNING id, title', [id])).rows[0];
  });
  if (!row) throw notFound();
  await audit(req, 'delete', 'order', id, row);
  res.json({ ok: true });
});

router.post('/orders/:id/generate', SUPER, async (req, res) => {
  const id = idParam(req);
  const from = v.str(req.body.from, 'Von', { required: true, max: 10 });
  const to = v.str(req.body.to, 'Bis', { required: true, max: 10 });
  if (!/^\d{4}-\d{2}-\d{2}$/.test(from) || !/^\d{4}-\d{2}-\d{2}$/.test(to)) throw bad('Datum im Format JJJJ-MM-TT erwartet.');
  const days = (new Date(to) - new Date(from)) / 86400000;
  if (days < 0 || days > 92) throw bad('Zeitraum: höchstens 3 Monate am Stück.');
  const ord = await db.one('SELECT id, start_time, active, kind FROM orders WHERE id = $1', [id]);
  if (!ord) throw notFound('Auftrag nicht gefunden.');
  if (!ord.start_time) throw bad('Für diesen Auftrag sind keine Schichtzeiten hinterlegt.');
  if (!ord.active) throw bad('Der Auftrag ist inaktiv.');
  const created = await plan.generateForOrder(db, id, from, to);
  await audit(req, 'plan_generate', 'order', id, { von: from, bis: to, angelegt: created });
  res.json({ created });
});

/** Einsatzliste einer Veranstaltung / eines Auftrags (PDF für Einsatzleitung und Veranstalter). */
router.get('/orders/:id/roster.pdf', SUPER, async (req, res) => {
  const id = idParam(req);
  const ord = await db.one(`SELECT ord.*, o.name AS object_name, o.address AS object_address, c.name AS customer_name,
      to_char(ord.valid_from, 'DD.MM.YYYY') AS vf, to_char(ord.valid_to, 'DD.MM.YYYY') AS vt
    FROM orders ord JOIN objects o ON o.id = ord.object_id LEFT JOIN customers c ON c.id = o.customer_id WHERE ord.id = $1`, [id]);
  if (!ord) throw notFound('Auftrag nicht gefunden.');
  const rows = await db.many(
    `SELECT p.starts_at, p.ends_at, pos.title AS position, u.display_name, u.phone, u.bewacher_id, sub.name AS sub_name,
            s.started_at, s.ended_at
       FROM planned_shifts p
       LEFT JOIN order_positions pos ON pos.id = p.position_id
       LEFT JOIN users u ON u.id = p.user_id
       LEFT JOIN subcontractors sub ON sub.id = u.subcontractor_id
       LEFT JOIN LATERAL (SELECT started_at, ended_at FROM shifts WHERE planned_shift_id = p.id ORDER BY started_at LIMIT 1) s ON TRUE
      WHERE p.order_id = $1 AND ($2::date IS NULL OR (p.starts_at AT TIME ZONE $3)::date >= $2::date)
      ORDER BY p.starts_at, pos.sort NULLS LAST, pos.id, u.display_name NULLS LAST LIMIT 2000`,
    [id, req.query.from && /^\d{4}-\d{2}-\d{2}$/.test(req.query.from) ? req.query.from : null, config.timezone]);
  const t = (d) => (d ? new Date(d).toLocaleTimeString('de-DE', { timeZone: config.timezone, hour: '2-digit', minute: '2-digit' }) : '');
  const staffed = rows.filter((r) => r.display_name).length;
  const company = await db.one('SELECT name FROM company WHERE id = 1');
  const buf = await tablePdf({
    title: `Einsatzliste: ${ord.title}`,
    companyName: company ? company.name : '',
    subtitle: `${ord.customer_name ? `${ord.customer_name} · ` : ''}${ord.object_name}${ord.object_address ? `, ${ord.object_address}` : ''} · ${ord.vf}${ord.vt && ord.vt !== ord.vf ? `–${ord.vt}` : ''} · ${staffed}/${rows.length} besetzt`,
    rows: rows.map((r) => ({
      date: fmtDate(r.starts_at), time: `${t(r.starts_at)}–${t(r.ends_at)}`, position: r.position || ord.title,
      name: r.display_name || 'OFFEN', sub: r.sub_name || '', id34a: r.bewacher_id || '', phone: r.phone || '',
      actual: r.started_at ? `${t(r.started_at)}–${r.ended_at ? t(r.ended_at) : 'läuft'}` : '',
      _color: r.display_name ? null : '#c0392b',
    })),
    footer: `Unterschrift Einsatzleitung: ______________________     Unterschrift Veranstalter/Kunde: ______________________`,
    columns: [
      { header: 'Datum', key: 'date', width: 1.1 }, { header: 'Zeit', key: 'time', width: 1.2 }, { header: 'Position', key: 'position', width: 2 },
      { header: 'Name', key: 'name', width: 2.2, colorize: true }, { header: 'Firma', key: 'sub', width: 1.6 }, { header: 'Bewacher-ID', key: 'id34a', width: 1.4 },
      { header: 'Telefon', key: 'phone', width: 1.4 }, { header: 'Ist', key: 'actual', width: 1.2 },
    ],
  });
  await audit(req, 'export', 'order_roster', id, { auftrag: ord.title, zeilen: rows.length });
  res.setHeader('Content-Disposition', `inline; filename="Einsatzliste-${ord.title.replace(/[^\wäöüÄÖÜß-]+/g, '_')}.pdf"`);
  res.type('pdf').send(buf);
});

/* ===================== Dienstplan ===================== */

/** Objekte, die im Plan sichtbar sind. */
async function planObjects(user) {
  const params = [];
  const scope = objectScope(user, params, 'o');
  return db.many(`SELECT o.id, o.name, o.branch_id, b.name AS branch_name, c.name AS customer_name FROM objects o
    JOIN branches b ON b.id = o.branch_id LEFT JOIN customers c ON c.id = o.customer_id WHERE o.active AND ${scope} ORDER BY b.name, o.name`, params);
}

/** Mitarbeiter, die der Admin einplanen darf (Sub-Admins: nur eigene). */
async function assignableUsers(user) {
  const params = [];
  const where = `u.role = 'employee' AND u.active AND ${userScope(user, params, 'u')}`;
  return db.many(`SELECT u.id, u.display_name, u.personnel_no, u.subcontractor_id, s.name AS subcontractor_name
    FROM users u LEFT JOIN subcontractors s ON s.id = u.subcontractor_id WHERE ${where} ORDER BY s.name NULLS FIRST, u.display_name`, params);
}

const PLAN_SELECT = `
  SELECT p.id, p.order_id, p.object_id, p.user_id, p.starts_at, p.ends_at, p.note,
         o.name AS object_name, ord.title AS order_title, u.display_name, u.subcontractor_id, u.branch_id AS user_branch_id, sub.name AS subcontractor_name,
         p.position_id, pos.title AS position_title,
         s.id AS shift_id, s.started_at AS actual_started_at, s.ended_at AS actual_ended_at
    FROM planned_shifts p
    JOIN objects o ON o.id = p.object_id
    LEFT JOIN orders ord ON ord.id = p.order_id
    LEFT JOIN order_positions pos ON pos.id = p.position_id
    LEFT JOIN users u ON u.id = p.user_id
    LEFT JOIN subcontractors sub ON sub.id = u.subcontractor_id
    LEFT JOIN shifts s ON s.planned_shift_id = p.id`;

async function withStatus(rows) {
  const c = await db.one('SELECT noshow_minutes FROM company WHERE id = 1');
  const now = new Date();
  return rows.map((r) => ({ ...r, ...plan.planStatus(r, now, c ? c.noshow_minutes : 15) }));
}

router.get('/plan', ADMIN, async (req, res) => {
  const from = v.str(req.query.from, 'Von', { required: true, max: 10 });
  const to = v.str(req.query.to, 'Bis', { required: true, max: 10 });
  if (!/^\d{4}-\d{2}-\d{2}$/.test(from) || !/^\d{4}-\d{2}-\d{2}$/.test(to)) throw bad('Datum im Format JJJJ-MM-TT erwartet.');
  if ((new Date(to) - new Date(from)) / 86400000 > 42 || to < from) throw bad('Zeitraum: höchstens 6 Wochen.');
  const params = [from, to, config.timezone];
  const scope = objectScope(req.user, params, 'o');
  const conds = [`p.starts_at >= ($1::date)::timestamp AT TIME ZONE $3`, `p.starts_at < (($2::date + 1)::timestamp) AT TIME ZONE $3`, scope];
  const oid = v.int(req.query.object_id, 'Objekt', { min: 1 });
  if (oid) { params.push(oid); conds.push(`p.object_id = $${params.length}`); }
  const rows = await db.many(`${PLAN_SELECT} WHERE ${conds.join(' AND ')} ORDER BY p.starts_at, o.name`, params);
  const shifts = await withStatus(rows);
  for (const s of shifts) {
    // Sub-Admins dürfen nur freie oder eigene Schichten besetzen
    const own = ownsUser(req.user, { subcontractor_id: s.subcontractor_id, branch_id: s.user_branch_id });
    s.can_assign = req.user.role === 'superadmin' || !s.user_id || own;
    if (req.user.role !== 'superadmin' && s.user_id && !own) {
      s.display_name = 'anderes Personal';
    }
  }
  // Qualifikationsprüfung für bereits besetzte Schichten (z. B. Nachweis inzwischen abgelaufen)
  const check = await quals.loader(db, [...new Set(shifts.filter((s) => s.user_id).map((s) => s.user_id))], [...new Set(shifts.map((s) => s.object_id))]);
  for (const s of shifts) {
    s.qual_issues = s.user_id && s.display_name !== 'anderes Personal' && !s.shift_id ? check(s.user_id, s.object_id, s.starts_at) : [];
  }
  // Genehmigte Abwesenheiten der eingeplanten Mitarbeiter markieren
  const absences = await db.many(
    `SELECT user_id, kind, to_char(from_date, 'YYYY-MM-DD') AS f, to_char(to_date, 'YYYY-MM-DD') AS t FROM absences
      WHERE status = 'approved' AND to_date >= $1::date AND from_date <= $2::date`, [from, to]);
  for (const s of shifts) {
    const day = quals.ymd(s.starts_at);
    const a = s.user_id && !s.shift_id && absences.find((x) => x.user_id === s.user_id && x.f <= day && x.t >= day);
    s.absence = a ? plan.ABSENCE_KINDS[a.kind] : null;
  }
  const state = (await db.one('SELECT holiday_state FROM company WHERE id = 1')) || { holiday_state: 'BW' };
  const summary = shifts.reduce((a, s) => { a[s.status] = (a[s.status] || 0) + 1; return a; }, {});
  res.json({ from, to, objects: await planObjects(req.user), users: await assignableUsers(req.user), shifts, summary, holidays: payroll.holidaysBetween(from, to, state.holiday_state) });
});

/** Darf der Mitarbeiter am Objekt eingesetzt werden (Subunternehmer-Zuordnung)? */
async function userAllowedAtObject(q, userId, objectId) {
  const u = (await q.query(`SELECT id, role, subcontractor_id, branch_id, display_name FROM users WHERE id = $1`, [userId])).rows[0];
  if (!u || u.role !== 'employee') throw bad('Nur Mitarbeiter können eingeplant werden.');
  if (!u.subcontractor_id) return u;
  const ok = (await q.query(`SELECT 1 WHERE $2::int IN ${SUB_OBJECTS_SQL('$1')}`, [u.subcontractor_id, objectId])).rows[0];
  if (!ok) throw bad(`${u.display_name} gehört zu einem Subunternehmer, der diesem Objekt nicht zugeordnet ist.`);
  return u;
}

async function assignChecks(q, req, { userId, objectId, startsAt, endsAt, excludeId }) {
  if (!userId) return [];
  const u = await userAllowedAtObject(q, userId, objectId);
  if (!ownsUser(req.user, u)) throw forbidden('Sie können nur eigene Mitarbeiter einplanen.');
  // Fehlende oder abgelaufene Pflichtnachweise blockieren die Einplanung (nicht übergehbar)
  const issues = await quals.issuesFor(q, userId, objectId, startsAt);
  if (issues.length) throw conflict(`${u.display_name} darf hier nicht eingesetzt werden: ${issues.join(' ')}`, { code: 'qualification', issues });
  return plan.checkAssignment(q, { userId, startsAt, endsAt, excludeId });
}

router.post('/plan', SUPER, async (req, res) => {
  const b = req.body;
  const objectId = v.int(b.object_id, 'Objekt', { required: true, min: 1 });
  const startsAt = v.date(b.starts_at, 'Beginn', { required: true });
  const endsAt = v.date(b.ends_at, 'Ende', { required: true });
  if (endsAt <= startsAt) throw bad('Das Ende muss nach dem Beginn liegen.');
  if ((endsAt - startsAt) / 3600000 > 24) throw bad('Eine Schicht darf höchstens 24 Stunden dauern.');
  const userId = v.int(b.user_id, 'Mitarbeiter', { min: 1 });
  const orderId = v.int(b.order_id, 'Auftrag', { min: 1 });
  const count = v.int(b.count, 'Anzahl', { min: 1, max: 20 }) || 1;
  const warnings = await assignChecks(db, req, { userId, objectId, startsAt, endsAt });
  if (warnings.length && !v.bool(b.force)) throw conflict('Bitte Hinweise prüfen.', { code: 'warnings', warnings });
  const ids = [];
  for (let i = 0; i < count; i++) {
    const r = await db.one(`INSERT INTO planned_shifts(order_id, object_id, user_id, starts_at, ends_at, note) VALUES ($1,$2,$3,$4,$5,$6) RETURNING id`,
      [orderId, objectId, i === 0 ? userId : null, startsAt, endsAt, v.str(b.note, 'Notiz', { max: 500 })]);
    ids.push(r.id);
  }
  await audit(req, 'plan_create', 'planned_shift', ids[0], { objekt: objectId, beginn: startsAt, ende: endsAt, mitarbeiter: userId, anzahl: count, hinweise: warnings });
  res.status(201).json({ ids, warnings });
});

router.put('/plan/:id', ADMIN, async (req, res) => {
  const id = idParam(req);
  const b = req.body;
  const old = await db.one(`${PLAN_SELECT} WHERE p.id = $1`, [id]);
  if (!old) throw notFound('Schicht nicht gefunden.');
  const params = [old.object_id];
  const scope = objectScope(req.user, params, 'o');
  if (!(await db.one(`SELECT 1 FROM objects o WHERE o.id = $1 AND ${scope}`, params))) throw notFound('Schicht nicht gefunden.');
  const isSuper = req.user.role === 'superadmin';
  if (!isSuper && old.user_id && !ownsUser(req.user, { subcontractor_id: old.subcontractor_id, branch_id: old.user_branch_id })) throw forbidden('Diese Schicht ist anderem Personal zugeordnet.');
  // Zeiten einer bereits angetretenen Schicht bleiben als Soll erhalten – dann nur Notiz änderbar
  const userId = b.user_id === null || b.user_id === '' ? null : v.int(b.user_id, 'Mitarbeiter', { min: 1 });
  if (old.shift_id && userId !== old.user_id) throw bad('Diese Schicht wurde bereits angetreten. Die Zuweisung kann nicht mehr geändert werden.');
  const startsAt = isSuper && b.starts_at && !old.shift_id ? v.date(b.starts_at, 'Beginn') : new Date(old.starts_at);
  const endsAt = isSuper && b.ends_at && !old.shift_id ? v.date(b.ends_at, 'Ende') : new Date(old.ends_at);
  if (endsAt <= startsAt) throw bad('Das Ende muss nach dem Beginn liegen.');
  if ((endsAt - startsAt) / 3600000 > 24) throw bad('Eine Schicht darf höchstens 24 Stunden dauern.');
  const note = isSuper ? v.str(b.note, 'Notiz', { max: 500 }) : old.note;
  const warnings = await assignChecks(db, req, { userId, objectId: old.object_id, startsAt, endsAt, excludeId: id });
  if (warnings.length && !v.bool(b.force)) throw conflict('Bitte Hinweise prüfen.', { code: 'warnings', warnings });
  await db.query(`UPDATE planned_shifts SET user_id = $2, starts_at = $3, ends_at = $4, note = $5,
      noshow_notified = noshow_notified AND user_id IS NOT DISTINCT FROM $2 WHERE id = $1`, [id, userId, startsAt, endsAt, note]);
  await audit(req, 'plan_update', 'planned_shift', id, {
    mitarbeiter: { alt: old.user_id, neu: userId }, beginn: { alt: old.starts_at, neu: startsAt }, ende: { alt: old.ends_at, neu: endsAt }, hinweise: warnings,
  });
  res.json({ ok: true, warnings });
});

router.delete('/plan/:id', SUPER, async (req, res) => {
  const id = idParam(req);
  const linked = await db.one('SELECT id FROM shifts WHERE planned_shift_id = $1', [id]);
  if (linked) throw bad('Diese Schicht wurde bereits angetreten und bleibt als Nachweis erhalten.');
  const row = await db.one('DELETE FROM planned_shifts WHERE id = $1 RETURNING id, object_id, user_id, starts_at, ends_at', [id]);
  if (!row) throw notFound();
  await audit(req, 'plan_delete', 'planned_shift', id, row);
  res.json({ ok: true });
});

module.exports = router;
module.exports.withStatus = withStatus;
module.exports.PLAN_SELECT = PLAN_SELECT;
