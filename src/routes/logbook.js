'use strict';
/** Leitstelle/Verwaltung: Wachbuch, Fotos, Leistungsnachweise (PDF/E-Mail), offene Notrufe. */
const express = require('express');
const db = require('../db');
const v = require('../services/validate');
const { requireRole, requireAuth } = require('../middleware/auth');
const { bad, notFound } = require('../services/errors');
const { audit } = require('../services/audit');
const { shiftFilter } = require('../services/filters');
const { recordScope } = require('../services/scope');
const report = require('../services/report');
const mailer = require('../services/mailer');

const router = express.Router();
const ADMIN = requireRole('superadmin', 'sub_admin', 'branch_admin');
const SUPER = requireRole('superadmin');

/** Sichtbarkeit eines Dienstes (für Wachbuch, Fotos, Berichte) je Rolle. */
async function canSeeShift(user, shiftId) {
  const s = await db.one(
    `SELECT s.id, s.user_id, s.subcontractor_id, o.customer_id, o.branch_id, u.branch_id AS user_branch_id
       FROM shifts s JOIN objects o ON o.id = s.object_id JOIN users u ON u.id = s.user_id WHERE s.id = $1`, [shiftId]);
  if (!s) return null;
  if (user.role === 'superadmin') return s;
  if (user.role === 'sub_admin' && s.subcontractor_id === user.subcontractor_id) return s;
  if (user.role === 'branch_admin' && (s.branch_id === user.branch_id || (!s.subcontractor_id && s.user_branch_id === user.branch_id))) return s;
  if (user.role === 'employee' && s.user_id === user.id) return s;
  if (user.role === 'customer' && s.customer_id === user.customer_id) return s;
  return null;
}

/* ---------------- Wachbuch ---------------- */

const INCIDENT_SELECT = `
  SELECT i.id, i.shift_id, i.category, i.severity, i.text, i.created_at, i.lat, i.lng, i.accuracy_m,
         u.display_name, sub.name AS subcontractor_name, o.name AS object_name, b.name AS branch_name,
         (SELECT array_agg(ph.id ORDER BY ph.id) FROM incident_photos ph WHERE ph.incident_id = i.id) AS photo_ids
    FROM incidents i
    JOIN shifts s ON s.id = i.shift_id
    LEFT JOIN users u ON u.id = i.user_id
    LEFT JOIN subcontractors sub ON sub.id = s.subcontractor_id
    JOIN objects o ON o.id = i.object_id
    JOIN branches b ON b.id = o.branch_id`;

async function listIncidents(user, q) {
  const f = shiftFilter(user, q);
  // Zeitraum bezieht sich hier auf den Eintrag, nicht auf den Dienstbeginn
  let where = f.where.replace(/s\.started_at/g, 'i.created_at');
  if (q.severity) {
    f.params.push(v.oneOf(q.severity, 'Dringlichkeit', ['info', 'important', 'critical']));
    where += ` AND i.severity = $${f.params.length}`;
  }
  if (q.category) {
    f.params.push(v.str(q.category, 'Kategorie', { max: 50 }));
    where += ` AND i.category = $${f.params.length}`;
  }
  return { rows: await db.many(`${INCIDENT_SELECT} WHERE ${where} ORDER BY i.created_at DESC LIMIT 2000`, f.params), from: f.from, to: f.to };
}

router.get('/incidents', ADMIN, async (req, res) => {
  res.json((await listIncidents(req.user, req.query)).rows);
});

router.get('/incident-photos/:id', requireAuth, async (req, res) => {
  const id = v.int(req.params.id, 'ID', { required: true, min: 1 });
  const ph = await db.one(`SELECT ph.mime, ph.data, i.shift_id FROM incident_photos ph JOIN incidents i ON i.id = ph.incident_id WHERE ph.id = $1`, [id]);
  if (!ph || !(await canSeeShift(req.user, ph.shift_id))) throw notFound('Foto nicht gefunden.');
  res.setHeader('Content-Type', ph.mime);
  res.setHeader('Cache-Control', 'private, max-age=86400');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.send(ph.data);
});

/* ---------------- Leistungsnachweise ---------------- */

router.get('/shifts/:id/report.pdf', requireAuth, async (req, res) => {
  const id = v.int(req.params.id, 'ID', { required: true, min: 1 });
  if (!(await canSeeShift(req.user, id))) throw notFound('Dienst nicht gefunden.');
  const r = await report.shiftReportPdf(id);
  res.setHeader('Content-Type', 'application/pdf');
  res.setHeader('Content-Disposition', `${req.query.download ? 'attachment' : 'inline'}; filename="Leistungsnachweis_${id}.pdf"`);
  res.send(r.buffer);
});

router.post('/shifts/:id/send-report', SUPER, async (req, res) => {
  const id = v.int(req.params.id, 'ID', { required: true, min: 1 });
  const s = await db.one('SELECT id, ended_at FROM shifts WHERE id = $1', [id]);
  if (!s) throw notFound('Dienst nicht gefunden.');
  if (!s.ended_at) throw bad('Der Dienst läuft noch.');
  const r = await report.sendShiftReport(id, { force: true });
  await audit(req, 'report_send', 'shift', id, r);
  if (!r.sent) throw bad(r.reason);
  res.json(r);
});

router.get('/mail/status', SUPER, async (req, res) => {
  res.json({ enabled: mailer.enabled() });
});

/* ---------------- Notrufe ---------------- */

router.get('/alerts/sos-open', ADMIN, async (req, res) => {
  const params = [];
  const scope = recordScope(req.user, params, 'a');
  res.json(await db.many(
    `SELECT a.id, a.type, a.message, a.created_at, a.lat, a.lng, a.accuracy_m, a.shift_id, u.display_name, u.phone, u.personnel_no,
            o.name AS object_name, o.address AS object_address
       FROM alerts a LEFT JOIN users u ON u.id = a.user_id LEFT JOIN objects o ON o.id = a.object_id
      WHERE a.type IN ('sos','welfare') AND a.acknowledged_at IS NULL AND ${scope} ORDER BY a.created_at`, params));
});

module.exports = router;
module.exports.canSeeShift = canSeeShift;
module.exports.listIncidents = listIncidents;
