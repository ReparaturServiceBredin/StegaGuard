'use strict';
/**
 * QR-Tokens: zufällige 144-Bit-ID + HMAC-Signatur (gekürzt).
 * Format: "<typ>.<zufall>.<signatur>"  typ: o = Objekt, c = Kontrollpunkt
 * Der QR-Code enthält die URL  <PUBLIC_URL>/s/<token>, damit auch eine normale
 * Kamera-App direkt auf die Scan-Seite führt.
 */
const crypto = require('crypto');
const QRCode = require('qrcode');
const config = require('../config');

function sign(body) {
  return crypto.createHmac('sha256', config.qrSecret).update(body).digest('base64url').slice(0, 16);
}

function createToken(kind) {
  const body = `${kind}.${crypto.randomBytes(18).toString('base64url')}`;
  return `${body}.${sign(body)}`;
}

/** Extrahiert und prüft ein Token aus Rohtext (Token oder URL). Gibt {kind, token} oder null zurück. */
function parseToken(raw) {
  if (typeof raw !== 'string') return null;
  let s = raw.trim();
  const m = s.match(/\/s\/([A-Za-z0-9_.-]+)\/?$/);
  if (m) s = m[1];
  const parts = s.split('.');
  if (parts.length !== 3 || !['o', 'c'].includes(parts[0])) return null;
  const body = `${parts[0]}.${parts[1]}`;
  const expected = sign(body);
  const a = Buffer.from(parts[2]);
  const b = Buffer.from(expected);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
  return { kind: parts[0], token: s };
}

function tokenUrl(token) {
  return `${config.publicUrl}/s/${token}`;
}

function pngBuffer(token, width = 600) {
  return QRCode.toBuffer(tokenUrl(token), { errorCorrectionLevel: 'M', margin: 2, width });
}

function svgString(token) {
  return QRCode.toString(tokenUrl(token), { type: 'svg', errorCorrectionLevel: 'M', margin: 2 });
}

module.exports = { createToken, parseToken, tokenUrl, pngBuffer, svgString };
