'use strict';
/** Verwaltung: Einstellungen, Filialen, Objekte, Kontrollpunkte, QR-Codes, Subunternehmer, Benutzer, Audit-Log, Demo. */
const express = require('express');
const bcrypt = require('bcryptjs');
const db = require('../db');
const config = require('../config');
const v = require('../services/validate');
const { requireRole } = require('../middleware/auth');
const { bad, forbidden, notFound } = require('../services/errors');
const { audit, clean } = require('../services/audit');
const { objectScope, userScope, ownsUser } = require('../services/scope');
const qr = require('../services/qr');
const pdf = require('../services/pdf');
const payroll = require('../services/payroll');

const router = express.Router();
const SUPER = requireRole('superadmin');
const ADMIN = requireRole('superadmin', 'sub_admin', 'branch_admin');

const idParam = (req, name = 'id') => v.int(req.params[name], 'ID', { required: true, min: 1 });

async function companyName() {
  const c = await db.one('SELECT name FROM company WHERE id = 1');
  return c ? c.name : config.companyName;
}

/** Prüft, ob der Admin das Objekt sehen darf, und liefert es. */
async function visibleObject(user, id) {
  const params = [id];
  const scope = objectScope(user, params, 'o');
  const o = await db.one(
    `SELECT o.*, b.name AS branch_name FROM objects o JOIN branches b ON b.id = o.branch_id WHERE o.id = $1 AND ${scope}`,
    params
  );
  if (!o) throw notFound('Objekt nicht gefunden.');
  return o;
}

/* ===================== Einstellungen ===================== */

router.get('/settings', SUPER, async (req, res) => {
  res.json(await db.one('SELECT * FROM company WHERE id = 1'));
});

const hhmm = (x, label, dflt) => {
  if (x === undefined) return dflt;
  if (!/^([01]\d|2[0-3]):[0-5]\d(:00)?$/.test(String(x))) throw bad(`${label}: Uhrzeit im Format HH:MM erwartet.`);
  return String(x).slice(0, 5);
};
const numOr = (x, label, dflt, min, max) => (x === undefined ? dflt : v.num(x, label, { required: true, min, max }));
const strOr = (x, label, dflt, max) => (x === undefined ? dflt : v.str(x, label, { max }));

