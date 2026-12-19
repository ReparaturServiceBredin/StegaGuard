'use strict';
/** Kundenportal: Leistungsnachweise, Wachbuch, Monatsübersicht und Monatsbestätigung. */
const express = require('express');
const db = require('../db');
const config = require('../config');
const v = require('../services/validate');
const { requireRole } = require('../middleware/auth');
const { bad, conflict } = require('../services/errors');
const { audit } = require('../services/audit');
const report = require('../services/report');
const { tablePdf } = require('../services/pdf');
const { fmtDate, fmtTime, fmtHours } = require('../services/format');
const { localISODate } = require('../services/filters');

const router = express.Router();
const CUST = requireRole('customer');

function monthParam(q) {
  const m = q.month || localISODate(new Date()).slice(0, 7);
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(m)) throw bad('Monat im Format JJJJ-MM erwartet.');
  return m;
}
const monthLabel = (m) => new Date(`${m}-15T12:00:00Z`).toLocaleDateString('de-DE', { month: 'long', year: 'numeric', timeZone: 'UTC' });

router.get('/portal/overview', CUST, async (req, res) => {
  const cid = req.user.customer_id;
  const customer = await db.one('SELECT id, name, contact_name, email, report_email FROM customers WHERE id = $1', [cid]);
  const objects = await db.many('SELECT id, name, address FROM objects WHERE customer_id = $1 AND active ORDER BY name', [cid]);
  const onDuty = await db.many(
    `SELECT s.id, s.started_at, u.display_name, o.name AS object_name,
            (SELECT max(created_at) FROM scans sc WHERE sc.shift_id = s.id AND sc.type = 'control') AS last_control,
            p.ends_at AS planned_end
       FROM shifts s JOIN users u ON u.id = s.user_id JOIN objects o ON o.id = s.object_id LEFT JOIN planned_shifts p ON p.id = s.planned_shift_id
      WHERE s.ended_at IS NULL AND o.customer_id = $1 ORDER BY s.started_at`, [cid]);
  const upcoming = await db.many(
    `SELECT p.starts_at, p.ends_at, o.name AS object_name, (p.user_id IS NOT NULL) AS staffed
       FROM planned_shifts p JOIN objects o ON o.id = p.object_id
      WHERE o.customer_id = $1 AND p.starts_at > now() AND p.starts_at < now() + interval '7 days' ORDER BY p.starts_at LIMIT 20`, [cid]);
  const recentIncidents = await db.many(
    `SELECT i.id, i.category, i.severity, i.text, i.created_at, o.name AS object_name
       FROM incidents i JOIN objects o ON o.id = i.object_id
      WHERE o.customer_id = $1 AND i.created_at > now() - interval '7 days' AND i.category <> 'Rundgang'
      ORDER BY i.created_at DESC LIMIT 10`, [cid]);
  const confirmations = await db.many(
    `SELECT to_char(month, 'YYYY-MM') AS month, confirmed_name, remark, created_at FROM report_confirmations WHERE customer_id = $1 ORDER BY month DESC LIMIT 12`, [cid]);
  res.json({ customer, objects, onDuty, upcoming, recentIncidents, confirmations });
});

router.get('/portal/shifts', CUST, async (req, res) => {
  const month = monthParam(req.query);
  const rows = await report.monthRows(req.user.customer_id, `${month}-01`);
  const total = rows.reduce((t, r) => t + (r.hours ? Number(r.hours) : 0), 0);
  const conf = await db.one(
    `SELECT confirmed_name, remark, created_at FROM report_confirmations WHERE customer_id = $1 AND month = $2::date`, [req.user.customer_id, `${month}-01`]);
  res.json({ month, label: monthLabel(month), shifts: rows, totalHours: total, confirmation: conf });
});

