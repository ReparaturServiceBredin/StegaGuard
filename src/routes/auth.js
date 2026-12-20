'use strict';
const express = require('express');
const bcrypt = require('bcryptjs');
const { rateLimit } = require('express-rate-limit');
const db = require('../db');
const config = require('../config');
const { issue, clear, requireAuth } = require('../middleware/auth');
const { HttpError, bad } = require('../services/errors');
const v = require('../services/validate');
const { audit } = require('../services/audit');
const { DEMO_LOGINS } = require('../db/demo-logins');

const router = express.Router();

const loginLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: config.isProd ? 20 : 1000,
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  message: { error: 'Zu viele Anmeldeversuche. Bitte in 15 Minuten erneut versuchen.' },
});

// Dummy-Hash für konstante Antwortzeit bei unbekannten Benutzern
const DUMMY_HASH = bcrypt.hashSync('dummy-password-xyz', 10);

router.get('/public/config', async (req, res) => {
  const c = await db.one('SELECT name FROM company WHERE id = 1');
  res.json({
    companyName: c ? c.name : config.companyName,
    demoMode: config.demoMode,
    demoLogins: config.showDemoLogins ? DEMO_LOGINS : [],
  });
});

router.post('/auth/login', loginLimiter, async (req, res) => {
  const username = v.str(req.body.username, 'Benutzername', { required: true, max: 50 });
  const password = v.str(req.body.password, 'Passwort', { required: true, max: 200 });
  const u = await db.one(
    `SELECT u.*, s.active AS subcontractor_active FROM users u
     LEFT JOIN subcontractors s ON s.id = u.subcontractor_id WHERE lower(u.username) = lower($1)`,
    [username]
  );
  const ok = await bcrypt.compare(password, u ? u.password_hash : DUMMY_HASH);
  if (!u || !ok) throw new HttpError(401, 'Benutzername oder Passwort falsch.');
  if (!u.active || (u.subcontractor_id && u.subcontractor_active === false)) {
    throw new HttpError(403, 'Dieses Konto ist gesperrt. Bitte wenden Sie sich an Ihre Einsatzleitung.');
  }
  await db.query('UPDATE users SET last_login_at = now() WHERE id = $1', [u.id]);
  issue(res, u);
  await audit({ user: u }, 'login', 'user', u.id);
  res.json({ ok: true });
});

router.post('/auth/logout', (req, res) => {
  clear(res);
  res.json({ ok: true });
});

router.get('/me', requireAuth, async (req, res) => {
  const c = await db.one('SELECT name, privacy_text, privacy_version, retention_days, emergency_phone FROM company WHERE id = 1');
  const u = req.user;
  res.json({
    id: u.id,
    username: u.username,
    displayName: u.display_name,
    role: u.role,
    subcontractorId: u.subcontractor_id,
    subcontractorName: u.subcontractor_name,
    personnelNo: u.personnel_no,
    mustChangePassword: u.must_change_password,
    privacyAccepted: !!u.privacy_accepted_at && u.privacy_version === c.privacy_version,
    privacyText: c.privacy_text.replace(/\{LOESCHFRIST\}/g, String(c.retention_days)),
    privacyVersion: c.privacy_version,
    companyName: c.name,
    customerId: u.customer_id,
    customerName: u.customer_name,
    branchId: u.branch_id,
    branchName: u.branch_name,
    hasPin: !!u.has_pin,
    emergencyPhone: c.emergency_phone,
    demoMode: config.demoMode,
  });
});

router.post('/auth/password', requireAuth, async (req, res) => {
  const current = v.str(req.body.currentPassword, 'Aktuelles Passwort', { required: true });
  const next = v.password(req.body.newPassword);
  const row = await db.one('SELECT password_hash FROM users WHERE id = $1', [req.user.id]);
  if (!(await bcrypt.compare(current, row.password_hash))) throw bad('Das aktuelle Passwort ist falsch.');
  if (current === next) throw bad('Das neue Passwort muss sich vom alten unterscheiden.');
  const hash = await bcrypt.hash(next, 12);
  const u = await db.one(
    `UPDATE users SET password_hash = $1, must_change_password = FALSE, token_version = token_version + 1
     WHERE id = $2 RETURNING id, token_version`,
    [hash, req.user.id]
  );
  issue(res, u); // andere Sitzungen werden ungültig, die aktuelle bleibt
  await audit(req, 'password_change', 'user', req.user.id);
  res.json({ ok: true });
});

router.post('/auth/privacy', requireAuth, async (req, res) => {
  const c = await db.one('SELECT privacy_version FROM company WHERE id = 1');
  if (Number(req.body.version) !== c.privacy_version) throw bad('Der Hinweistext wurde zwischenzeitlich geändert. Bitte neu laden.');
  await db.query('UPDATE users SET privacy_accepted_at = now(), privacy_version = $1 WHERE id = $2', [c.privacy_version, req.user.id]);
  await audit(req, 'privacy_accept', 'user', req.user.id, { version: c.privacy_version });
  res.json({ ok: true });
});

module.exports = router;