router.put('/settings', SUPER, async (req, res) => {
  const b = req.body;
  const old = await db.one('SELECT * FROM company WHERE id = 1');
  const privacyText = v.str(b.privacy_text, 'Datenschutzhinweis', { required: true, max: 10000 });
  const textChanged = privacyText !== old.privacy_text;
  const digits = (x, label, dflt, max) => {
    if (x === undefined) return dflt;
    const t = v.str(x, label, { max });
    if (t && !/^\d+$/.test(t)) throw bad(`${label}: nur Ziffern.`);
    return t;
  };
  const intOr = (x, label, dflt, min, max) => (x === undefined ? dflt : v.int(x, label, { required: true, min, max }));
  await db.query(
    `UPDATE company SET proxy_scan_enabled = $1, reminders_enabled = $2, reminder_after_days = $3, reminder_max = $4,
       datev_consultant_no = $5, datev_client_no = $6, datev_revenue_account = $7, datev_debitor_start = $8, auto_invoice_day = $9,
       tracker_enabled = $10, tracker_retention_days = $11 WHERE id = 1`,
    [
      v.bool(b.proxy_scan_enabled, old.proxy_scan_enabled),
      v.bool(b.reminders_enabled, old.reminders_enabled),
      intOr(b.reminder_after_days, 'Erinnerung nach Tagen', old.reminder_after_days, 1, 60),
      intOr(b.reminder_max, 'Max. Erinnerungen', old.reminder_max, 0, 5),
      digits(b.datev_consultant_no, 'DATEV-Beraternummer', old.datev_consultant_no, 7),
      digits(b.datev_client_no, 'DATEV-Mandantennummer', old.datev_client_no, 5),
      digits(b.datev_revenue_account, 'Erlöskonto', old.datev_revenue_account, 8) || '8400',
      intOr(b.datev_debitor_start, 'Debitoren ab', old.datev_debitor_start, 10000, 99999999),
      intOr(b.auto_invoice_day, 'Rechnungslauf am', old.auto_invoice_day, 1, 28),
      v.bool(b.tracker_enabled, old.tracker_enabled),
      intOr(b.tracker_retention_days, 'Aufbewahrung Trackerdaten', old.tracker_retention_days, 1, 365),
    ]);
  const row = await db.one(
    `UPDATE company SET name = $1, address = $2, retention_days = $3, geofence_mode = $4, max_shift_hours = $5,
       control_grace_minutes = $6, privacy_text = $7, privacy_version = privacy_version + $8, updated_at = now(),
       emergency_phone = $9, noshow_minutes = $10,
       require_basic_qualification = $11, night_start = $12, night_end = $13, night_pct = $14, sunday_pct = $15, holiday_pct = $16,
       holiday_state = $17, bill_sunday_holiday = $18, vat_rate = $19, payment_days = $20, tax_number = $21, vat_id = $22,
       iban = $23, bic = $24, bank_name = $25, invoice_prefix = $26, welfare_grace_min = $27, allow_shift_claim = $28
     WHERE id = 1 RETURNING *`,
    [
      v.str(b.name, 'Firmenname', { required: true, max: 120 }),
      v.str(b.address, 'Adresse', { max: 300 }),
      v.int(b.retention_days, 'Löschfrist', { required: true, min: 1, max: 3650 }),
      v.oneOf(b.geofence_mode, 'Geofence-Modus', ['flag', 'block'], { required: true }),
      v.int(b.max_shift_hours, 'Max. Dienstdauer', { required: true, min: 1, max: 72 }),
      v.int(b.control_grace_minutes, 'Toleranz', { required: true, min: 0, max: 120 }),
      privacyText,
      textChanged ? 1 : 0,
      v.str(b.emergency_phone, 'Notfallnummer Einsatzleitung', { max: 50 }),
      v.int(b.noshow_minutes, 'No-Show-Toleranz', { min: 1, max: 240 }) || 15,
      v.bool(b.require_basic_qualification, old.require_basic_qualification),
      hhmm(b.night_start, 'Nacht ab', old.night_start),
      hhmm(b.night_end, 'Nacht bis', old.night_end),
      numOr(b.night_pct, 'Nachtzuschlag', old.night_pct, 0, 300),
      numOr(b.sunday_pct, 'Sonntagszuschlag', old.sunday_pct, 0, 300),
      numOr(b.holiday_pct, 'Feiertagszuschlag', old.holiday_pct, 0, 300),
      b.holiday_state === undefined ? old.holiday_state : v.oneOf(b.holiday_state, 'Bundesland', payroll.STATES, { required: true }),
      v.bool(b.bill_sunday_holiday, old.bill_sunday_holiday),
      numOr(b.vat_rate, 'USt-Satz', old.vat_rate, 0, 30),
      b.payment_days === undefined ? old.payment_days : v.int(b.payment_days, 'Zahlungsziel', { required: true, min: 0, max: 120 }),
      strOr(b.tax_number, 'Steuernummer', old.tax_number, 50),
      strOr(b.vat_id, 'USt-IdNr.', old.vat_id, 30),
      strOr(b.iban, 'IBAN', old.iban, 40),
      strOr(b.bic, 'BIC', old.bic, 20),
      strOr(b.bank_name, 'Bank', old.bank_name, 120),
      b.invoice_prefix === undefined ? old.invoice_prefix : (() => {
        const x = v.str(b.invoice_prefix, 'Rechnungspräfix', { required: true, max: 10 });
        if (!/^[A-Za-z0-9-]+$/.test(x)) throw bad('Rechnungspräfix: nur Buchstaben, Ziffern und Bindestrich.');
        return x;
      })(),
      b.welfare_grace_min === undefined ? old.welfare_grace_min : v.int(b.welfare_grace_min, 'Toleranz Lebenszeichen', { required: true, min: 1, max: 60 }),
      v.bool(b.allow_shift_claim, old.allow_shift_claim),
    ]
  );
  const changes = {};
  for (const k of Object.keys(row)) {
    if (['privacy_text', 'privacy_version', 'updated_at'].includes(k)) continue;
    if (String(old[k]) !== String(row[k])) changes[k] = { alt: old[k], neu: row[k] };
  }
  if (textChanged) changes.privacy_text = 'geändert (Mitarbeiter müssen erneut bestätigen)';
  await audit(req, 'settings_update', 'company', 1, changes);
  res.json(row);
});

/* ===================== Filialen ===================== */

router.get('/branches', ADMIN, async (req, res) => {
  if (req.user.role === 'superadmin') {
    return res.json(await db.many(
      `SELECT b.*, (SELECT count(*) FROM objects o WHERE o.branch_id = b.id) AS object_count
         FROM branches b ORDER BY b.name`));
  }
  const params = [];
  const scope = objectScope(req.user, params, 'o');
  res.json(await db.many(
    `SELECT DISTINCT b.* FROM branches b JOIN objects o ON o.branch_id = b.id WHERE ${scope} ORDER BY b.name`, params));
});

