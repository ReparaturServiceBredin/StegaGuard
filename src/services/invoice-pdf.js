'use strict';
/** PDFs der Abrechnung: Kundenrechnung und Stundenzettel je Mitarbeiter. */
const PDFDocument = require('pdfkit');
const { toBuffer } = require('./pdf');
const { fmtDate, fmtTime, fmtHours, fmtMoney } = require('./format');

const { BLACK: NAVY, RED: BRAND_RED, drawLogo } = require('./brand');
const GREY = '#5b6573';
const monthName = (m) => new Date(`${m}-15T12:00:00Z`).toLocaleDateString('de-DE', { month: 'long', year: 'numeric', timeZone: 'UTC' });
const qty = (n) => Number(n).toLocaleString('de-DE', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

function letterhead(doc, company) {
  const W = doc.page.width;
  drawLogo(doc, 50, 40, 130, 60);
  doc.moveTo(50, 108).lineTo(W - 50, 108).strokeColor(BRAND_RED).lineWidth(1.5).stroke();
  doc.font('Helvetica-Bold').fontSize(12).fillColor(NAVY).text(company.name || '', 200, 48, { width: W - 250, align: 'right' });
  doc.font('Helvetica').fontSize(8.5).fillColor(GREY).text(company.address || '', 200, doc.y + 2, { width: W - 250, align: 'right' });
}

function footer(doc, company) {
  const W = doc.page.width;
  const y = doc.page.height - 70;
  doc.page.margins.bottom = 0;
  doc.moveTo(50, y).lineTo(W - 50, y).strokeColor('#d6dbe3').lineWidth(0.5).stroke();
  const col = (W - 100) / 3;
  doc.font('Helvetica').fontSize(7.5).fillColor(GREY);
  doc.text(`${company.name || ''}\n${company.address || ''}`, 50, y + 6, { width: col });
  doc.text(`Steuernummer: ${company.tax_number || '–'}\nUSt-IdNr.: ${company.vat_id || '–'}`, 50 + col, y + 6, { width: col });
  doc.text(`${company.bank_name || 'Bank'}\nIBAN: ${company.iban || '–'}\nBIC: ${company.bic || '–'}`, 50 + 2 * col, y + 6, { width: col });
}

/** Kundenrechnung (A4) aus einer gespeicherten Rechnung (Snapshots) oder einem Entwurf. */
function invoicePdf(inv) {
  const doc = new PDFDocument({ size: 'A4', margin: 50, info: { Title: `Rechnung ${inv.number || 'Entwurf'}` } });
  const W = doc.page.width;
  const company = inv.company_snapshot;
  const cust = inv.customer_snapshot;
  letterhead(doc, company);

  // Anschrift
  doc.font('Helvetica').fontSize(7).fillColor(GREY).text(`${company.name || ''} · ${company.address || ''}`, 50, 135, { width: 260 });
  doc.font('Helvetica').fontSize(10.5).fillColor('#1f2a37').text([cust.name, cust.contact_name, ...(cust.address || '').split(/,\s*/)].filter(Boolean).join('\n'), 50, 150, { width: 260 });

  // Rechnungsdaten
  const rx = W - 230;
  const meta = [
    ['Rechnungsnummer', inv.number || 'ENTWURF'],
    ['Rechnungsdatum', inv.status === 'draft' ? '–' : fmtDate(inv.issued_at || inv.created_at || new Date())],
    ['Leistungszeitraum', inv.period_label || monthName(inv.month)],
    ['Fällig am', inv.due_date ? fmtDate(inv.due_date) : '–'],
  ];
  let y = 150;
  for (const [k, val] of meta) {
    doc.font('Helvetica').fontSize(9).fillColor(GREY).text(k, rx, y, { width: 90 });
    doc.font('Helvetica-Bold').fillColor('#1f2a37').text(val, rx + 90, y, { width: 90, align: 'right' });
    y += 15;
  }

  y = 260;
  if (inv.status === 'cancelled' || inv.status === 'draft') {
    doc.save().rotate(-20, { origin: [W / 2, 400] }).font('Helvetica-Bold').fontSize(70).fillColor(inv.status === 'draft' ? '#6b7280' : '#c0392b').opacity(0.18)
      .text(inv.status === 'draft' ? 'ENTWURF' : 'STORNIERT', 0, 360, { width: W, align: 'center' }).restore();
  }
  doc.font('Helvetica-Bold').fontSize(16).fillColor(NAVY).text(`Rechnung ${inv.number || '(Entwurf)'}`, 50, y);
  doc.font('Helvetica').fontSize(10).fillColor('#1f2a37')
    .text(inv.period_label ? `Für die Sicherheitsdienstleistungen „${inv.period_label}“ berechnen wir Ihnen:` : `Für die im ${monthName(inv.month)} erbrachten Sicherheitsdienstleistungen berechnen wir Ihnen:`, 50, doc.y + 6, { width: W - 100 });

  // Tabelle
  y = doc.y + 14;
  const cols = [
    { h: 'Pos.', w: 30, a: 'left' }, { h: 'Leistung', w: 235, a: 'left' }, { h: 'Menge', w: 55, a: 'right' },
    { h: 'Einheit', w: 40, a: 'left' }, { h: 'Einzelpreis', w: 65, a: 'right' }, { h: 'Betrag', w: 70, a: 'right' },
  ];
  const row = (cells, yy, bold, fill) => {
    const h = Math.max(14, doc.font(bold ? 'Helvetica-Bold' : 'Helvetica').fontSize(9).heightOfString(cells[1], { width: cols[1].w - 6 })) + 6;
    if (fill) doc.rect(50, yy - 3, W - 100, h).fill(fill);
    let x = 50;
    cells.forEach((c, i) => {
      doc.font(bold ? 'Helvetica-Bold' : 'Helvetica').fontSize(9).fillColor(fill === NAVY ? '#fff' : '#1f2a37')
        .text(c, x + 3, yy, { width: cols[i].w - 6, align: cols[i].a });
      x += cols[i].w;
    });
    return yy + h;
  };
  y = row(cols.map((c) => c.h), y, true, NAVY);
  inv.lines.forEach((l, i) => {
    if (y > doc.page.height - 200) { footer(doc, company); doc.addPage(); y = 60; }
    y = row([String(i + 1), l.text, qty(l.qty), l.unit, fmtMoney(l.price), fmtMoney(l.amount)], y, false, i % 2 ? '#f1f4f8' : null);
  });
  if (!inv.lines.length) {
    doc.font('Helvetica').fontSize(9).fillColor(GREY).text('Keine abrechenbaren Leistungen im Zeitraum.', 53, y + 2);
    y += 18;
  }
  y += 8;
  const sums = [
    ['Nettobetrag', fmtMoney(inv.net), false],
    [`zzgl. ${qty(inv.vat_rate).replace(',00', '')} % USt.`, fmtMoney(inv.vat), false],
    ['Rechnungsbetrag', fmtMoney(inv.gross), true],
  ];
  for (const [k, val, bold] of sums) {
    if (bold) doc.moveTo(W - 250, y - 3).lineTo(W - 50, y - 3).strokeColor(NAVY).lineWidth(1).stroke();
    doc.font(bold ? 'Helvetica-Bold' : 'Helvetica').fontSize(bold ? 11 : 9.5).fillColor('#1f2a37').text(k, W - 250, y, { width: 120 });
    doc.text(val, W - 130, y, { width: 80, align: 'right' });
    y += bold ? 20 : 15;
  }
  y += 14;
  const pay = inv.status === 'cancelled'
    ? `Diese Rechnung wurde am ${fmtDate(inv.cancelled_at)} storniert${inv.cancel_reason ? ` (Grund: ${inv.cancel_reason})` : ''}.`
    : `Bitte überweisen Sie den Rechnungsbetrag bis zum ${inv.due_date ? fmtDate(inv.due_date) : '–'} unter Angabe der Rechnungsnummer auf das unten genannte Konto.`;
  doc.font('Helvetica').fontSize(9.5).fillColor('#1f2a37').text(pay, 50, y, { width: W - 100 });
  if (inv.confirmation) {
    doc.moveDown(0.6).fontSize(8.5).fillColor(GREY)
      .text(`Die Leistungsnachweise für diesen Zeitraum wurden am ${fmtDate(inv.confirmation.created_at)} von ${inv.confirmation.confirmed_name} digital bestätigt.`, { width: W - 100 });
  }
  doc.moveDown(0.6).fontSize(8.5).fillColor(GREY).text('Die einzelnen Leistungsnachweise (Dienstzeiten, Kontrollgänge, Wachbuch) finden Sie im Kundenportal.', { width: W - 100 });
  footer(doc, company);
  return toBuffer(doc);
}

/** Stundenzettel eines Mitarbeiters für einen Monat (aus payroll()-Zeile). */
function timesheetPdf({ month, row, company, rules }) {
  const doc = new PDFDocument({ size: 'A4', margin: 50, info: { Title: `Stundenzettel ${row.display_name} ${month}` } });
  const W = doc.page.width;
  letterhead(doc, company);
  doc.font('Helvetica-Bold').fontSize(16).fillColor(NAVY).text(`Stundenzettel ${monthName(month)}`, 50, 120);
  doc.font('Helvetica').fontSize(10).fillColor('#1f2a37')
    .text(`${row.display_name}${row.personnel_no ? ` · Personalnr. ${row.personnel_no}` : ''}${row.bewacher_id ? ` · Bewacher-ID ${row.bewacher_id}` : ''}`, 50, doc.y + 4);
  doc.fontSize(8.5).fillColor(GREY)
    .text(`Nachtzeit ${rules.night_start}–${rules.night_end} Uhr · Feiertage ${rules.holiday_state} · Zeiten laut Check-in/Check-out per QR-Code und GPS`, 50, doc.y + 2);

  const cols = [
    { h: 'Datum', w: 60 }, { h: 'Objekt', w: 140 }, { h: 'Beginn', w: 45 }, { h: 'Ende', w: 45 },
    { h: 'Std.', w: 45, a: 'right' }, { h: 'Nacht', w: 45, a: 'right' }, { h: 'Sonntag', w: 50, a: 'right' }, { h: 'Feiertag', w: 65, a: 'right' },
  ];
  let y = doc.y + 14;
  const head = () => {
    doc.rect(50, y - 3, W - 100, 16).fill(NAVY);
    let x = 50;
    cols.forEach((c) => { doc.font('Helvetica-Bold').fontSize(8.5).fillColor('#fff').text(c.h, x + 3, y, { width: c.w - 6, align: c.a || 'left' }); x += c.w; });
    y += 17;
  };
  head();
  row.lines.forEach((l, i) => {
    if (y > doc.page.height - 170) { doc.addPage(); y = 60; head(); }
    if (i % 2) doc.rect(50, y - 3, W - 100, 15).fill('#f1f4f8');
    const cells = [fmtDate(l.started_at), l.object_name + (l.corrected ? ' (korr.)' : ''), fmtTime(l.started_at), fmtTime(l.ended_at),
      fmtHours(l.total), fmtHours(l.night), fmtHours(l.sunday), l.holiday ? `${fmtHours(l.holiday)}` : ''];
    let x = 50;
    cells.forEach((c, k) => { doc.font('Helvetica').fontSize(8.5).fillColor('#1f2a37').text(c, x + 3, y, { width: cols[k].w - 6, align: cols[k].a || 'left', lineBreak: false, ellipsis: true }); x += cols[k].w; });
    y += 15;
  });
  if (!row.lines.length) { doc.font('Helvetica').fontSize(9).fillColor(GREY).text('Keine Dienste im Monat.', 53, y); y += 16; }
  y += 6;
  doc.moveTo(50, y).lineTo(W - 50, y).strokeColor(NAVY).lineWidth(1).stroke();
  y += 6;
  doc.font('Helvetica-Bold').fontSize(9).fillColor('#1f2a37');
  doc.text(`Summe: ${row.shifts} Dienste`, 53, y, { width: 280 });
  let x = 50 + cols.slice(0, 4).reduce((s, c) => s + c.w, 0);
  [row.total, row.night, row.sunday, row.holiday].forEach((n, k) => { doc.text(fmtHours(n), x + 3, y, { width: cols[4 + k].w - 6, align: 'right' }); x += cols[4 + k].w; });
  y += 26;

  if (row.hourly_wage != null) {
    const lines = [
      [`Grundlohn ${fmtHours(row.total)} Std. × ${fmtMoney(row.hourly_wage)}`, row.base],
      [`Nachtzuschlag ${qty(rules.night_pct).replace(',00', '')} % auf ${fmtHours(row.night)} Std.`, row.sur_night],
      [`Sonntagszuschlag ${qty(rules.sunday_pct).replace(',00', '')} % auf ${fmtHours(row.sunday)} Std.`, row.sur_sunday],
      [`Feiertagszuschlag ${qty(rules.holiday_pct).replace(',00', '')} % auf ${fmtHours(row.holiday)} Std.`, row.sur_holiday],
    ];
    doc.font('Helvetica-Bold').fontSize(10).fillColor(NAVY).text('Lohnvorschau (brutto)', 50, y);
    y = doc.y + 4;
    for (const [k, val] of lines) {
      doc.font('Helvetica').fontSize(9).fillColor('#1f2a37').text(k, 50, y, { width: 330 });
      doc.text(fmtMoney(val), 380, y, { width: W - 430, align: 'right' });
      y += 14;
    }
    doc.font('Helvetica-Bold').text('Summe brutto', 50, y + 2, { width: 330 });
    doc.text(fmtMoney(row.gross), 380, y + 2, { width: W - 430, align: 'right' });
    y += 22;
    doc.font('Helvetica').fontSize(7.5).fillColor(GREY)
      .text('Vorschau zur Weitergabe an das Lohnbüro. Maßgeblich sind Tarifvertrag, Arbeitsvertrag und die Lohnabrechnung (steuer-/SV-freie Zuschläge nach § 3b EStG werden dort ermittelt).', 50, y, { width: W - 100 });
    y = doc.y + 10;
  }
  y = Math.max(y + 30, doc.page.height - 150);
  doc.moveTo(50, y).lineTo(250, y).strokeColor('#9aa4b2').lineWidth(0.5).stroke();
  doc.moveTo(W - 250, y).lineTo(W - 50, y).stroke();
  doc.font('Helvetica').fontSize(8).fillColor(GREY).text('Datum, Unterschrift Mitarbeiter', 50, y + 4, { width: 200 });
  doc.text('Datum, Unterschrift Arbeitgeber', W - 250, y + 4, { width: 200 });
  return toBuffer(doc);
}

module.exports = { invoicePdf, timesheetPdf, monthName };
