'use strict';
/** Firmenfarben und Logo (Stega Sicherheit: Schwarz, Rot, Weiß) für PDFs. */
const fs = require('fs');
const path = require('path');

const BLACK = '#231f20';
const RED = '#ed1c24';
const LOGO = process.env.BRAND_LOGO || path.join(__dirname, '..', '..', 'public', 'brand', 'logo.png');
let logoBuf = null;
try { logoBuf = fs.readFileSync(LOGO); } catch { logoBuf = null; }

/** Logo in ein Rechteck einpassen; ohne Logodatei ein Platzhalter. */
function drawLogo(doc, x, y, w, h) {
  if (logoBuf) {
    doc.image(logoBuf, x, y, { fit: [w, h], align: 'left', valign: 'center' });
    return;
  }
  doc.save().lineWidth(1).dash(3, { space: 3 }).strokeColor('#9aa4b2').rect(x, y, w, h).stroke().restore();
  doc.fillColor('#9aa4b2').font('Helvetica').fontSize(8).text('LOGO', x, y + h / 2 - 4, { width: w, align: 'center' });
}

module.exports = { BLACK, RED, drawLogo };