function branchInput(b) {
  return [
    v.str(b.name, 'Name', { required: true, max: 120 }),
    v.str(b.address, 'Adresse', { max: 300 }),
    v.str(b.phone, 'Telefon', { max: 50 }),
    v.bool(b.active, true),
  ];
}

router.post('/branches', SUPER, async (req, res) => {
  const row = await db.one('INSERT INTO branches(name, address, phone, active) VALUES ($1,$2,$3,$4) RETURNING *', branchInput(req.body));
  await audit(req, 'create', 'branch', row.id, row);
  res.status(201).json(row);
});

router.put('/branches/:id', SUPER, async (req, res) => {
  const id = idParam(req);
  const row = await db.one('UPDATE branches SET name=$1, address=$2, phone=$3, active=$4 WHERE id=$5 RETURNING *', [...branchInput(req.body), id]);
  if (!row) throw notFound();
  await audit(req, 'update', 'branch', id, row);
  res.json(row);
});

router.delete('/branches/:id', SUPER, async (req, res) => {
  const id = idParam(req);
  const n = await db.one('SELECT count(*)::int AS n FROM objects WHERE branch_id = $1', [id]);
  if (n.n > 0) throw bad('Die Filiale hat noch Objekte. Bitte zuerst die Objekte löschen oder verschieben (oder Filiale deaktivieren).');
  const row = await db.one('DELETE FROM branches WHERE id = $1 RETURNING *', [id]);
  if (!row) throw notFound();
  await audit(req, 'delete', 'branch', id, row);
  res.json({ ok: true });
});

/* ===================== Objekte ===================== */

router.get('/objects', ADMIN, async (req, res) => {
  const params = [];
  const scope = objectScope(req.user, params, 'o');
  const showQr = req.user.role === 'superadmin';
  const rows = await db.many(
    `SELECT o.id, o.branch_id, o.name, o.address, o.lat, o.lng, o.radius_m, o.geofence_mode, o.control_interval_min,
            o.max_shift_hours, o.notes, o.active, o.qr_active, o.qr_generated_at, o.welfare_interval_min, b.name AS branch_name,
            o.customer_id, (SELECT name FROM customers cu WHERE cu.id = o.customer_id) AS customer_name,
            (SELECT count(*) FROM checkpoints c WHERE c.object_id = o.id AND c.active) AS checkpoint_count,
            (SELECT string_agg(s.name, ', ' ORDER BY s.name) FROM subcontractors s WHERE s.id IN (
               SELECT subcontractor_id FROM subcontractor_objects WHERE object_id = o.id
               UNION SELECT subcontractor_id FROM subcontractor_branches WHERE branch_id = o.branch_id)) AS subcontractors
       FROM objects o JOIN branches b ON b.id = o.branch_id
      WHERE ${scope} ORDER BY b.name, o.name`,
    params
  );
  res.json(rows.map((r) => ({ ...r, can_edit: showQr })));
});

router.get('/objects/:id', ADMIN, async (req, res) => {
  const o = await visibleObject(req.user, idParam(req));
  const cps = await db.many('SELECT id, name, active, qr_generated_at FROM checkpoints WHERE object_id = $1 ORDER BY name', [o.id]);
  const req2 = await db.many('SELECT type_id FROM object_required_qualifications WHERE object_id = $1', [o.id]);
  delete o.qr_token;
  res.json({ ...o, checkpoints: cps, qr_url: null, required_qualification_ids: req2.map((x) => x.type_id) });
});

function objectInput(b) {
  return {
    branch_id: v.int(b.branch_id, 'Filiale', { required: true, min: 1 }),
    name: v.str(b.name, 'Name', { required: true, max: 120 }),
    address: v.str(b.address, 'Adresse', { max: 300 }),
    lat: v.num(b.lat, 'Breitengrad', { required: true, min: -90, max: 90 }),
    lng: v.num(b.lng, 'Längengrad', { required: true, min: -180, max: 180 }),
    radius_m: v.int(b.radius_m, 'Radius', { required: true, min: 10, max: 10000 }),
    geofence_mode: v.oneOf(b.geofence_mode || null, 'Geofence-Modus', ['flag', 'block']),
    control_interval_min: v.int(b.control_interval_min, 'Kontrollintervall', { min: 5, max: 1440 }),
    max_shift_hours: v.int(b.max_shift_hours, 'Max. Dienstdauer', { min: 1, max: 72 }),
    notes: v.str(b.notes, 'Hinweise', { max: 2000 }),
    active: v.bool(b.active, true),
    customer_id: v.int(b.customer_id, 'Kunde', { min: 1 }),
    welfare_interval_min: v.int(b.welfare_interval_min, 'Lebenszeichen-Intervall', { min: 5, max: 240 }),
  };
}

