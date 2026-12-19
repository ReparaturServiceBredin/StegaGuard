'use strict';
/**
 * Abrechnung: Lohnliste (eigenes Personal) mit Nacht-/Sonntags-/Feiertagszuschlägen, Stundenzettel,
 * Subunternehmer-Abrechnung und Kundenrechnungen (inkl. PDF, Status, Storno, Versand).
 */
const express = require('express');
const db = require('../db');
const config = require('../config');
const v = require('../services/validate');
const { requireRole } = require('../middleware/auth');
const { bad, notFound, conflict } = require('../services/errors');
const { audit } = require('../services/audit');
const payroll = require('../services/payroll');
const mailer = require('../services/mailer');
const { csv } = require('../services/csv');
const { tablePdf } = require('../services/pdf');
const { invoicePdf, timesheetPdf, monthName } = require('../services/invoice-pdf');
const { fmtHours, fmtMoney, fmtDate } = require('../services/format');

const router = express.Router();
const SUPER = requireRole('superadmin');
const idParam = (req) => v.int(req.params.id, 'ID', { required: true, min: 1 });

const nowMonth = () => new Intl.DateTimeFormat('sv-SE', { timeZone: config.timezone }).format(new Date()).slice(0, 7);
function monthParam(x) {
  const m = x == null || x === '' ? nowMonth() : String(x);
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(m)) throw bad('Monat im Format JJJJ-MM erwartet.');
  return m;
}
const num2 = (n) => (n == null ? '' : Number(n).toFixed(2).replace('.', ','));
const attach = (res, name) => res.setHeader('Content-Disposition', `attachment; filename="${name}"`);

/* ===================== Lohn ===================== */

router.get('/billing/payroll', SUPER, async (req, res) => {
  const p = await payroll.payroll(monthParam(req.query.month));
  res.json({ ...p, rows: p.rows.map(({ lines, ...r }) => r) });
});

router.get('/billing/payroll.:format', SUPER, async (req, res) => {
  const month = monthParam(req.query.month);
  const { format } = req.params;
  if (!['csv', 'pdf'].includes(format)) throw bad('Unbekanntes Format.');
  const p = await payroll.payroll(month);
  await audit(req, 'export', 'payroll', null, { format, monat: month, zeilen: p.rows.length });
  attach(res, `StegaGuard-Lohnliste-${month}.${format}`);
  if (format === 'csv') {
    // Spalten für Lohnbüro / DATEV-Import (Stunden als Dezimalzahl mit Komma)
    const rows = p.rows.map((r) => ({
      ...r, month, total: num2(r.total), night: num2(r.night), sunday: num2(r.sunday), holiday: num2(r.holiday),
      hourly_wage: num2(r.hourly_wage), base: num2(r.base), sur_night: num2(r.sur_night), sur_sunday: num2(r.sur_sunday), sur_holiday: num2(r.sur_holiday), gross: num2(r.gross),
    }));
    return res.type('text/csv; charset=utf-8').send(csv(rows, [
      { header: 'Abrechnungsmonat', key: 'month' }, { header: 'Personalnummer', key: 'personnel_no' }, { header: 'Name', key: 'display_name' },
      { header: 'Bewacher-ID', key: 'bewacher_id' }, { header: 'Dienste', key: 'shifts' }, { header: 'Stunden gesamt', key: 'total' },
      { header: 'davon Nacht', key: 'night' }, { header: 'davon Sonntag', key: 'sunday' }, { header: 'davon Feiertag', key: 'holiday' },
      { header: 'Stundenlohn', key: 'hourly_wage' }, { header: 'Grundlohn', key: 'base' }, { header: `Zuschlag Nacht ${p.rules.night_pct}%`, key: 'sur_night' },
      { header: `Zuschlag Sonntag ${p.rules.sunday_pct}%`, key: 'sur_sunday' }, { header: `Zuschlag Feiertag ${p.rules.holiday_pct}%`, key: 'sur_holiday' },
      { header: 'Brutto gesamt', key: 'gross' },
    ]));
  }
  const rows = p.rows.map((r) => ({
    ...r, total: fmtHours(r.total), night: fmtHours(r.night), sunday: fmtHours(r.sunday), holiday: fmtHours(r.holiday),
    hourly_wage: r.missing_wage ? 'fehlt' : fmtMoney(r.hourly_wage), surcharges: r.missing_wage ? '' : fmtMoney(r.sur_night + r.sur_sunday + r.sur_holiday),
    gross: fmtMoney(r.gross), _color: r.missing_wage ? '#c0392b' : null,
  }));
  const buf = await tablePdf({
    title: `Lohnliste ${monthName(month)}`, companyName: p.rules.name,
    subtitle: `Nacht ${p.rules.night_start}–${p.rules.night_end} Uhr +${Number(p.rules.night_pct)} % · Sonntag +${Number(p.rules.sunday_pct)} % · Feiertag (${p.rules.holiday_state}) +${Number(p.rules.holiday_pct)} %`,
    rows,
    footer: `Gesamt: ${fmtHours(p.totals.total)} Std. · Brutto ${fmtMoney(p.totals.gross)}`,
    columns: [
      { header: 'Pers.-Nr.', key: 'personnel_no', width: 1.2 }, { header: 'Name', key: 'display_name', width: 3, colorize: true },
      { header: 'Dienste', key: 'shifts', width: 1, align: 'right' }, { header: 'Std.', key: 'total', width: 1.2, align: 'right' },
      { header: 'Nacht', key: 'night', width: 1.2, align: 'right' }, { header: 'Sonntag', key: 'sunday', width: 1.2, align: 'right' },
      { header: 'Feiertag', key: 'holiday', width: 1.2, align: 'right' }, { header: 'Stundenlohn', key: 'hourly_wage', width: 1.5, align: 'right', colorize: true },
      { header: 'Zuschläge', key: 'surcharges', width: 1.5, align: 'right' }, { header: 'Brutto', key: 'gross', width: 1.6, align: 'right' },
    ],
  });
  res.type('pdf').send(buf);
});

