'use strict';
const PDFDocument = require('pdfkit');
const qr = require('./qr');
const { fmtDateTime } = require('./format');

/** Sammelt ein PDFKit-Dokument in einen Buffer. */
function toBuffer(doc) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    doc.on('data', (c) => chunks.push(c));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);
    doc.end();
  });
}

/**
 * Druckfertige QR-Aushänge (A4, ein Code pro Seite).
 * items: [{ title, subtitle, address, token, kind: 'Objekt'|'Kontrollpunkt' }]
 */
async function qrSheets(items, companyName) {
  const doc = new PDFDocument({ size: 'A4', margin: 50, info: { Title: 'StegaGuard QR-Codes', Author: companyName } });
  const W = doc.page.width;
  let first = true;
  for (const it of items) {
    if (!first) doc.addPage();
    first = false;
    // Logo-Platzhalter
    doc.save().lineWidth(1).dash(4, { space: 3 }).strokeColor('#9aa4b2').rect(50, 50, 140, 60).stroke().restore();
    doc.fillColor('#9aa4b2').fontSize(9).text('LOGO', 50, 75, { width: 140, align: 'center' });
    doc.fillColor('#0f2742').fontSize(12).font('Helvetica-Bold').text(companyName, 210, 62, { width: W - 260, align: 'right' });
    doc.font('Helvetica').fontSize(9).fillColor('#5b6573').text('Wachdienst-Kontrollsystem StegaGuard', 210, 80, { width: W - 260, align: 'right' });

    doc.moveTo(50, 130).lineTo(W - 50, 130).strokeColor('#0f2742').lineWidth(2).stroke();

    doc.fillColor('#c0392b').font('Helvetica-Bold').fontSize(13).text(it.kind === 'Kontrollpunkt' ? 'KONTROLLPUNKT' : 'DIENSTBEGINN / DIENSTENDE', 50, 150, { width: W - 100, align: 'center' });
    doc.fillColor('#0f2742').fontSize(26).text(it.title, 50, 175, { width: W - 100, align: 'center' });
    let y = doc.y + 4;
    if (it.subtitle) {
      doc.font('Helvetica').fontSize(16).fillColor('#33475b').text(it.subtitle, 50, y, { width: W - 100, align: 'center' });
      y = doc.y;
    }
    if (it.address) {
      doc.font('Helvetica').fontSize(11).fillColor('#5b6573').text(it.address, 50, y + 4, { width: W - 100, align: 'center' });
      y = doc.y;
    }
    const size = 300;
    const png = await qr.pngBuffer(it.token, 900);
    doc.image(png, (W - size) / 2, y + 25, { width: size, height: size });
    y = y + 25 + size + 20;
    doc.font('Helvetica-Bold').fontSize(13).fillColor('#0f2742').text('So geht\'s:', 70, y);
    doc.font('Helvetica').fontSize(11).fillColor('#33475b').list(
      [
        'StegaGuard-App auf dem Diensthandy öffnen und anmelden.',
        it.kind === 'Kontrollpunkt' ? '"Kontrollscan" antippen.' : '"Dienst beginnen" bzw. "Dienst beenden" antippen.',
        'Standortfreigabe erlauben und diesen QR-Code scannen.',
      ],
      85, doc.y + 6, { bulletRadius: 2, paragraphGap: 4 }
    );
    doc.page.margins.bottom = 0;
    doc.fontSize(8).fillColor('#9aa4b2').text(
      `Code erzeugt: ${fmtDateTime(it.generatedAt)}  ·  Bei Beschädigung oder Verlust bitte sofort der Einsatzleitung melden – der Code wird dann gesperrt.`,
      50, doc.page.height - 70, { width: W - 100, align: 'center' }
    );
  }
  if (first) doc.text('Keine QR-Codes vorhanden.');
  return toBuffer(doc);
}

/**
 * Einfache Tabellen-PDF (Querformat) für Protokolle und Auswertungen.
 * columns: [{ header, key, width, align }]
 */
function tablePdf({ title, subtitle, columns, rows, footer, companyName }) {
  const doc = new PDFDocument({ size: 'A4', layout: 'landscape', margin: 36, bufferPages: true, info: { Title: title, Author: companyName } });
  const left = 36;
  const usable = doc.page.width - 72;
  const totalW = columns.reduce((s, c) => s + (c.width || 1), 0);
  const widths = columns.map((c) => ((c.width || 1) / totalW) * usable);

  const header = () => {
    doc.font('Helvetica-Bold').fontSize(15).fillColor('#0f2742').text(title, left, 36);
    doc.font('Helvetica').fontSize(9).fillColor('#5b6573').text(`${companyName}  ·  ${subtitle || ''}  ·  erstellt ${fmtDateTime(new Date())}`, left, doc.y + 2);
    doc.moveDown(0.6);
    tableHead();
  };
  const tableHead = () => {
    const y = doc.y;
    doc.rect(left, y - 2, usable, 16).fill('#0f2742');
    let x = left;
    doc.font('Helvetica-Bold').fontSize(8).fillColor('#ffffff');
    columns.forEach((c, i) => {
      doc.text(c.header, x + 3, y + 2, { width: widths[i] - 6, align: c.align || 'left', lineBreak: false, ellipsis: true });
      x += widths[i];
    });
    doc.y = y + 18;
  };
  header();
  doc.font('Helvetica').fontSize(8);
  rows.forEach((r, idx) => {
    const cells = columns.map((c) => (r[c.key] == null ? '' : String(r[c.key])));
    const heights = cells.map((txt, i) => doc.heightOfString(txt, { width: widths[i] - 6 }));
    const h = Math.max(12, ...heights) + 4;
    if (doc.y + h > doc.page.height - 50) {
      doc.addPage();
      header();
      doc.font('Helvetica').fontSize(8);
    }
    const y = doc.y;
    if (idx % 2 === 1) doc.rect(left, y - 1, usable, h).fill('#f1f4f8');
    let x = left;
    columns.forEach((c, i) => {
      doc.fillColor(r._color && c.colorize ? r._color : '#1f2a37').text(cells[i], x + 3, y + 1, { width: widths[i] - 6, align: c.align || 'left' });
      x += widths[i];
    });
    doc.y = y + h;
  });
  if (!rows.length) doc.fillColor('#5b6573').text('Keine Einträge im gewählten Zeitraum.', left, doc.y + 6);
  if (footer) {
    if (doc.y + 30 > doc.page.height - 50) doc.addPage();
    doc.moveDown(0.8).font('Helvetica-Bold').fontSize(10).fillColor('#0f2742').text(footer, left, doc.y, { width: usable, align: 'right' });
  }
  const range = doc.bufferedPageRange();
  for (let i = range.start; i < range.start + range.count; i++) {
    doc.switchToPage(i);
    doc.page.margins.bottom = 0;
    doc.font('Helvetica').fontSize(7).fillColor('#9aa4b2').text(`Seite ${i + 1} von ${range.count}  ·  StegaGuard`, left, doc.page.height - 30, { width: usable, align: 'center', lineBreak: false });
  }
  return toBuffer(doc);
}

module.exports = { qrSheets, tablePdf, toBuffer };
