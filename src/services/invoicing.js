'use strict';
/**
 * Rechnungen erzeugen, freigeben, versenden, erinnern – manuell und automatisch.
 *
 * Automatik je Kunde (customers.invoice_mode):
 *   manual    – nichts automatisch
 *   monthly   – am Rechnungstag (company.auto_invoice_day) wird für den Vormonat eine Rechnung erstellt
 *   per_event – sobald eine Veranstaltung vorbei und alle Dienste ausgestempelt sind, wird sie abgerechnet
 * customers.invoice_auto_send: TRUE = sofort mit Nummer erstellen und per E-Mail senden,
 *                              FALSE = als Entwurf zur Freigabe ablegen (empfohlen).
 */
const db = require('../db');
const config = require('../config');
const payroll = require('./payroll');
const mailer = require('./mailer');
const { invoicePdf, monthName } = require('./invoice-pdf');
const { fmtMoney, fmtDate } = require('./format');
const { bad, conflict } = require('./errors');

const today = () => new Intl.DateTimeFormat('sv-SE', { timeZone: config.timezone }).format(new Date());
const companySnapshot = (r) => ({
  name: r.name, address: r.address, tax_number: r.tax_number, vat_id: r.vat_id, iban: r.iban, bic: r.bic, bank_name: r.bank_name,
});

/** Nächste fortlaufende Rechnungsnummer (innerhalb einer Transaktion mit Advisory-Lock aufrufen). */
async function nextNumber(t, prefixBase) {
  const year = Number(today().slice(0, 4));
  const prefix = `${prefixBase}-${year}-`;
  const last = (await t.query(`SELECT max(substring(number from $2)::int) AS n FROM invoices WHERE number LIKE $1`,
    [`${prefix}%`, `^${prefix.replace(/[-]/g, '\\-')}(\\d+)$`])).rows[0];
  return `${prefix}${String((last.n || 0) + 1).padStart(4, '0')}`;
}

/** Leistungszeitraum einer Veranstaltung als Text, z. B. „Stadtfest 2027 (12.–14.06.2027)“. */
function eventLabel(ord, d) {
  const a = fmtDate(d.first || ord.valid_from);
  const b = fmtDate(d.last || ord.valid_to || ord.valid_from);
  return `${ord.title} (${a === b ? a : `${a} – ${b}`})`;
}

/**
 * Legt eine Rechnung an. draft=true: ohne Nummer zur Freigabe.
 * Für eine Veranstaltung orderId angeben (dann ist month der Monat des Veranstaltungsbeginns).
 */
async function create({ customerId, month = null, orderId = null, draft = false, userId = null, auto = false, d = null }) {
  let ord = null;
  if (orderId) {
    ord = await db.one(`SELECT ord.id, ord.title, ord.kind, ord.valid_from, ord.valid_to, o.customer_id
      FROM orders ord JOIN objects o ON o.id = ord.object_id WHERE ord.id = $1`, [orderId]);
    if (!ord) throw bad('Auftrag nicht gefunden.');
    if (ord.kind !== 'event') throw bad('Einzelabrechnung gibt es nur für Veranstaltungen.');
    if (!ord.customer_id) throw bad('Dem Veranstaltungsort ist kein Kunde zugeordnet.');
    customerId = ord.customer_id;
  }
  d = d || await payroll.invoiceDraft(customerId, month, { orderId });
  if (!d) throw bad('Kunde nicht gefunden.');
  if (!d.lines.length) throw bad('Es gibt keine abrechenbaren Dienste mit Stundensatz.');
  const m = ord ? today().slice(0, 7) : month;
  const monthDate = ord ? `${new Intl.DateTimeFormat('sv-SE', { timeZone: config.timezone }).format(new Date(d.first || ord.valid_from)).slice(0, 7)}-01` : `${m}-01`;
  const periodLabel = ord ? eventLabel(ord, d) : null;
  return db.tx(async (t) => {
    await t.query('SELECT pg_advisory_xact_lock(732001)');
    const exists = (await t.query(
      ord ? `SELECT number, status FROM invoices WHERE order_id = $1 AND status <> 'cancelled'`
        : `SELECT number, status FROM invoices WHERE customer_id = $1 AND month = $2::date AND order_id IS NULL AND status <> 'cancelled'`,
      ord ? [ord.id] : [customerId, monthDate])).rows[0];
    if (exists) {
      throw conflict(exists.status === 'draft'
        ? 'Dafür liegt bereits ein Rechnungsentwurf vor. Bitte diesen freigeben oder verwerfen.'
        : `Dafür gibt es bereits die Rechnung ${exists.number}. Bitte zuerst stornieren.`);
    }
    const number = draft ? null : await nextNumber(t, d.rules.invoice_prefix);
    return (await t.query(
      `INSERT INTO invoices(number, customer_id, month, net, vat_rate, vat, gross, lines, customer_snapshot, company_snapshot, created_by, due_date,
                            status, order_id, period_label, auto_created, issued_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11, (now() AT TIME ZONE $13)::date + $12::int, $14, $15, $16, $17, CASE WHEN $14 = 'draft' THEN NULL ELSE now() END)
       RETURNING *, to_char(month, 'YYYY-MM') AS month`,
      [number, customerId, monthDate, d.net, d.vat_rate, d.vat, d.gross, JSON.stringify(d.lines), JSON.stringify(d.customer),
        JSON.stringify(companySnapshot(d.rules)), userId, d.rules.payment_days, config.timezone, draft ? 'draft' : 'open',
        ord ? ord.id : null, periodLabel, auto])).rows[0];
  });
}