/** Pflicht-Qualifikationen eines Objekts speichern (nur wenn im Formular mitgeschickt). */
async function saveRequiredQuals(objectId, b) {
  if (b.required_qualification_ids === undefined) return null;
  const ids = v.intArray(b.required_qualification_ids, 'Pflicht-Qualifikationen');
  await db.tx(async (t) => {
    await t.query('DELETE FROM object_required_qualifications WHERE object_id = $1', [objectId]);
    for (const tid of ids) await t.query('INSERT INTO object_required_qualifications(object_id, type_id) VALUES ($1,$2) ON CONFLICT DO NOTHING', [objectId, tid]);
  });
  return ids;
}

router.post('/objects', SUPER, async (req, res) => {
  const o = objectInput(req.body);
  const row = await db.one(
    `INSERT INTO objects(branch_id, name, address, lat, lng, radius_m, geofence_mode, control_interval_min, max_shift_hours, notes, active, qr_token, customer_id, welfare_interval_min)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14) RETURNING id`,
    [o.branch_id, o.name, o.address, o.lat, o.lng, o.radius_m, o.geofence_mode, o.control_interval_min, o.max_shift_hours, o.notes, o.active, qr.createToken('o'), o.customer_id, o.welfare_interval_min]
  );
  await saveRequiredQuals(row.id, req.body);
  await audit(req, 'create', 'object', row.id, o);
  res.status(201).json({ id: row.id });
});

router.put('/objects/:id', SUPER, async (req, res) => {
  const id = idParam(req);
  const o = objectInput(req.body);
  const old = await db.one('SELECT * FROM objects WHERE id = $1', [id]);
  if (!old) throw notFound();
  await db.query(
    `UPDATE objects SET branch_id=$1, name=$2, address=$3, lat=$4, lng=$5, radius_m=$6, geofence_mode=$7,
       control_interval_min=$8, max_shift_hours=$9, notes=$10, active=$11, customer_id=$13, welfare_interval_min=$14 WHERE id=$12`,
    [o.branch_id, o.name, o.address, o.lat, o.lng, o.radius_m, o.geofence_mode, o.control_interval_min, o.max_shift_hours, o.notes, o.active, id, o.customer_id, o.welfare_interval_min]
  );
  const rq = await saveRequiredQuals(id, req.body);
  const changes = {};
  if (rq) changes.pflicht_qualifikationen = rq;
  for (const k of Object.keys(o)) if (String(old[k]) !== String(o[k])) changes[k] = { alt: old[k], neu: o[k] };
  await audit(req, 'update', 'object', id, changes);
  res.json({ ok: true });
});

router.delete('/objects/:id', SUPER, async (req, res) => {
  const id = idParam(req);
  const n = await db.one('SELECT count(*)::int AS n FROM shifts WHERE object_id = $1', [id]);
  if (n.n > 0) throw bad('Für dieses Objekt existieren Dienstprotokolle. Bitte das Objekt stattdessen deaktivieren.');
  const row = await db.one('DELETE FROM objects WHERE id = $1 RETURNING id, name', [id]);
  if (!row) throw notFound();
  await audit(req, 'delete', 'object', id, row);
  res.json({ ok: true });
});

/* ----- QR-Codes ----- */

router.post('/objects/:id/qr/regenerate', SUPER, async (req, res) => {
  const id = idParam(req);
  const row = await db.one('UPDATE objects SET qr_token = $1, qr_active = TRUE, qr_generated_at = now() WHERE id = $2 RETURNING id, name', [qr.createToken('o'), id]);
  if (!row) throw notFound();
  await audit(req, 'qr_regenerate', 'object', id, { name: row.name, hinweis: 'Alter QR-Code ist ab sofort ungültig' });
  res.json({ ok: true });
});

router.post('/objects/:id/qr/active', SUPER, async (req, res) => {
  const id = idParam(req);
  const active = v.bool(req.body.active);
  const row = await db.one('UPDATE objects SET qr_active = $1 WHERE id = $2 RETURNING id, name', [active, id]);
  if (!row) throw notFound();
  await audit(req, active ? 'qr_unlock' : 'qr_lock', 'object', id, { name: row.name });
  res.json({ ok: true });
});