async function sendTimesheet(res, month, userId) {
  const p = await payroll.payroll(month, { userId });
  const row = p.rows[0];
  if (!row) throw notFound('Mitarbeiter nicht gefunden (Stundenzettel gibt es nur für eigenes Personal).');
  const buf = await timesheetPdf({ month, row, company: p.rules, rules: p.rules });
  res.setHeader('Content-Disposition', `inline; filename="Stundenzettel-${month}-${row.display_name.replace(/[^\wäöüÄÖÜß-]+/g, '_')}.pdf"`);
  res.type('pdf').send(buf);
}

router.get('/billing/timesheet/:id.pdf', SUPER, async (req, res) => {
  await sendTimesheet(res, monthParam(req.query.month), idParam(req));
});

/* ===================== Subunternehmer ===================== */

router.get('/billing/subcontractors', SUPER, async (req, res) => {
  res.json(await payroll.subcontractorStatement(monthParam(req.query.month)));
});

router.get('/billing/subcontractors.csv', SUPER, async (req, res) => {
  const month = monthParam(req.query.month);
  const s = await payroll.subcontractorStatement(month);
  attach(res, `StegaGuard-Subunternehmer-${month}.csv`);
  res.type('text/csv; charset=utf-8').send(csv(s.rows.map((r) => ({
    ...r, month, total: num2(r.total), night: num2(r.night), sunday: num2(r.sunday), holiday: num2(r.holiday), hourly_rate: num2(r.hourly_rate), amount: num2(r.amount),
  })), [
    { header: 'Monat', key: 'month' }, { header: 'Subunternehmer', key: 'name' }, { header: 'Mitarbeiter', key: 'staff' }, { header: 'Dienste', key: 'shifts' },
    { header: 'Stunden', key: 'total' }, { header: 'davon Nacht', key: 'night' }, { header: 'davon Sonntag', key: 'sunday' }, { header: 'davon Feiertag', key: 'holiday' },
    { header: 'Verrechnungssatz', key: 'hourly_rate' }, { header: 'Betrag netto', key: 'amount' },
  ]));
});

/* ===================== Kundenrechnungen ===================== */

