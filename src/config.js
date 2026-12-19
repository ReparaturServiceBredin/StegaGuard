'use strict';
const crypto = require('crypto');

function bool(v, def = false) {
  if (v === undefined || v === '') return def;
  return ['1', 'true', 'yes', 'on', 'ja'].includes(String(v).toLowerCase());
}

const env = process.env;
const isProd = env.NODE_ENV === 'production';

let jwtSecret = env.JWT_SECRET;
let qrSecret = env.QR_SECRET;
if (!jwtSecret || !qrSecret) {
  if (isProd) {
    throw new Error('JWT_SECRET und QR_SECRET müssen in Produktion gesetzt sein (siehe .env.example).');
  }
  // Nur Entwicklung/Test: stabile, aber unsichere Defaults
  jwtSecret = jwtSecret || 'dev-jwt-secret-bitte-aendern';
  qrSecret = qrSecret || 'dev-qr-secret-bitte-aendern';
}

const domain = env.APP_DOMAIN || 'localhost';

module.exports = {
  isProd,
  port: parseInt(env.PORT || '3000', 10),
  databaseUrl: env.DATABASE_URL || 'postgres://stega:stega@localhost:5432/stegaguard',
  domain,
  publicUrl: (env.PUBLIC_URL || (domain === 'localhost' ? 'http://localhost:3000' : `https://${domain}`)).replace(/\/$/, ''),
  jwtSecret,
  qrSecret,
  sessionHours: parseInt(env.SESSION_HOURS || '12', 10),
  cookieSecure: bool(env.COOKIE_SECURE, isProd),
  demoMode: bool(env.DEMO_MODE, false),
  showDemoLogins: bool(env.SHOW_DEMO_LOGINS, bool(env.DEMO_MODE, false)),
  timezone: env.TZ_DISPLAY || 'Europe/Berlin',
  companyName: env.COMPANY_NAME || 'Stega Sicherheitsdienst',
  trustProxy: bool(env.TRUST_PROXY, isProd),
  jobsEnabled: bool(env.JOBS_ENABLED, true),
  // E-Mail-Versand der Leistungsnachweise (optional). Ohne SMTP_HOST wird nichts versendet.
  smtp: {
    host: env.SMTP_HOST || '',
    port: parseInt(env.SMTP_PORT || '587', 10),
    secure: bool(env.SMTP_SECURE, env.SMTP_PORT === '465'),
    user: env.SMTP_USER || '',
    pass: env.SMTP_PASS || '',
    from: env.SMTP_FROM || '',
  },
  randomToken(bytes = 18) {
    return crypto.randomBytes(bytes).toString('base64url');
  },
};
