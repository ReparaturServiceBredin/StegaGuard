'use strict';
/**
 * E-Mail-Versand (Leistungsnachweise an Kunden).
 * Ohne SMTP_HOST ist der Versand abgeschaltet – Berichte bleiben im Kundenportal und als PDF abrufbar.
 * SMTP_HOST=json schreibt Mails nur intern (für Tests/Demo), ohne etwas zu versenden.
 */
const nodemailer = require('nodemailer');
const config = require('../config');

let transport = null;
let sentLog = []; // nur für SMTP_HOST=json (Tests)

function enabled() {
  return !!config.smtp.host;
}

function getTransport() {
  if (transport) return transport;
  if (config.smtp.host === 'json') {
    transport = nodemailer.createTransport({ jsonTransport: true });
  } else {
    transport = nodemailer.createTransport({
      host: config.smtp.host,
      port: config.smtp.port,
      secure: config.smtp.secure,
      auth: config.smtp.user ? { user: config.smtp.user, pass: config.smtp.pass } : undefined,
      connectionTimeout: 15000,
      greetingTimeout: 15000,
      socketTimeout: 30000,
    });
  }
  return transport;
}

/** Versendet eine Mail. Liefert { sent: true } oder { sent: false, reason }. */
async function send({ to, subject, text, attachments = [] }) {
  if (!enabled()) return { sent: false, reason: 'E-Mail-Versand ist nicht eingerichtet (SMTP fehlt).' };
  if (!to) return { sent: false, reason: 'Beim Kunden ist keine E-Mail-Adresse für Berichte hinterlegt.' };
  const from = config.smtp.from || config.smtp.user || `stegaguard@${config.domain}`;
  const info = await getTransport().sendMail({ from, to, subject, text, attachments });
  if (config.smtp.host === 'json') sentLog.push({ to, subject, attachments: attachments.map((a) => a.filename), info });
  return { sent: true };
}

module.exports = { send, enabled, get sentLog() { return sentLog; }, clearLog() { sentLog = []; } };