router.get('/billing/customers', SUPER, async (req, res) => {
  const month = monthParam(req.query.month);
  const customers = await db.many('SELECT id FROM customers ORDER BY name');
  const out = [];
  for (const c of customers) {
    const d = await payroll.invoiceDraft(c.id, month);
    const inv = await db.one(`SELECT id, number, status, gross FROM invoices WHERE customer_id = $1 AND month = $2::date AND status <> 'cancelled'`, [c.id, `${month}-01`]);
    const hours = d.lines.filter((l) => l.unit === 'Std.' && !/zuschlag/i.test(l.text)).reduce((s, l) => s + l.qty, 0);
    out.push({
      customer_id: c.id, name: d.customer.name, hours: payroll.round2(hours), net: d.net, gross: d.gross,
      lines: d.lines.length, unpriced: d.unpriced.length, running: d.running, confirmation: d.confirmation, invoice: inv,
    });
  }
  res.json({ month, finished: month < nowMonth(), rows: out });
});

async function draftOr404(customerId, month) {
  const d = await payroll.invoiceDraft(customerId, month);
  if (!d) throw notFound('Kunde nicht gefunden.');
  return d;
}

const companySnapshot = (r) => ({
  name: r.name, address: r.address, tax_number: r.tax_number, vat_id: r.vat_id, iban: r.iban, bic: r.bic, bank_name: r.bank_name,
});

router.get('/billing/invoice-preview', SUPER, async (req, res) => {
  const d = await draftOr404(v.int(req.query.customer_id, 'Kunde', { required: true, min: 1 }), monthParam(req.query.month));
  const { rules, ...rest } = d;
  res.json(rest);
});

router.get('/billing/invoice-preview.pdf', SUPER, async (req, res) => {
  const d = await draftOr404(v.int(req.query.customer_id, 'Kunde', { required: true, min: 1 }), monthParam(req.query.month));
  const due = new Date(Date.now() + d.rules.payment_days * 86400000);
  res.setHeader('Content-Disposition', 'inline; filename="Rechnung-Entwurf.pdf"');
  res.type('pdf').send(await invoicePdf({
    ...d, number: null, due_date: due, customer_snapshot: d.customer, company_snapshot: companySnapshot(d.rules), status: 'draft',
  }));
});

router.post('/billing/invoices', SUPER, async (req, res) => {
  const customerId = v.int(req.body.customer_id, 'Kunde', { required: true, min: 1 });
  const month = monthParam(req.body.month);
  const d = await draftOr404(customerId, month);
  if (!d.lines.length) throw bad(d.unpriced.length
    ? 'Für diesen Monat gibt es keine Dienste mit hinterlegtem Stundensatz. Bitte im Auftrag einen Stundensatz eintragen.'
    : 'Für diesen Monat gibt es keine abrechenbaren Dienste.');
  const warnings = [];
  if (month >= nowMonth()) warnings.push('Der Monat ist noch nicht abgeschlossen.');
  if (!d.confirmation) warnings.push('Der Kunde hat die Leistungsnachweise für diesen Monat noch nicht bestätigt.');
  if (d.running) warnings.push(`${d.running} Dienst(e) laufen noch und sind nicht enthalten.`);
  if (d.unpriced.length) warnings.push(`${d.unpriced.length} Dienst(e) ohne Auftrag/Stundensatz sind nicht enthalten.`);
  if (warnings.length && !v.bool(req.body.force)) throw conflict('Bitte Hinweise prüfen.', { code: 'warnings', warnings });

  const inv = await db.tx(async (t) => {
    await t.query('SELECT pg_advisory_xact_lock(732001)');
    const exists = (await t.query(`SELECT number FROM invoices WHERE customer_id = $1 AND month = $2::date AND status <> 'cancelled'`, [customerId, `${month}-01`])).rows[0];
    if (exists) throw conflict(`Für diesen Kunden und Monat gibt es bereits die Rechnung ${exists.number}. Bitte zuerst stornieren.`);
    const year = new Date().getFullYear();
    const prefix = `${d.rules.invoice_prefix}-${year}-`;
    const last = (await t.query(`SELECT max(substring(number from $2)::int) AS n FROM invoices WHERE number LIKE $1`, [`${prefix}%`, `^${prefix.replace(/[-]/g, '\\-')}(\\d+)$`])).rows[0];
    const number = `${prefix}${String((last.n || 0) + 1).padStart(4, '0')}`;
    return (await t.query(
      `INSERT INTO invoices(number, customer_id, month, net, vat_rate, vat, gross, lines, customer_snapshot, company_snapshot, created_by, due_date)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11, (now() AT TIME ZONE $13)::date + $12::int) RETURNING *`,
      [number, customerId, `${month}-01`, d.net, d.vat_rate, d.vat, d.gross, JSON.stringify(d.lines), JSON.stringify(d.customer),
        JSON.stringify(companySnapshot(d.rules)), req.user.id, d.rules.payment_days, config.timezone])).rows[0];
  });
  await audit(req, 'invoice_create', 'invoice', inv.id, { nummer: inv.number, kunde: d.customer.name, monat: month, brutto: inv.gross, hinweise: warnings });
  res.status(201).json(inv);
});