router.get('/portal/incidents', CUST, async (req, res) => {
  const month = monthParam(req.query);
  res.json(await db.many(
    `SELECT i.id, i.shift_id, i.category, i.severity, i.text, i.created_at, o.name AS object_name, u.display_name,
            (SELECT array_agg(ph.id ORDER BY ph.id) FROM incident_photos ph WHERE ph.incident_id = i.id) AS photo_ids
       FROM incidents i JOIN objects o ON o.id = i.object_id LEFT JOIN users u ON u.id = i.user_id
      WHERE o.customer_id = $1
        AND i.created_at >= ($2::date)::timestamp AT TIME ZONE $3
        AND i.created_at < (($2::date + interval '1 month')::timestamp) AT TIME ZONE $3
      ORDER BY i.created_at DESC`, [req.user.customer_id, `${month}-01`, config.timezone]));
});

router.get('/portal/month.pdf', CUST, async (req, res) => {
  const month = monthParam(req.query);
  const rows = await report.monthRows(req.user.customer_id, `${month}-01`);
  const total = rows.reduce((t, r) => t + (r.hours ? Number(r.hours) : 0), 0);
  const c = await db.one('SELECT name FROM company WHERE id = 1');
  const conf = await db.one(`SELECT confirmed_name, created_at FROM report_confirmations WHERE customer_id = $1 AND month = $2::date`, [req.user.customer_id, `${month}-01`]);
  const buf = await tablePdf({
    title: `Leistungsübersicht ${monthLabel(month)} – ${req.user.customer_name}`,
    subtitle: conf ? `bestätigt von ${conf.confirmed_name} am ${fmtDate(conf.created_at)}` : 'noch nicht bestätigt',
    companyName: c.name,
    columns: [
      { header: 'Datum', key: 'date', width: 1.1 }, { header: 'Objekt', key: 'object_name', width: 2.2 },
      { header: 'Wachperson', key: 'display_name', width: 1.8 }, { header: 'Soll', key: 'plan', width: 1.4 },
      { header: 'Ist', key: 'ist', width: 1.4 }, { header: 'Std.', key: 'hours', width: 0.8, align: 'right' },
      { header: 'Kontrollen', key: 'controls', width: 1, align: 'right' }, { header: 'Wachbuch', key: 'incident_count', width: 0.9, align: 'right' },
      { header: 'Unterschr.', key: 'signed', width: 0.9 },
    ],
    rows: rows.map((r) => ({
      date: fmtDate(r.started_at), object_name: r.object_name, display_name: r.display_name,
      plan: r.planned_start ? `${fmtTime(r.planned_start)}–${fmtTime(r.planned_end)}` : '–',
      ist: `${fmtTime(r.started_at)}–${r.ended_at ? fmtTime(r.ended_at) : 'läuft'}${r.corrected ? ' (korr.)' : ''}`,
      hours: fmtHours(r.hours), controls: `${r.control_count}${Number(r.missed_count) ? ` (−${r.missed_count})` : ''}`,
      incident_count: r.incident_count, signed: r.signed ? 'ja' : '',
    })),
    footer: `Summe: ${fmtHours(total)} Stunden in ${rows.length} Diensten`,
  });
  res.setHeader('Content-Type', 'application/pdf');
  res.setHeader('Content-Disposition', `inline; filename="Leistungsuebersicht_${month}.pdf"`);
  res.send(buf);
});

router.post('/portal/confirm', CUST, async (req, res) => {
  const month = monthParam(req.body);
  if (month > localISODate(new Date()).slice(0, 7)) throw bad('Zukünftige Monate können nicht bestätigt werden.');
  const name = v.str(req.body.name, 'Name', { required: true, min: 2, max: 120 });
  const remark = v.str(req.body.remark, 'Anmerkung', { max: 1000 });
  const row = await db.one(
    `INSERT INTO report_confirmations(customer_id, month, confirmed_by, confirmed_name, remark) VALUES ($1,$2::date,$3,$4,$5)
     ON CONFLICT (customer_id, month) DO NOTHING RETURNING id`, [req.user.customer_id, `${month}-01`, req.user.id, name, remark]);
  if (!row) throw conflict('Dieser Monat wurde bereits bestätigt.');
  await audit(req, 'month_confirm', 'customer', req.user.customer_id, { monat: month, name, anmerkung: remark });
  res.json({ ok: true });
});

module.exports = router;