/** Entwurf freigeben: Nummer vergeben, Rechnungsdatum und Fälligkeit ab heute. */
async function issue(id) {
  return db.tx(async (t) => {
    await t.query('SELECT pg_advisory_xact_lock(732001)');
    const inv = (await t.query(`SELECT id, status FROM invoices WHERE id = $1 FOR UPDATE`, [id])).rows[0];
    if (!inv) throw bad('Rechnung nicht gefunden.');
    if (inv.status !== 'draft') throw conflict('Die Rechnung ist bereits freigegeben.');
    const r = await payroll.rules();
    const number = await nextNumber(t, r.invoice_prefix);
    return (await t.query(
      `UPDATE invoices SET number = $2, status = 'open', issued_at = now(), company_snapshot = $3,
         due_date = (now() AT TIME ZONE $5)::date + $4::int WHERE id = $1 RETURNING *, to_char(month, 'YYYY-MM') AS month`,
      [id, number, JSON.stringify(companySnapshot(r)), r.payment_days, config.timezone])).rows[0];
  });
}

const salutation = (c) => `Guten Tag${c.contact_name ? ` ${c.contact_name}` : ''},`;
const period = (inv) => inv.period_label || monthName(inv.month);

/** Rechnung per E-Mail senden; vermerkt Versandzeit und Empfänger. */
async function send(inv) {
  if (inv.status === 'cancelled' || inv.status === 'draft') throw bad('Nur freigegebene Rechnungen können versendet werden.');
  const c = await db.one('SELECT COALESCE(report_email, email) AS email, contact_name FROM customers WHERE id = $1', [inv.customer_id]);
  if (!c || !c.email) throw bad('Für diesen Kunden ist keine E-Mail-Adresse hinterlegt.');
  const r = await mailer.send({
    to: c.email,
    subject: `Rechnung ${inv.number} – ${period(inv)}`,
    text: `${salutation(c)}\n\nanbei erhalten Sie unsere Rechnung ${inv.number} über ${fmtMoney(inv.gross)} für ${period(inv)}, zahlbar bis ${fmtDate(inv.due_date)}.\nDie Leistungsnachweise finden Sie im Kundenportal.\n\nMit freundlichen Grüßen\n${inv.company_snapshot.name || ''}`,
    attachments: [{ filename: `Rechnung-${inv.number}.pdf`, content: await invoicePdf(inv) }],
  });
  if (!r.sent) throw bad(`E-Mail wurde nicht versendet: ${r.reason}`);
  await db.query('UPDATE invoices SET sent_at = now(), sent_to = $2 WHERE id = $1', [inv.id, c.email]);
  return c.email;
}

