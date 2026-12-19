'use strict';
const db = require('../db');

/** Schreibt einen Audit-Eintrag. client optional (für Transaktionen). */
async function audit(req, action, entity, entityId, details, client) {
  const u = req && req.user;
  const q = client || db;
  await q.query(
    'INSERT INTO audit_log(user_id, username, action, entity, entity_id, details) VALUES ($1,$2,$3,$4,$5,$6)',
    [u ? u.id : null, u ? u.username : null, action, entity || null, entityId == null ? null : String(entityId), details ? JSON.stringify(details) : null]
  );
}

/** Entfernt sensible Felder vor dem Protokollieren. */
function clean(obj) {
  if (!obj) return obj;
  const { password, password_hash, ...rest } = obj;
  return rest;
}

module.exports = { audit, clean };