const INVOICE_LIST = `SELECT i.id, i.number, i.customer_id, to_char(i.month, 'YYYY-MM') AS month, i.status, i.net, i.vat, i.gross,
    i.created_at, i.due_date, i.paid_at, i.cancelled_at, i.cancel_reason, c.name AS customer_name,
    (i.status = 'open' AND i.due_date < (now() AT TIME ZONE '${config.timezone.replace(/'/g, '')}')::date) AS overdue
  FROM invoices i JOIN customers c ON c.id = i.customer_id`;

router.get('/billing/invoices', SUPER, async (req, res) => {
  const params = [];
  const conds = [];
  if (req.query.month) { params.push(`${monthParam(req.query.month)}-01`); conds.push(`i.month = $${params.length}::date`); }
  if (req.query.status) { params.push(v.oneOf(req.query.status, 'Status', ['open', 'paid', 'cancelled'])); conds.push(`i.status = $${params.length}`); }
  const rows = await db.many(`${INVOICE_LIST} ${conds.length ? `WHERE ${conds.join(' AND ')}` : ''} ORDER BY i.created_at DESC LIMIT 500`, params);
  const sum = (f) => payroll.round2(rows.filter(f).reduce((s, r) => s + Number(r.gross), 0));
  res.json({ rows, totals: { open: sum((r) => r.status === 'open'), overdue: sum((r) => r.overdue), paid: sum((r) => r.status === 'paid') } });
});

async function invoiceFor(user, id) {
  const inv = await db.one('SELECT i.*, to_char(i.month, \'YYYY-MM\') AS month FROM invoices i WHERE i.id = $1', [id]);
  if (!inv || (user.role === 'customer' && inv.customer_id !== user.customer_id)) throw notFound('Rechnung nicht gefunden.');
  inv.confirmation = await db.one('SELECT confirmed_name, created_at FROM report_confirmations WHERE customer_id = $1 AND month = $2::date', [inv.customer_id, `${inv.month}-01`]);
  return inv;
}

router.get('/billing/invoices/:id.pdf', requireRole('superadmin', 'customer'), async (req, res) => {
  const inv = await invoiceFor(req.user, idParam(req));
  res.setHeader('Content-Disposition', `inline; filename="Rechnung-${inv.number}.pdf"`);
  res.type('pdf').send(await invoicePdf(inv));
});

router.post('/billing/invoices/:id/status', SUPER, async (req, res) => {
  const id = idParam(req);
  const status = v.oneOf(req.body.status, 'Status', ['open', 'paid'], { required: true });
  const row = await db.one(`UPDATE invoices SET status = $2, paid_at = CASE WHEN $2 = 'paid' THEN now() ELSE NULL END
    WHERE id = $1 AND status <> 'cancelled' RETURNING id, number, status`, [id, status]);
  if (!row) throw notFound('Rechnung nicht gefunden oder storniert.');
  await audit(req, status === 'paid' ? 'invoice_paid' : 'invoice_reopen', 'invoice', id, { nummer: row.number });
  res.json(row);
});