router.get('/objects/:id/qr.png', ADMIN, async (req, res) => {
  const o = await visibleObject(req.user, idParam(req));
  res.type('png').send(await qr.pngBuffer(o.qr_token, 600));
});

router.get('/checkpoints/:id/qr.png', ADMIN, async (req, res) => {
  const cp = await db.one('SELECT * FROM checkpoints WHERE id = $1', [idParam(req)]);
  if (!cp) throw notFound();
  await visibleObject(req.user, cp.object_id);
  res.type('png').send(await qr.pngBuffer(cp.qr_token, 600));
});

/** PDF mit QR-Aushängen. ?objects=1,2&checkpoints=1 (leer = alle sichtbaren Objekte inkl. Kontrollpunkte) */
router.get('/qr.pdf', ADMIN, async (req, res) => {
  const ids = String(req.query.objects || '').split(',').filter(Boolean).map((x) => v.int(x, 'Objekt', { min: 1 }));
  const withCps = req.query.checkpoints !== '0';
  const params = [];
  const scope = objectScope(req.user, params, 'o');
  let where = `${scope} AND o.active AND o.qr_active`;
  if (ids.length) {
    params.push(ids);
    where += ` AND o.id = ANY($${params.length})`;
  }
  const objs = await db.many(`SELECT o.* FROM objects o WHERE ${where} ORDER BY o.name`, params);
  const items = [];
  for (const o of objs) {
    items.push({ kind: 'Objekt', title: o.name, address: o.address, token: o.qr_token, generatedAt: o.qr_generated_at });
    if (withCps) {
      const cps = await db.many('SELECT * FROM checkpoints WHERE object_id = $1 AND active ORDER BY name', [o.id]);
      for (const c of cps) items.push({ kind: 'Kontrollpunkt', title: c.name, subtitle: o.name, address: o.address, token: c.qr_token, generatedAt: c.qr_generated_at });
    }
  }
  const buf = await pdf.qrSheets(items, await companyName());
  await audit(req, 'qr_export', 'object', ids.join(',') || 'alle', { seiten: items.length });
  res.type('pdf').setHeader('Content-Disposition', `attachment; filename="StegaGuard-QR-Codes.pdf"`);
  res.send(buf);
});

/* ----- Kontrollpunkte ----- */

router.post('/objects/:id/checkpoints', SUPER, async (req, res) => {
  const objectId = idParam(req);
  const name = v.str(req.body.name, 'Name', { required: true, max: 120 });
  const row = await db.one('INSERT INTO checkpoints(object_id, name, qr_token) VALUES ($1,$2,$3) RETURNING id, name', [objectId, name, qr.createToken('c')]);
  await audit(req, 'create', 'checkpoint', row.id, { object_id: objectId, name });
  res.status(201).json(row);
});

router.put('/checkpoints/:id', SUPER, async (req, res) => {
  const id = idParam(req);
  const name = v.str(req.body.name, 'Name', { required: true, max: 120 });
  const active = v.bool(req.body.active, true);
  const row = await db.one('UPDATE checkpoints SET name = $1, active = $2 WHERE id = $3 RETURNING id', [name, active, id]);
  if (!row) throw notFound();
  await audit(req, 'update', 'checkpoint', id, { name, active });
  res.json({ ok: true });
});

router.post('/checkpoints/:id/qr/regenerate', SUPER, async (req, res) => {
  const id = idParam(req);
  const row = await db.one('UPDATE checkpoints SET qr_token = $1, qr_generated_at = now(), active = TRUE WHERE id = $2 RETURNING id, name', [qr.createToken('c'), id]);
  if (!row) throw notFound();
  await audit(req, 'qr_regenerate', 'checkpoint', id, { name: row.name });
  res.json({ ok: true });
});

router.delete('/checkpoints/:id', SUPER, async (req, res) => {
  const id = idParam(req);
  const row = await db.one('DELETE FROM checkpoints WHERE id = $1 RETURNING id, name, object_id', [id]);
  if (!row) throw notFound();
  await audit(req, 'delete', 'checkpoint', id, row);
  res.json({ ok: true });
});

/* ===================== Subunternehmer ===================== */

