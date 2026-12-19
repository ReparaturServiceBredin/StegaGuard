'use strict';
/**
 * Erststart ohne Demo-Daten: legt Firmendatensatz und Superadmin aus
 * ADMIN_USERNAME / ADMIN_PASSWORD an, falls noch keine Firma existiert.
 */
const bcrypt = require('bcryptjs');
const db = require('./index');
const config = require('../config');
const { PRIVACY_TEXT } = require('./defaults');

async function bootstrap({ log = console.log } = {}) {
  const c = await db.one('SELECT id FROM company WHERE id = 1');
  if (c) return false;
  const username = process.env.ADMIN_USERNAME || 'admin';
  let password = process.env.ADMIN_PASSWORD;
  let generated = false;
  if (!password) {
    password = config.randomToken(12);
    generated = true;
  }
  const hash = await bcrypt.hash(password, 12);
  await db.tx(async (t) => {
    await t.query('INSERT INTO company(id, name, privacy_text) VALUES (1, $1, $2)', [config.companyName, PRIVACY_TEXT]);
    await t.query(
      `INSERT INTO users(username, password_hash, display_name, role, must_change_password)
       VALUES ($1, $2, 'Inhaber', 'superadmin', TRUE)`,
      [username, hash]
    );
  });
  log(`Superadmin angelegt: ${username}` + (generated ? ` / Einmal-Passwort: ${password} (bitte sofort ändern!)` : ''));
  return true;
}

module.exports = { bootstrap };
