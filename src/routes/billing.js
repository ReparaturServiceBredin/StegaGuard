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
const invoicing = require('../services/invoicing');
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
  const customers = await db.many('SELECT id, invoice_mode, invoice_auto_send FROM customers ORDER BY name');
  const out = [];
  for (const c of customers) {
    const d = await payroll.invoiceDraft(c.id, month);
    const inv = await db.one(`SELECT id, number, status, gross FROM invoices WHERE customer_id = $1 AND month = $2::date AND order_id IS NULL AND status <> 'cancelled'`, [c.id, `${month}-01`]);
    const hours = d.lines.filter((l) => l.unit === 'Std.' && !/zuschlag/i.test(l.text)).reduce((s, l) => s + l.qty, 0);
    out.push({
      customer_id: c.id, name: d.customer.name, hours: payroll.round2(hours), net: d.net, gross: d.gross,
      lines: d.lines.length, unpriced: d.unpriced.length, running: d.running, confirmation: d.confirmation, invoice: inv,
      invoice_mode: c.invoice_mode, invoice_auto_send: c.invoice_auto_send,
    });
  }
  // Veranstaltungen (Einzelabrechnung): alle mit Diensten, neueste zuerst
  const events = await db.many(
    `SELECT ord.id, ord.title, to_char(ord.valid_from, 'YYYY-MM-DD') AS valid_from, to_char(ord.valid_to, 'YYYY-MM-DD') AS valid_to,
            c.id AS customer_id, c.name AS customer_name, c.invoice_mode,
            (SELECT count(*) FROM planned_shifts p WHERE p.order_id = ord.id)::int AS planned,
            (SELECT count(*) FROM planned_shifts p JOIN shifts s ON s.planned_shift_id = p.id WHERE p.order_id = ord.id AND s.ended_at IS NOT NULL)::int AS done,
            (SELECT count(*) FROM planned_shifts p JOIN shifts s ON s.planned_shift_id = p.id WHERE p.order_id = ord.id AND s.ended_at IS NULL)::int AS running,
            NOT EXISTS (SELECT 1 FROM planned_shifts p WHERE p.order_id = ord.id AND p.ends_at > now()) AS finished,
            (SELECT json_build_object('id', i.id, 'number', i.number, 'status', i.status, 'gross', i.gross) FROM invoices i
              WHERE i.order_id = ord.id AND i.status <> 'cancelled' LIMIT 1) AS invoice
       FROM orders ord JOIN objects o ON o.id = ord.object_id LEFT JOIN customers c ON c.id = o.customer_id
      WHERE ord.kind = 'event' ORDER BY ord.valid_from DESC LIMIT 50`);
  res.json({ month, finished: month < nowMonth(), rows: out, events, mail: mailer.enabled() });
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
  const orderId = req.body.order_id ? v.int(req.body.order_id, 'Veranstaltung', { min: 1 }) : null;
  const draft = v.bool(req.body.draft, false);
  let inv;
  if (orderId) {
    const st = await db.one(`SELECT
        (SELECT count(*) FROM planned_shifts p WHERE p.order_id = $1 AND p.ends_at > now())::int AS upcoming,
        (SELECT count(*) FROM planned_shifts p JOIN shifts s ON s.planned_shift_id = p.id WHERE p.order_id = $1 AND s.ended_at IS NULL)::int AS running`, [orderId]);
    const warnings = [];
    if (st.upcoming) warnings.push(`Die Veranstaltung ist noch nicht vorbei (${st.upcoming} Schicht(en) stehen noch aus).`);
    if (st.running) warnings.push(`${st.running} Dienst(e) laufen noch und sind nicht enthalten.`);
    if (warnings.length && !v.bool(req.body.force)) throw conflict('Bitte Hinweise prüfen.', { code: 'warnings', warnings });
    inv = await invoicing.create({ orderId, draft, userId: req.user.id });
    await audit(req, draft ? 'invoice_draft' : 'invoice_create', 'invoice', inv.id, { nummer: inv.number, veranstaltung: inv.period_label, brutto: inv.gross, hinweise: warnings });
    return res.status(201).json(inv);
  }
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
  inv = await invoicing.create({ customerId, month, draft, userId: req.user.id, d });
  await audit(req, draft ? 'invoice_draft' : 'invoice_create', 'invoice', inv.id, { nummer: inv.number, kunde: d.customer.name, monat: month, brutto: inv.gross, hinweise: warnings });
  res.status(201).json(inv);
});