router.get('/subcontractors', SUPER, async (req, res) => {
  res.json(await db.many(`
    SELECT s.*,
      COALESCE((SELECT json_agg(branch_id) FROM subcontractor_branches WHERE subcontractor_id = s.id), '[]') AS branch_ids,
      COALESCE((SELECT json_agg(object_id) FROM subcontractor_objects WHERE subcontractor_id = s.id), '[]') AS object_ids,
      (SELECT count(*) FROM users u WHERE u.subcontractor_id = s.id AND u.role = 'employee') AS employee_count,
      (SELECT string_agg(u.username, ', ') FROM users u WHERE u.subcontractor_id = s.id AND u.role = 'sub_admin') AS admin_usernames
    FROM subcontractors s ORDER BY s.name`));
});

async function saveSubAssignments(t, id, b) {
  const branchIds = v.intArray(b.branch_ids, 'Filialen');
  const objectIds = v.intArray(b.object_ids, 'Objekte');
  await t.query('DELETE FROM subcontractor_branches WHERE subcontractor_id = $1', [id]);
  await t.query('DELETE FROM subcontractor_objects WHERE subcontractor_id = $1', [id]);
  for (const bid of branchIds) await t.query('INSERT INTO subcontractor_branches VALUES ($1,$2)', [id, bid]);
  for (const oid of objectIds) await t.query('INSERT INTO subcontractor_objects VALUES ($1,$2)', [id, oid]);
  return { branchIds, objectIds };
}

function subInput(b) {
  return [
    v.str(b.name, 'Name', { required: true, max: 120 }),
    v.str(b.contact_name, 'Ansprechpartner', { max: 120 }),
    v.str(b.email, 'E-Mail', { max: 120 }),
    v.str(b.phone, 'Telefon', { max: 50 }),
    v.str(b.address, 'Adresse', { max: 300 }),
    v.bool(b.active, true),
    v.num(b.hourly_rate, 'Verrechnungssatz', { min: 0, max: 500 }),
  ];
}

router.post('/subcontractors', SUPER, async (req, res) => {
  const b = req.body;
  const result = await db.tx(async (t) => {
    const s = (await t.query(
      'INSERT INTO subcontractors(name, contact_name, email, phone, address, active, hourly_rate) VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING *', subInput(b))).rows[0];
    const asg = await saveSubAssignments(t, s.id, b);
    let adminUser = null;
    // Optional direkt einen Admin-Zugang anlegen
    if (b.admin_username) {
      const username = v.username(b.admin_username);
      const pw = v.password(b.admin_password);
      adminUser = (await t.query(
        `INSERT INTO users(username, password_hash, display_name, role, subcontractor_id, must_change_password)
         VALUES ($1,$2,$3,'sub_admin',$4,TRUE) RETURNING id, username`,
        [username, await bcrypt.hash(pw, 12), v.str(b.contact_name, 'Name') || s.name, s.id])).rows[0];
    }
    await audit(req, 'create', 'subcontractor', s.id, { ...s, ...asg, admin: adminUser && adminUser.username }, t);
    return s;
  });
  res.status(201).json(result);
});

router.put('/subcontractors/:id', SUPER, async (req, res) => {
  const id = idParam(req);
  await db.tx(async (t) => {
    const s = (await t.query(
      'UPDATE subcontractors SET name=$1, contact_name=$2, email=$3, phone=$4, address=$5, active=$6, hourly_rate=$7 WHERE id=$8 RETURNING *',
      [...subInput(req.body), id])).rows[0];
    if (!s) throw notFound();
    const asg = await saveSubAssignments(t, id, req.body);
    await audit(req, 'update', 'subcontractor', id, { ...s, ...asg }, t);
  });
  res.json({ ok: true });
});

router.delete('/subcontractors/:id', SUPER, async (req, res) => {
  const id = idParam(req);
  const n = await db.one('SELECT count(*)::int AS n FROM users WHERE subcontractor_id = $1', [id]);
  if (n.n > 0) throw bad('Der Subunternehmer hat noch Benutzerkonten. Bitte stattdessen deaktivieren oder zuerst die Konten entfernen.');
  const row = await db.one('DELETE FROM subcontractors WHERE id = $1 RETURNING id, name', [id]);
  if (!row) throw notFound();
  await audit(req, 'delete', 'subcontractor', id, row);
  res.json({ ok: true });
});

/* ===================== Benutzer / Mitarbeiter ===================== */

