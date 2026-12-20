'use strict';
/**
 * Gemeinsame Filter für Protokoll, Auswertung und Export.
 * Erwartet Aliase: s = shifts, o = objects, u = users.
 */
const v = require('./validate');
const config = require('../config');

function dateStr(x, name) {
  if (!x) return null;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(x))) throw Object.assign(new Error(`${name}: Datum im Format JJJJ-MM-TT erwartet.`), { status: 400 });
  return String(x);
}

function localISODate(d) {
  return new Intl.DateTimeFormat('sv-SE', { timeZone: config.timezone }).format(d);
}

function shiftFilter(user, q, params = []) {
  const conds = [];
  const from = dateStr(q.from, 'Von') || localISODate(new Date(Date.now() - 13 * 86400000));
  const to = dateStr(q.to, 'Bis') || localISODate(new Date());
  params.push(config.timezone);
  const tz = `$${params.length}`;
  params.push(from);
  conds.push(`s.started_at >= ($${params.length}::date)::timestamp AT TIME ZONE ${tz}`);
  params.push(to);
  conds.push(`s.started_at < (($${params.length}::date + 1)::timestamp) AT TIME ZONE ${tz}`);

  if (user.role === 'sub_admin') {
    params.push(user.subcontractor_id);
    conds.push(`s.subcontractor_id = $${params.length}`);
  } else if (user.role === 'branch_admin') {
    params.push(user.branch_id);
    conds.push(`(o.branch_id = $${params.length} OR (u.branch_id = $${params.length} AND u.subcontractor_id IS NULL))`);
  } else if (user.role === 'customer') {
    params.push(user.customer_id);
    conds.push(`o.customer_id = $${params.length}`);
  } else if (user.role === 'employee') {
    params.push(user.id);
    conds.push(`s.user_id = $${params.length}`);
  }
  const add = (val, sql) => {
    if (val == null) return;
    params.push(val);
    conds.push(sql.replace('?', `$${params.length}`));
  };
  add(v.int(q.branch_id, 'Filiale', { min: 1 }), 'o.branch_id = ?');
  add(v.int(q.object_id, 'Objekt', { min: 1 }), 's.object_id = ?');
  add(v.int(q.user_id, 'Mitarbeiter', { min: 1 }), 's.user_id = ?');
  if (q.subcontractor_id === 'none') conds.push('s.subcontractor_id IS NULL');
  else add(v.int(q.subcontractor_id, 'Subunternehmer', { min: 1 }), 's.subcontractor_id = ?');
  return { where: conds.join(' AND '), params, from, to };
}

module.exports = { shiftFilter, localISODate };
