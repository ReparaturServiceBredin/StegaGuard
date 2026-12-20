'use strict';
const jwt = require('jsonwebtoken');
const config = require('../config');
const db = require('../db');
const { HttpError } = require('../services/errors');

const COOKIE = 'sg_session';

function issue(res, user) {
  const token = jwt.sign({ sub: user.id, tv: user.token_version }, config.jwtSecret, {
    expiresIn: `${config.sessionHours}h`,
  });
  res.cookie(COOKIE, token, {
    httpOnly: true,
    sameSite: 'lax',
    secure: config.cookieSecure,
    maxAge: config.sessionHours * 3600 * 1000,
    path: '/',
  });
}

function clear(res) {
  res.clearCookie(COOKIE, { path: '/', httpOnly: true, sameSite: 'lax', secure: config.cookieSecure });
}

const USER_COLUMNS = `u.id, u.username, u.display_name, u.role, u.subcontractor_id, u.active, u.token_version,
  u.must_change_password, u.privacy_accepted_at, u.privacy_version, u.personnel_no, s.name AS subcontractor_name, s.active AS subcontractor_active,
  u.customer_id, cu.name AS customer_name, cu.active AS customer_active,
  u.branch_id, (SELECT name FROM branches WHERE id = u.branch_id) AS branch_name, (u.pin_hash IS NOT NULL) AS has_pin`;

async function loadUser(id) {
  return db.one(`SELECT ${USER_COLUMNS} FROM users u LEFT JOIN subcontractors s ON s.id = u.subcontractor_id
    LEFT JOIN customers cu ON cu.id = u.customer_id WHERE u.id = $1`, [id]);
}

/** Lädt req.user aus dem Cookie (falls gültig). Erneuert das Cookie gleitend. */
async function attachUser(req, res, next) {
  const token = req.cookies && req.cookies[COOKIE];
  if (!token) return next();
  let payload;
  try {
    payload = jwt.verify(token, config.jwtSecret);
  } catch {
    clear(res);
    return next();
  }
  const user = await loadUser(payload.sub);
  if (!user || !user.active || user.token_version !== payload.tv || (user.subcontractor_id && user.subcontractor_active === false) ||
      (user.customer_id && user.customer_active === false)) {
    clear(res);
    return next();
  }
  req.user = user;
  // Gleitende Sitzung: nach 30 Minuten neues Cookie ausstellen
  if (Date.now() / 1000 - payload.iat > 1800) issue(res, user);
  next();
}

function requireAuth(req, res, next) {
  if (!req.user) return next(new HttpError(401, 'Bitte anmelden.'));
  next();
}

function requireRole(...roles) {
  return (req, res, next) => {
    if (!req.user) return next(new HttpError(401, 'Bitte anmelden.'));
    if (!roles.includes(req.user.role)) return next(new HttpError(403, 'Keine Berechtigung.'));
    next();
  };
}

/** Einfacher CSRF-Schutz: schreibende API-Aufrufe brauchen einen eigenen Header (nur per fetch setzbar). */
function csrfGuard(req, res, next) {
  if (['GET', 'HEAD', 'OPTIONS'].includes(req.method)) return next();
  if (req.get('X-Requested-With') !== 'StegaGuard') return next(new HttpError(403, 'Ungültige Anfrage (CSRF-Schutz).'));
  next();
}

module.exports = { issue, clear, attachUser, requireAuth, requireRole, csrfGuard, loadUser, COOKIE };
