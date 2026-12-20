'use strict';
/** Personal: Qualifikationen nach §34a GewO, Bewacher-ID, Stundenlöhne. */
const express = require('express');
const db = require('../db');
const v = require('../services/validate');
const { requireRole } = require('../middleware/auth');
const { bad, notFound, conflict } = require('../services/errors');
const { audit } = require('../services/audit');
const { userScope } = require('../services/scope');
const quals = require('../services/quals');

const router = express.Router();
const SUPER = requireRole('superadmin');
const ADMIN = requireRole('superadmin', 'sub_admin', 'branch_admin');
const idParam = (req) => v.int(req.params.id, 'ID', { required: true, min: 1 });
const today = () => quals.ymd(new Date());

/* ---------------- Qualifikationsarten ---------------- */

router.get('/qualification-types', ADMIN, async (req, res) => {
  res.json(await db.many(`SELECT t.*, (SELECT count(*)::int FROM employee_qualifications e WHERE e.type_id = t.id) AS holders,
      (SELECT count(*)::int FROM object_required_qualifications r WHERE r.type_id = t.id) AS objects
    FROM qualification_types t ORDER BY t.sort, t.name`));
});

function typeInput(b) {
  return [
    v.str(b.name, 'Bezeichnung', { required: true, max: 120 }),
    v.int(b.validity_months, 'Gültigkeit (Monate)', { min: 1, max: 240 }),
    v.bool(b.is_basic, false),
    v.bool(b.active, true),
    v.int(b.sort, 'Reihenfolge', { min: 0, max: 999 }) || 0,
  ];
}

router.post('/qualification-types', SUPER, async (req, res) => {
  const p = typeInput(req.body);
  const row = await db.one('INSERT INTO qualification_types(name, validity_months, is_basic, active, sort) VALUES ($1,$2,$3,$4,$5) ON CONFLICT (name) DO NOTHING RETURNING *', p);
  if (!row) throw conflict('Eine Qualifikation mit diesem Namen gibt es bereits.');
  await audit(req, 'create', 'qualification_type', row.id, row);
  res.status(201).json(row);
});

router.put('/qualification-types/:id', SUPER, async (req, res) => {
  const id = idParam(req);
  const p = typeInput(req.body);
  const dup = await db.one('SELECT id FROM qualification_types WHERE name = $1 AND id <> $2', [p[0], id]);
  if (dup) throw conflict('Eine Qualifikation mit diesem Namen gibt es bereits.');
  const row = await db.one('UPDATE qualification_types SET name=$1, validity_months=$2, is_basic=$3, active=$4, sort=$5 WHERE id=$6 RETURNING *', [...p, id]);
  if (!row) throw notFound();
  await audit(req, 'update', 'qualification_type', id, row);
  res.json(row);
});

router.delete('/qualification-types/:id', SUPER, async (req, res) => {
  const id = idParam(req);
  const used = await db.one('SELECT (SELECT count(*) FROM employee_qualifications WHERE type_id = $1)::int AS n', [id]);
  if (used.n) throw bad(`Diese Qualifikation ist bei ${used.n} Mitarbeitern hinterlegt. Bitte stattdessen deaktivieren.`);
  const row = await db.one('DELETE FROM qualification_types WHERE id = $1 RETURNING id, name', [id]);
  if (!row) throw notFound();
  await audit(req, 'delete', 'qualification_type', id, row);
  res.json({ ok: true });
});

/* ---------------- Personalübersicht ---------------- */

async function staffRows(user, userId = null) {
  const params = [];
  let where = `u.role = 'employee' AND ${userScope(user, params, 'u')}`;
  if (userId) { params.push(userId); where += ` AND u.id = $${params.length}`; }
  const users = await db.many(
    `SELECT u.id, u.username, u.display_name, u.personnel_no, u.phone, u.active, u.bewacher_id, u.subcontractor_id,
            ${user.role === 'superadmin' ? 'u.hourly_wage' : 'NULL AS hourly_wage'}, s.name AS subcontractor_name
       FROM users u LEFT JOIN subcontractors s ON s.id = u.subcontractor_id
      WHERE ${where} ORDER BY s.name NULLS FIRST, u.display_name`, params);
  const ids = users.map((u) => u.id);
  const list = ids.length ? await db.many(
    `SELECT e.id, e.user_id, e.type_id, t.name, t.is_basic, t.validity_months, e.document_no,
            to_char(e.valid_from, 'YYYY-MM-DD') AS valid_from, to_char(e.valid_until, 'YYYY-MM-DD') AS valid_until
       FROM employee_qualifications e JOIN qualification_types t ON t.id = e.type_id
      WHERE e.user_id = ANY($1::int[]) ORDER BY t.sort, t.name`, [ids]) : [];
  const day = today();
  const c = (await db.one('SELECT require_basic_qualification FROM company WHERE id = 1')) || { require_basic_qualification: true };
  return users.map((u) => {
    const q = list.filter((x) => x.user_id === u.id).map((x) => ({ ...x, status: quals.qualStatus(x.valid_until, day) }));
    const basicOk = q.some((x) => x.is_basic && x.status !== 'expired');
    let status = 'ok';
    if (q.some((x) => x.status === 'soon')) status = 'soon';
    if (q.some((x) => x.status === 'expired')) status = 'expired';
    if (c.require_basic_qualification && !basicOk) status = 'missing';
    return { ...u, qualifications: q, basic_ok: basicOk, status };
  });
}