const INVOICE_LIST = `SELECT i.id, i.number, i.customer_id, to_char(i.month, 'YYYY-MM') AS month, i.status, i.net, i.vat, i.gross,
    i.created_at, i.due_date, i.paid_at, i.cancelled_at, i.cancel_reason, c.name AS customer_name,
    i.order_id, i.period_label, i.auto_created, i.issued_at, i.sent_at, i.sent_to, i.reminder_count, i.last_reminder_at,
    (i.status = 'open' AND i.due_date < (now() AT TIME ZONE '${config.timezone.replace(/'/g, '')}')::date) AS overdue
  FROM invoices i JOIN customers c ON c.id = i.customer_id`;

router.get('/billing/invoices', SUPER, async (req, res) => {
  const params = [];
  const conds = [];
  if (req.query.month) { params.push(`${monthParam(req.query.month)}-01`); conds.push(`i.month = $${params.length}::date`); }
  if (req.query.status) { params.push(v.oneOf(req.query.status, 'Status', ['draft', 'open', 'paid', 'cancelled'])); conds.push(`i.status = $${params.length}`); }
  const rows = await db.many(`${INVOICE_LIST} ${conds.length ? `WHERE ${conds.join(' AND ')}` : ''} ORDER BY i.created_at DESC LIMIT 500`, params);
  const sum = (f) => payroll.round2(rows.filter(f).reduce((s, r) => s + Number(r.gross), 0));
  res.json({ rows, totals: { draft: sum((r) => r.status === 'draft'), drafts: rows.filter((r) => r.status === 'draft').length, open: sum((r) => r.status === 'open'), overdue: sum((r) => r.overdue), paid: sum((r) => r.status === 'paid') } });
});

async function invoiceFor(user, id) {
  const inv = await db.one('SELECT i.*, to_char(i.month, \'YYYY-MM\') AS month FROM invoices i WHERE i.id = $1', [id]);
  if (!inv || (user.role === 'customer' && (inv.customer_id !== user.customer_id || inv.status === 'draft'))) throw notFound('Rechnung nicht gefunden.');
  inv.confirmation = await db.one('SELECT confirmed_name, created_at FROM report_confirmations WHERE customer_id = $1 AND month = $2::date', [inv.customer_id, `${inv.month}-01`]);
  return inv;
}

router.get('/billing/invoices/:id.pdf', requireRole('superadmin', 'customer'), async (req, res) => {
  const inv = await invoiceFor(req.user, idParam(req));
  res.setHeader('Content-Disposition', `inline; filename="Rechnung-${inv.number || `Entwurf-${inv.id}`}.pdf"`);
  res.type('pdf').send(await invoicePdf(inv));
});

router.post('/billing/invoices/:id/status', SUPER, async (req, res) => {
  const id = idParam(req);
  const status = v.oneOf(req.body.status, 'Status', ['open', 'paid'], { required: true });
  const row = await db.one(`UPDATE invoices SET status = $2, paid_at = CASE WHEN $2 = 'paid' THEN now() ELSE NULL END
    WHERE id = $1 AND status IN ('open', 'paid') RETURNING id, number, status`, [id, status]);
  if (!row) throw notFound('Rechnung nicht gefunden, storniert oder noch nicht freigegeben.');
  await audit(req, status === 'paid' ? 'invoice_paid' : 'invoice_reopen', 'invoice', id, { nummer: row.number });
  res.json(row);
});

router.post('/billing/invoices/:id/cancel', SUPER, async (req, res) => {
  const id = idParam(req);
  const draftRow = await db.one(`DELETE FROM invoices WHERE id = $1 AND status = 'draft' RETURNING id, period_label, to_char(month, 'YYYY-MM') AS month`, [id]);
  if (draftRow) {
    // Entwurf hat keine Nummer – wird einfach verworfen
    await audit(req, 'invoice_discard', 'invoice', id, { zeitraum: draftRow.period_label || draftRow.month });
    return res.json({ ok: true, discarded: true });
  }
  const reason = v.str(req.body.reason, 'Grund', { required: true, max: 300 });
  const row = await db.one(`UPDATE invoices SET status = 'cancelled', cancelled_at = now(), cancel_reason = $2
    WHERE id = $1 AND status <> 'cancelled' RETURNING id, number`, [id, reason]);
  if (!row) throw notFound('Rechnung nicht gefunden oder bereits storniert.');
  await audit(req, 'invoice_cancel', 'invoice', id, { nummer: row.number, grund: reason });
  res.json({ ok: true });
});

