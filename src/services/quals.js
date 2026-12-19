'use strict';
/**
 * Qualifikationen nach §34a GewO und objektbezogene Pflichtnachweise.
 * Grundvoraussetzung: gültige Unterrichtung oder Sachkundeprüfung (Typen mit is_basic),
 * sofern in den Einstellungen aktiviert. Dazu die Pflicht-Qualifikationen des Objekts.
 */
const db = require('../db');
const config = require('../config');

const ymd = (d) => new Intl.DateTimeFormat('sv-SE', { timeZone: config.timezone }).format(new Date(d));
const deDate = (s) => String(s).slice(0, 10).split('-').reverse().join('.');

/** Status einer Qualifikation zu einem Stichtag (YYYY-MM-DD): valid | soon | expired */
function qualStatus(validUntil, day, soonDays = 30) {
  if (!validUntil) return 'valid';
  const u = typeof validUntil === 'string' ? validUntil.slice(0, 10) : ymd(validUntil);
  if (u < day) return 'expired';
  const soon = new Date(`${day}T12:00:00Z`);
  soon.setUTCDate(soon.getUTCDate() + soonDays);
  return u <= soon.toISOString().slice(0, 10) ? 'soon' : 'valid';
}

/**
 * Lädt die Prüfgrundlage für mehrere Mitarbeiter/Objekte auf einmal.
 * Liefert eine Funktion issues(userId, objectId, at) -> [Meldungen].
 */
async function loader(q, userIds, objectIds) {
  const run = (sql, p) => (q.query ? q.query(sql, p).then((r) => r.rows) : db.many(sql, p));
  const company = (await run('SELECT require_basic_qualification FROM company WHERE id = 1', []))[0] || { require_basic_qualification: true };
  const quals = userIds.length ? await run(
    `SELECT eq.user_id, eq.type_id, to_char(eq.valid_until, 'YYYY-MM-DD') AS valid_until, t.name, t.is_basic
       FROM employee_qualifications eq JOIN qualification_types t ON t.id = eq.type_id
      WHERE eq.user_id = ANY($1::int[])`, [userIds]) : [];
  const required = objectIds.length ? await run(
    `SELECT r.object_id, r.type_id, t.name FROM object_required_qualifications r JOIN qualification_types t ON t.id = r.type_id
      WHERE r.object_id = ANY($1::int[]) AND t.active`, [objectIds]) : [];
  const byUser = new Map();
  for (const x of quals) {
    if (!byUser.has(x.user_id)) byUser.set(x.user_id, []);
    byUser.get(x.user_id).push(x);
  }
  return (userId, objectId, at) => {
    const day = ymd(at || new Date());
    const mine = byUser.get(userId) || [];
    const valid = (x) => !x.valid_until || x.valid_until >= day;
    const out = [];
    if (company.require_basic_qualification) {
      const basics = mine.filter((x) => x.is_basic);
      if (!basics.some(valid)) {
        out.push(basics.length
          ? `Nachweis §34a GewO (${basics.map((x) => x.name).join(', ')}) ist am ${deDate(basics[0].valid_until)} abgelaufen.`
          : 'Kein Nachweis nach §34a GewO (Unterrichtung oder Sachkundeprüfung) hinterlegt.');
      }
    }
    for (const r of required.filter((x) => x.object_id === objectId)) {
      const has = mine.find((x) => x.type_id === r.type_id);
      if (!has) out.push(`Pflicht-Qualifikation „${r.name}“ fehlt.`);
      else if (!valid(has)) out.push(`Pflicht-Qualifikation „${r.name}“ ist am ${deDate(has.valid_until)} abgelaufen.`);
    }
    return out;
  };
}

async function issuesFor(q, userId, objectId, at) {
  const check = await loader(q, [userId], [objectId]);
  return check(userId, objectId, at);
}

module.exports = { loader, issuesFor, qualStatus, ymd, deDate };