router.get('/users', ADMIN, async (req, res) => {
  const params = [];
  let where = userScope(req.user, params, 'u');
  if (req.user.role !== 'superadmin') where += ` AND u.role = 'employee'`;
  res.json(await db.many(
    `SELECT u.id, u.username, u.display_name, u.role, u.subcontractor_id, u.customer_id, u.branch_id, u.personnel_no, u.phone, u.active,
            (SELECT name FROM branches br WHERE br.id = u.branch_id) AS branch_name, (u.pin_hash IS NOT NULL) AS has_pin,
            u.must_change_password, u.privacy_accepted_at, u.last_login_at, u.created_at, s.name AS subcontractor_name,
            (SELECT name FROM customers cu WHERE cu.id = u.customer_id) AS customer_name,
            (SELECT o.name FROM shifts sh JOIN objects o ON o.id = sh.object_id WHERE sh.user_id = u.id AND sh.ended_at IS NULL LIMIT 1) AS on_duty_at
       FROM users u LEFT JOIN subcontractors s ON s.id = u.subcontractor_id
      WHERE ${where} ORDER BY u.role, s.name NULLS FIRST, u.display_name`,
    params
  ));
});

/** Prüft, ob der Admin den Benutzer verwalten darf. */
async function manageableUser(req, id) {
  const u = await db.one('SELECT * FROM users WHERE id = $1', [id]);
  if (!u) throw notFound('Benutzer nicht gefunden.');
  if (req.user.role !== 'superadmin' && (!ownsUser(req.user, u) || u.role !== 'employee')) {
    throw notFound('Benutzer nicht gefunden.');
  }
  return u;
}

function userRoleAndSub(req, b) {
  if (req.user.role === 'sub_admin') return { role: 'employee', subcontractor_id: req.user.subcontractor_id, customer_id: null, branch_id: null };
  if (req.user.role === 'branch_admin') return { role: 'employee', subcontractor_id: null, customer_id: null, branch_id: req.user.branch_id };
  const role = v.oneOf(b.role, 'Rolle', ['superadmin', 'sub_admin', 'branch_admin', 'employee', 'customer'], { required: true });
  let sub = v.int(b.subcontractor_id, 'Subunternehmer', { min: 1 });
  let customer = v.int(b.customer_id, 'Kunde', { min: 1 });
  let branch = v.int(b.branch_id, 'Filiale', { min: 1 });
  if (['superadmin', 'customer', 'branch_admin'].includes(role)) sub = null;
  if (role !== 'customer') customer = null;
  if (!['employee', 'branch_admin'].includes(role) || sub) branch = null;
  if (role === 'sub_admin' && !sub) throw bad('Für einen Subunternehmer-Admin muss ein Subunternehmer gewählt werden.');
  if (role === 'customer' && !customer) throw bad('Für einen Kundenzugang muss ein Kunde gewählt werden.');
  if (role === 'branch_admin' && !branch) throw bad('Für einen Filialleiter muss eine Filiale gewählt werden.');
  return { role, subcontractor_id: sub, customer_id: customer, branch_id: branch };
}

router.post('/users', ADMIN, async (req, res) => {
  const b = req.body;
  const { role, subcontractor_id, customer_id, branch_id } = userRoleAndSub(req, b);
  const username = v.username(b.username);
  const pw = v.password(b.password);
  const row = await db.one(
    `INSERT INTO users(username, password_hash, display_name, role, subcontractor_id, personnel_no, phone, active, must_change_password, customer_id, branch_id)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) RETURNING id, username, display_name, role, subcontractor_id, customer_id, branch_id, personnel_no, active`,
    [username, await bcrypt.hash(pw, 12), v.str(b.display_name, 'Name', { required: true, max: 120 }), role, subcontractor_id,
      v.str(b.personnel_no, 'Personalnummer', { max: 50 }), v.str(b.phone, 'Telefon', { max: 50 }), v.bool(b.active, true), v.bool(b.must_change_password, true), customer_id, branch_id]
  );
  await audit(req, 'create', 'user', row.id, row);
  res.status(201).json(row);
});