router.post('/billing/invoices/:id/send', SUPER, async (req, res) => {
  const inv = await invoiceFor(req.user, idParam(req));
  const to = await invoicing.send(inv);
  await audit(req, 'invoice_send', 'invoice', inv.id, { nummer: inv.number, an: to });
  res.json({ ok: true, to });
});

/** Entwurf freigeben (Nummer vergeben) und auf Wunsch gleich versenden. */
router.post('/billing/invoices/:id/issue', SUPER, async (req, res) => {
  const inv = await invoicing.issue(idParam(req));
  await audit(req, 'invoice_issue', 'invoice', inv.id, { nummer: inv.number, brutto: inv.gross });
  let sent = null;
  let sendError = null;
  if (v.bool(req.body.send)) {
    try { sent = await invoicing.send(inv); await audit(req, 'invoice_send', 'invoice', inv.id, { nummer: inv.number, an: sent }); } catch (e) { sendError = e.message; }
  }
  res.json({ ...inv, sent_to: sent, send_error: sendError });
});

/** Alle Entwürfe auf einmal freigeben (und versenden). */
router.post('/billing/invoices/issue-all', SUPER, async (req, res) => {
  const ids = (await db.many(`SELECT id FROM invoices WHERE status = 'draft' ORDER BY created_at, id`)).map((r) => r.id);
  const doSend = v.bool(req.body.send);
  const result = { issued: 0, sent: 0, errors: [] };
  for (const id of ids) {
    const inv = await invoicing.issue(id);
    result.issued++;
    await audit(req, 'invoice_issue', 'invoice', inv.id, { nummer: inv.number, brutto: inv.gross, sammelfreigabe: true });
    if (doSend) {
      try { const to = await invoicing.send(inv); result.sent++; await audit(req, 'invoice_send', 'invoice', inv.id, { nummer: inv.number, an: to }); } catch (e) { result.errors.push(`${inv.number}: ${e.message}`); }
    }
  }
  res.json(result);
});

router.post('/billing/invoices/:id/remind', SUPER, async (req, res) => {
  const inv = await invoiceFor(req.user, idParam(req));
  const to = await invoicing.remind(inv);
  await audit(req, 'invoice_reminder', 'invoice', inv.id, { nummer: inv.number, an: to, erinnerung: inv.reminder_count + 1 });
  res.json({ ok: true, to });
});

/** Automatik-Einstellungen eines Kunden. */
router.put('/billing/customers/:id/mode', SUPER, async (req, res) => {
  const id = idParam(req);
  const mode = v.oneOf(req.body.invoice_mode, 'Abrechnung', ['manual', 'monthly', 'per_event'], { required: true });
  const autoSend = v.bool(req.body.invoice_auto_send, false);
  const row = await db.one('UPDATE customers SET invoice_mode = $2, invoice_auto_send = $3 WHERE id = $1 RETURNING id, name', [id, mode, autoSend]);
  if (!row) throw notFound('Kunde nicht gefunden.');
  await audit(req, 'update', 'customer', id, { invoice_mode: mode, invoice_auto_send: autoSend });
  res.json({ ok: true });
});

/** Automatik sofort laufen lassen (statt auf den stündlichen Job zu warten). */
router.post('/billing/auto-run', SUPER, async (req, res) => {
  const monthly = await invoicing.runMonthly();
  const events = await invoicing.runPerEvent();
  const reminders = await invoicing.runReminders();
  await audit(req, 'invoice_auto_run', 'invoice', null, { monatlich: monthly.length, veranstaltungen: events.length, erinnerungen: reminders.length });
  res.json({ monthly: monthly.length, events: events.length, reminders: reminders.length });
});

/** DATEV-Buchungsstapel (Rechnungsausgang) für den Steuerberater. */
router.get('/billing/datev.csv', SUPER, async (req, res) => {
  const month = monthParam(req.query.month);
  const from = `${month}-01`;
  const [y, m] = month.split('-').map(Number);
  const to = new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10);
  const { content, count } = await invoicing.datevExport(from, to);
  await audit(req, 'export', 'datev', null, { monat: month, rechnungen: count });
  attach(res, `EXTF_Buchungsstapel_Rechnungsausgang_${month}.csv`);
  res.type('text/csv; charset=windows-1252').send(Buffer.from(content, 'latin1'));
});

/* ===================== Kunde & Mitarbeiter ===================== */

router.get('/portal/invoices', requireRole('customer'), async (req, res) => {
  res.json(await db.many(`${INVOICE_LIST} WHERE i.customer_id = $1 AND i.status IN ('open', 'paid') ORDER BY i.created_at DESC`, [req.user.customer_id]));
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