router.post('/billing/invoices/:id/cancel', SUPER, async (req, res) => {
  const id = idParam(req);
  const reason = v.str(req.body.reason, 'Grund', { required: true, max: 300 });
  const row = await db.one(`UPDATE invoices SET status = 'cancelled', cancelled_at = now(), cancel_reason = $2
    WHERE id = $1 AND status <> 'cancelled' RETURNING id, number`, [id, reason]);
  if (!row) throw notFound('Rechnung nicht gefunden oder bereits storniert.');
  await audit(req, 'invoice_cancel', 'invoice', id, { nummer: row.number, grund: reason });
  res.json({ ok: true });
});

router.post('/billing/invoices/:id/send', SUPER, async (req, res) => {
  const inv = await invoiceFor(req.user, idParam(req));
  if (inv.status === 'cancelled') throw bad('Eine stornierte Rechnung kann nicht versendet werden.');
  const c = await db.one('SELECT COALESCE(report_email, email) AS email, contact_name FROM customers WHERE id = $1', [inv.customer_id]);
  if (!c || !c.email) throw bad('Für diesen Kunden ist keine E-Mail-Adresse hinterlegt.');
  const r = await mailer.send({
    to: c.email,
    subject: `Rechnung ${inv.number} – ${monthName(inv.month)}`,
    text: `Guten Tag${c.contact_name ? ` ${c.contact_name}` : ''},\n\nanbei erhalten Sie unsere Rechnung ${inv.number} über ${fmtMoney(inv.gross)} für ${monthName(inv.month)}, zahlbar bis ${fmtDate(inv.due_date)}.\nDie Leistungsnachweise finden Sie im Kundenportal.\n\nMit freundlichen Grüßen\n${inv.company_snapshot.name || ''}`,
    attachments: [{ filename: `Rechnung-${inv.number}.pdf`, content: await invoicePdf(inv) }],
  });
  if (!r.sent) throw bad(`E-Mail wurde nicht versendet: ${r.reason}`);
  await audit(req, 'invoice_send', 'invoice', inv.id, { nummer: inv.number, an: c.email });
  res.json({ ok: true, to: c.email });
});

/* ===================== Kunde & Mitarbeiter ===================== */

router.get('/portal/invoices', requireRole('customer'), async (req, res) => {
  res.json(await db.many(`${INVOICE_LIST} WHERE i.customer_id = $1 AND i.status <> 'cancelled' ORDER BY i.created_at DESC`, [req.user.customer_id]));
});

/** Eigene Monatsstunden (Mitarbeiter) – Aufteilung nach Nacht/Sonntag/Feiertag, ohne Lohnangaben. */
router.get('/my/timesheet', requireRole('employee'), async (req, res) => {
  const month = monthParam(req.query.month);
  const r = await payroll.rules();
  const shifts = await db.many(
    `SELECT s.id, s.started_at, s.ended_at, o.name AS object_name FROM shifts s JOIN objects o ON o.id = s.object_id
      WHERE s.user_id = $3 AND s.ended_at IS NOT NULL
        AND s.started_at >= ($1::date)::timestamp AT TIME ZONE $2 AND s.started_at < (($1::date + interval '1 month')::timestamp) AT TIME ZONE $2
      ORDER BY s.started_at`, [`${month}-01`, config.timezone, req.user.id]);
  const t = { shifts: shifts.length, total: 0, night: 0, sunday: 0, holiday: 0 };
  for (const s of shifts) {
    const sp = payroll.splitShift(s.started_at, s.ended_at, r);
    t.total += sp.total; t.night += sp.night; t.sunday += sp.sunday; t.holiday += sp.holiday;
  }
  for (const k of ['total', 'night', 'sunday', 'holiday']) t[k] = payroll.round2(t[k]);
  res.json({ month, ...t, can_pdf: !req.user.subcontractor_id });
});

router.get('/my/timesheet.pdf', requireRole('employee'), async (req, res) => {
  if (req.user.subcontractor_id) throw bad('Stundenzettel erhalten Sie von Ihrem Arbeitgeber (Subunternehmer).');
  await sendTimesheet(res, monthParam(req.query.month), req.user.id);
});

module.exports = router;