/** Zahlungserinnerung (freundlich formuliert) per E-Mail. */
async function remind(inv) {
  if (inv.status !== 'open') throw bad('Erinnerungen gibt es nur für offene Rechnungen.');
  const c = await db.one('SELECT COALESCE(report_email, email) AS email, contact_name FROM customers WHERE id = $1', [inv.customer_id]);
  if (!c || !c.email) throw bad('Für diesen Kunden ist keine E-Mail-Adresse hinterlegt.');
  const n = inv.reminder_count + 1;
  const r = await mailer.send({
    to: c.email,
    subject: `${n > 1 ? `${n}. ` : ''}Zahlungserinnerung: Rechnung ${inv.number}`,
    text: `${salutation(c)}\n\nsicher ist es Ihrer Aufmerksamkeit entgangen: Unsere Rechnung ${inv.number} vom ${fmtDate(inv.issued_at || inv.created_at)} über ${fmtMoney(inv.gross)} (${period(inv)}) war am ${fmtDate(inv.due_date)} fällig.\n\nBitte überweisen Sie den Betrag in den nächsten Tagen. Sollten Sie inzwischen bezahlt haben, betrachten Sie diese Nachricht bitte als gegenstandslos.\n\nMit freundlichen Grüßen\n${inv.company_snapshot.name || ''}`,
    attachments: [{ filename: `Rechnung-${inv.number}.pdf`, content: await invoicePdf(inv) }],
  });
  if (!r.sent) throw bad(`E-Mail wurde nicht versendet: ${r.reason}`);
  await db.query('UPDATE invoices SET reminder_count = reminder_count + 1, last_reminder_at = now() WHERE id = $1', [inv.id]);
  return c.email;
}

const sysAudit = (action, entityId, details) => db.query(
  `INSERT INTO audit_log(username, action, entity, entity_id, details) VALUES ('system', $1, 'invoice', $2, $3)`, [action, entityId, details]);

/** Erstellt eine automatische Rechnung und versendet sie ggf. sofort. Fehler werden protokolliert, nicht geworfen. */
async function autoCreate(c, args) {
  try {
    const inv = await create({ ...args, customerId: c.id, draft: !c.invoice_auto_send, auto: true });
    let sentTo = null;
    let sendError = null;
    if (c.invoice_auto_send) {
      try { sentTo = await send(inv); } catch (e) { sendError = e.message; }
    }
    await sysAudit('invoice_auto', inv.id, { kunde: c.name, nummer: inv.number || 'Entwurf', zeitraum: inv.period_label || inv.month, brutto: inv.gross, versendet_an: sentTo, fehler: sendError });
    return inv;
  } catch (e) {
    if (e.status === 409 || e.status === 400) return null; // schon vorhanden bzw. nichts abzurechnen
    console.error('[auto-invoice]', c.name, e.message);
    return null;
  }
}

/** Monatsrechnungen für den Vormonat (ab dem eingestellten Rechnungstag). */
async function runMonthly() {
  const r = await payroll.rules();
  const t = today();
  if (Number(t.slice(8, 10)) < r.auto_invoice_day) return [];
  const [y, mo] = t.slice(0, 7).split('-').map(Number);
  const prev = mo === 1 ? `${y - 1}-12` : `${y}-${String(mo - 1).padStart(2, '0')}`;
  const customers = await db.many(
    `SELECT c.id, c.name, c.invoice_auto_send FROM customers c WHERE c.active AND c.invoice_mode = 'monthly'
        AND NOT EXISTS (SELECT 1 FROM invoices i WHERE i.customer_id = c.id AND i.month = $1::date AND i.order_id IS NULL AND i.status <> 'cancelled')`,
    [`${prev}-01`]);
  const out = [];
  for (const c of customers) {
    const inv = await autoCreate(c, { month: prev });
    if (inv) out.push(inv);
  }
  return out;
}

/** Veranstaltungen, die vorbei und vollständig ausgestempelt sind, je Veranstaltung abrechnen. */
async function runPerEvent() {
  const rows = await db.many(
    `SELECT ord.id AS order_id, c.id, c.name, c.invoice_auto_send
       FROM orders ord JOIN objects o ON o.id = ord.object_id JOIN customers c ON c.id = o.customer_id
      WHERE ord.kind = 'event' AND c.active AND c.invoice_mode = 'per_event'
        AND EXISTS (SELECT 1 FROM planned_shifts p WHERE p.order_id = ord.id)
        AND NOT EXISTS (SELECT 1 FROM planned_shifts p WHERE p.order_id = ord.id AND p.ends_at > now())
        AND NOT EXISTS (SELECT 1 FROM planned_shifts p JOIN shifts s ON s.planned_shift_id = p.id WHERE p.order_id = ord.id AND s.ended_at IS NULL)
        AND EXISTS (SELECT 1 FROM planned_shifts p JOIN shifts s ON s.planned_shift_id = p.id WHERE p.order_id = ord.id)
        AND NOT EXISTS (SELECT 1 FROM invoices i WHERE i.order_id = ord.id AND i.status <> 'cancelled')`);
  const out = [];
  for (const c of rows) {
    const inv = await autoCreate(c, { orderId: c.order_id });
    if (inv) out.push(inv);
  }
  return out;
}