router.get('/staff', ADMIN, async (req, res) => {
  const rows = await staffRows(req.user);
  const count = (s) => rows.filter((r) => r.status === s).length;
  res.json({ rows, summary: { total: rows.length, ok: count('ok'), soon: count('soon'), expired: count('expired'), missing: count('missing') } });
});

/** Stammdaten + Qualifikationen eines Mitarbeiters speichern (komplette Liste). */
router.put('/staff/:id', ADMIN, async (req, res) => {
  const id = idParam(req);
  const [old] = await staffRows(req.user, id);
  if (!old) throw notFound('Mitarbeiter nicht gefunden.');
  const b = req.body;
  const bewacherId = v.str(b.bewacher_id, 'Bewacher-ID', { max: 30 });
  if (bewacherId && !/^[0-9A-Za-z-]{4,30}$/.test(bewacherId)) throw bad('Bewacher-ID: nur Ziffern/Buchstaben (4–30 Zeichen).');
  const isSuper = req.user.role === 'superadmin';
  if (isSuper && b.hourly_wage !== undefined && old.subcontractor_id && b.hourly_wage !== null && b.hourly_wage !== '') {
    throw bad('Stundenlöhne werden nur für eigenes Personal geführt. Subunternehmer rechnen über ihren Verrechnungssatz ab.');
  }
  const wage = isSuper && b.hourly_wage !== undefined ? v.num(b.hourly_wage, 'Stundenlohn', { min: 0, max: 200 }) : undefined;
  const list = Array.isArray(b.qualifications) ? b.qualifications : null;
  if (b.qualifications !== undefined && !list) throw bad('Qualifikationen: Liste erwartet.');
  const items = (list || []).map((x, i) => {
    const typeId = v.int(x.type_id, `Qualifikation ${i + 1}`, { required: true, min: 1 });
    const from = x.valid_from ? v.date(x.valid_from, 'Ausgestellt am') : null;
    const until = x.valid_until ? v.date(x.valid_until, 'Gültig bis') : null;
    if (from && until && until < from) throw bad('„Gültig bis“ liegt vor „Ausgestellt am“.');
    return { typeId, from: from && quals.ymd(from), until: until && quals.ymd(until), doc: v.str(x.document_no, 'Nachweis-Nr.', { max: 60 }) };
  });
  if (new Set(items.map((x) => x.typeId)).size !== items.length) throw bad('Jede Qualifikation darf nur einmal vorkommen.');
  await db.tx(async (t) => {
    await t.query('UPDATE users SET bewacher_id = $2 WHERE id = $1', [id, bewacherId]);
    if (wage !== undefined) await t.query('UPDATE users SET hourly_wage = $2 WHERE id = $1', [id, wage]);
    if (list) {
      await t.query('DELETE FROM employee_qualifications WHERE user_id = $1 AND NOT (type_id = ANY($2::int[]))', [id, items.map((x) => x.typeId)]);
      for (const x of items) {
        // Warnstatus zurücksetzen, wenn sich das Ablaufdatum ändert (z. B. Nachweis erneuert)
        await t.query(
          `INSERT INTO employee_qualifications(user_id, type_id, valid_from, valid_until, document_no) VALUES ($1,$2,$3,$4,$5)
           ON CONFLICT (user_id, type_id) DO UPDATE SET valid_from = EXCLUDED.valid_from, valid_until = EXCLUDED.valid_until,
             document_no = EXCLUDED.document_no,
             notified = CASE WHEN employee_qualifications.valid_until IS DISTINCT FROM EXCLUDED.valid_until THEN NULL ELSE employee_qualifications.notified END`,
          [id, x.typeId, x.from, x.until, x.doc]);
      }
    }
  });
  const [neu] = await staffRows(req.user, id);
  const fmt = (r) => r.qualifications.map((q) => `${q.name}${q.valid_until ? ` bis ${q.valid_until}` : ''}`).join(', ');
  const changes = {};
  if (old.bewacher_id !== neu.bewacher_id) changes.bewacher_id = { alt: old.bewacher_id, neu: neu.bewacher_id };
  if (wage !== undefined && String(old.hourly_wage) !== String(neu.hourly_wage)) changes.stundenlohn = { alt: old.hourly_wage, neu: neu.hourly_wage };
  if (fmt(old) !== fmt(neu)) changes.qualifikationen = { alt: fmt(old), neu: fmt(neu) };
  await audit(req, 'staff_update', 'user', id, changes);
  res.json(neu);
});

/* ---------------- Mitarbeiter: eigene Nachweise ---------------- */

router.get('/my/qualifications', requireRole('employee'), async (req, res) => {
  const [me] = await staffRows({ role: 'employee', id: req.user.id }, req.user.id);
  res.json(me ? { bewacher_id: me.bewacher_id, status: me.status, qualifications: me.qualifications } : { qualifications: [] });
});

module.exports = router;