router.put('/users/:id', ADMIN, async (req, res) => {
  const id = idParam(req);
  const old = await manageableUser(req, id);
  const b = req.body;
  const { role, subcontractor_id, customer_id, branch_id } = userRoleAndSub(req, b);
  const active = v.bool(b.active, true);
  if (id === req.user.id && (!active || role !== old.role)) throw bad('Sie können Ihr eigenes Konto nicht sperren oder Ihre eigene Rolle ändern.');
  const lockChanged = old.active !== active;
  const row = await db.one(
    `UPDATE users SET username=$1, display_name=$2, role=$3, subcontractor_id=$4, personnel_no=$5, phone=$6, active=$7,
       token_version = token_version + $8, customer_id = $10, branch_id = $11 WHERE id=$9
     RETURNING id, username, display_name, role, subcontractor_id, customer_id, branch_id, personnel_no, phone, active`,
    [v.username(b.username), v.str(b.display_name, 'Name', { required: true, max: 120 }), role, subcontractor_id,
      v.str(b.personnel_no, 'Personalnummer', { max: 50 }), v.str(b.phone, 'Telefon', { max: 50 }), active,
      lockChanged || role !== old.role || branch_id !== old.branch_id ? 1 : 0, id, customer_id, branch_id]
  );
  const changes = {};
  for (const k of Object.keys(row)) if (String(old[k]) !== String(row[k])) changes[k] = { alt: old[k], neu: row[k] };
  await audit(req, lockChanged ? (active ? 'user_unlock' : 'user_lock') : 'update', 'user', id, changes);
  res.json(row);
});

router.post('/users/:id/active', ADMIN, async (req, res) => {
  const id = idParam(req);
  await manageableUser(req, id);
  const active = v.bool(req.body.active);
  if (id === req.user.id) throw bad('Sie können Ihr eigenes Konto nicht sperren.');
  await db.query('UPDATE users SET active = $1, token_version = token_version + 1 WHERE id = $2', [active, id]);
  await audit(req, active ? 'user_unlock' : 'user_lock', 'user', id);
  res.json({ ok: true });
});

router.post('/users/:id/password', ADMIN, async (req, res) => {
  const id = idParam(req);
  await manageableUser(req, id);
  const pw = v.password(req.body.password);
  await db.query('UPDATE users SET password_hash = $1, must_change_password = TRUE, token_version = token_version + 1 WHERE id = $2',
    [await bcrypt.hash(pw, 12), id]);
  await audit(req, 'password_reset', 'user', id);
  res.json({ ok: true });
});

router.delete('/users/:id', SUPER, async (req, res) => {
  const id = idParam(req);
  if (id === req.user.id) throw bad('Sie können Ihr eigenes Konto nicht löschen.');
  const n = await db.one('SELECT count(*)::int AS n FROM shifts WHERE user_id = $1', [id]);
  if (n.n > 0) throw bad('Für diesen Benutzer existieren Dienstprotokolle. Bitte das Konto sperren; die Daten werden mit Ablauf der Löschfrist entfernt.');
  const row = await db.one('DELETE FROM users WHERE id = $1 RETURNING id, username, display_name, role', [id]);
  if (!row) throw notFound();
  await audit(req, 'delete', 'user', id, clean(row));
  res.json({ ok: true });
});

/* ===================== Audit-Log ===================== */

router.get('/audit', SUPER, async (req, res) => {
  const limit = v.int(req.query.limit, 'Limit', { min: 1, max: 500 }) || 100;
  const offset = v.int(req.query.offset, 'Offset', { min: 0 }) || 0;
  const params = [];
  const conds = ['TRUE'];
  if (req.query.entity) { params.push(String(req.query.entity)); conds.push(`entity = $${params.length}`); }
  if (req.query.q) { params.push(`%${req.query.q}%`); conds.push(`(action ILIKE $${params.length} OR username ILIKE $${params.length} OR details::text ILIKE $${params.length})`); }
  params.push(limit, offset);
  const rows = await db.many(
    `SELECT * FROM audit_log WHERE ${conds.join(' AND ')} ORDER BY created_at DESC, id DESC LIMIT $${params.length - 1} OFFSET $${params.length}`, params);
  res.json(rows);
});

/* ===================== Demo ===================== */

router.post('/demo/reset', SUPER, async (req, res) => {
  if (!config.demoMode) throw forbidden('Der Demo-Modus ist deaktiviert.');
  await require('../db/seed').seed({ log: () => {} });
  res.json({ ok: true });
});

/** Daten für die Demo-Druckansicht (Test-QR-Codes). */
router.get('/demo/qr-sheet', ADMIN, async (req, res) => {
  const params = [];
  const scope = objectScope(req.user, params, 'o');
  const objs = await db.many(`SELECT o.id, o.name, o.address, b.name AS branch_name, o.qr_active FROM objects o
    JOIN branches b ON b.id = o.branch_id WHERE ${scope} AND o.active ORDER BY b.name, o.name`, params);
  for (const o of objs) {
    o.checkpoints = await db.many('SELECT id, name FROM checkpoints WHERE object_id = $1 AND active ORDER BY name', [o.id]);
  }
  res.json(objs);
});

module.exports = router;