/** Automatische Zahlungserinnerungen für überfällige Rechnungen. */
async function runReminders() {
  const r = await payroll.rules();
  if (!r.reminders_enabled || !r.reminder_max || !mailer.enabled()) return [];
  const due = await db.many(
    `SELECT *, to_char(month, 'YYYY-MM') AS month FROM invoices
      WHERE status = 'open' AND reminder_count < $1
        AND due_date + $2::int <= (now() AT TIME ZONE $3)::date
        AND (last_reminder_at IS NULL OR last_reminder_at < now() - make_interval(days => $2::int))`,
    [r.reminder_max, r.reminder_after_days, config.timezone]);
  const out = [];
  for (const inv of due) {
    try {
      const to = await remind(inv);
      await sysAudit('invoice_reminder', inv.id, { nummer: inv.number, an: to, erinnerung: inv.reminder_count + 1 });
      out.push(inv.id);
    } catch (e) { console.error('[reminder]', inv.number, e.message); }
  }
  return out;
}

/* ---------- DATEV ---------- */

const dq = (s) => `"${String(s ?? '').replace(/"/g, '""')}"`;
const amount = (n) => Number(n).toFixed(2).replace('.', ',');
const ddmm = (d) => { const x = new Intl.DateTimeFormat('de-DE', { timeZone: config.timezone, day: '2-digit', month: '2-digit' }).format(new Date(d)); return x.replace('.', '').replace('.', ''); };
const ymd = (s) => s.replace(/-/g, '');

/**
 * DATEV-Buchungsstapel (EXTF, Format 700/Version 13) für den Rechnungsausgang eines Zeitraums.
 * Je Rechnung eine Buchung Debitor an Erlöskonto (Automatikkonto, ohne BU-Schlüssel);
 * stornierte Rechnungen zusätzlich als Gegenbuchung.
 */
async function datevExport(from, to) {
  const r = await payroll.rules();
  const rows = await db.many(
    `SELECT i.number, i.gross, i.status, i.issued_at, i.created_at, i.cancelled_at, c.id AS customer_id, c.name AS customer_name, c.debitor_no
       FROM invoices i JOIN customers c ON c.id = i.customer_id
      WHERE i.status <> 'draft' AND (COALESCE(i.issued_at, i.created_at) AT TIME ZONE $3)::date BETWEEN $1::date AND $2::date
      ORDER BY COALESCE(i.issued_at, i.created_at), i.number`, [from, to, config.timezone]);
  const stamp = new Date().toISOString().replace(/[-:TZ.]/g, '').slice(0, 17);
  const header = ['"EXTF"', 700, 21, '"Buchungsstapel"', 13, stamp, '', '"SG"', '"StegaGuard"', '""',
    r.datev_consultant_no || '', r.datev_client_no || '', `${from.slice(0, 4)}0101`, 4, ymd(from), ymd(to),
    dq(`Rechnungsausgang ${from} bis ${to}`), '""', 1, 0, 0, '"EUR"', '', '""', '', '', '""', '', '', '""', '""'].join(';');
  const cols = ['Umsatz (ohne Soll/Haben-Kz)', 'Soll/Haben-Kennzeichen', 'WKZ Umsatz', 'Kurs', 'Basis-Umsatz', 'WKZ Basis-Umsatz',
    'Konto', 'Gegenkonto (ohne BU-Schlüssel)', 'BU-Schlüssel', 'Belegdatum', 'Belegfeld 1', 'Belegfeld 2', 'Skonto', 'Buchungstext'];
  const lines = [header, cols.join(';')];
  const deb = (x) => x.debitor_no || r.datev_debitor_start + x.customer_id;
  for (const x of rows) {
    const text = dq(`${x.customer_name}`.slice(0, 60));
    lines.push([amount(x.gross), '"S"', '"EUR"', '', '', '', deb(x), r.datev_revenue_account, '""', ddmm(x.issued_at || x.created_at), dq(x.number), '""', '', text].join(';'));
    if (x.status === 'cancelled' && x.cancelled_at) {
      lines.push([amount(x.gross), '"H"', '"EUR"', '', '', '', deb(x), r.datev_revenue_account, '""', ddmm(x.cancelled_at), dq(x.number), '"Storno"', '', dq(`Storno ${x.customer_name}`.slice(0, 60))].join(';'));
    }
  }
  return { content: `${lines.join('\r\n')}\r\n`, count: rows.length };
}

module.exports = { create, issue, send, remind, runMonthly, runPerEvent, runReminders, datevExport, nextNumber };
