'use strict';
/** Stundenauswertung und Exporte (CSV/PDF). */
const express = require('express');
const db = require('../db');
const config = require('../config');
const { requireRole } = require('../middleware/auth');
const { bad } = require('../services/errors');
const { shiftFilter } = require('../services/filters');
const { listShifts, listScans } = require('./dashboard');
const { fmtDateTime, fmtDate, fmtHours, SCAN_TYPES } = require('../services/format');
const { tablePdf } = require('../services/pdf');
const { audit } = require('../services/audit');

const router = express.Router();
const ADMIN = requireRole('superadmin', 'sub_admin');

const GROUPS = {
  user: { key: 'u.id', label: "u.display_name || COALESCE(' (' || u.personnel_no || ')', '')", title: 'Mitarbeiter' },
  subcontractor: { key: 'COALESCE(s.subcontractor_id, 0)', label: "COALESCE(sub.name, 'Hauptfirma (eigenes Personal)')", title: 'Subunternehmer' },
  object: { key: 'o.id', label: 'o.name', title: 'Objekt' },
  branch: { key: 'b.id', label: 'b.name', title: 'Filiale' },
};

async function hoursReport(user, q) {
  const group = GROUPS[q.group || 'user'];
  if (!group) throw bad('Unbekannte Gruppierung.');
  const f = shiftFilter(user, q);
  const rows = await db.many(
    `SELECT ${group.key} AS id, ${group.label} AS name,
            count(*) FILTER (WHERE s.ended_at IS NOT NULL) AS shifts,
            count(*) FILTER (WHERE s.ended_at IS NULL) AS open_shifts,
            COALESCE(sum(EXTRACT(EPOCH FROM (s.ended_at - s.started_at)) / 3600) FILTER (WHERE s.ended_at IS NOT NULL), 0) AS hours,
            count(*) FILTER (WHERE s.corrected) AS corrected,
            (SELECT count(*) FROM alerts a WHERE a.shift_id = ANY(array_agg(s.id)) AND a.type IN ('outside_radius','blocked_scan')) AS outside,
            (SELECT count(*) FROM alerts a WHERE a.shift_id = ANY(array_agg(s.id)) AND a.type = 'missed_control') AS missed
       FROM shifts s
       JOIN users u ON u.id = s.user_id
       LEFT JOIN subcontractors sub ON sub.id = s.subcontractor_id
       JOIN objects o ON o.id = s.object_id
       JOIN branches b ON b.id = o.branch_id
      WHERE ${f.where}
      GROUP BY 1, 2 ORDER BY 2`,
    f.params
  );
  const total = rows.reduce((t, r) => t + Number(r.hours), 0);
  return { group: q.group || 'user', groupTitle: group.title, from: f.from, to: f.to, rows, totalHours: total };
}

router.get('/reports/hours', ADMIN, async (req, res) => {
  res.json(await hoursReport(req.user, req.query));
});

/* ---------------- Export ---------------- */

function csv(rows, columns) {
  const esc = (val) => {
    if (val == null) return '';
    let s = String(val);
    // Schutz vor CSV-Formel-Injection in Excel
    if (/^[=+\-@\t\r]/.test(s) && !/^-?\d+([.,]\d+)?$/.test(s)) s = "'" + s;
    return /[";\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  const lines = [columns.map((c) => esc(c.header)).join(';')];
  for (const r of rows) lines.push(columns.map((c) => esc(r[c.key])).join(';'));
  return '\uFEFF' + lines.join('\r\n') + '\r\n';
}

async function companyName() {
  const c = await db.one('SELECT name FROM company WHERE id = 1');
  return c ? c.name : config.companyName;
}

function filterText(from, to) {
  return `Zeitraum ${fmtDate(from + 'T12:00:00Z')} – ${fmtDate(to + 'T12:00:00Z')}`;
}

async function buildExport(kind, user, q) {
  if (kind === 'shifts') {
    const { rows, from, to } = await listShifts(user, q);
    const data = rows.map((r) => ({
      ...r,
      start: fmtDateTime(r.started_at),
      end: r.ended_at ? fmtDateTime(r.ended_at) : 'offen',
      hours_fmt: fmtHours(r.hours),
      sub: r.subcontractor_name || 'Hauptfirma',
      flags: [r.outside_count > 0 && `${r.outside_count}× außerhalb`, r.missed_count > 0 && `${r.missed_count}× Kontrolle verpasst`,
        r.missing_checkout_count > 0 && 'Check-out fehlte', r.corrected && 'korrigiert'].filter(Boolean).join(', '),
      _color: r.outside_count > 0 || r.missed_count > 0 ? '#c0392b' : null,
    }));
    const total = rows.reduce((t, r) => t + (r.hours ? Number(r.hours) : 0), 0);
    return {
      title: 'Dienstprotokoll', from, to, rows: data, filename: 'Dienste',
      footer: `Summe abgeschlossene Dienste: ${fmtHours(total)} Std.`,
      columns: [
        { header: 'Mitarbeiter', key: 'display_name', width: 3 },
        { header: 'Pers.-Nr.', key: 'personnel_no', width: 1.4 },
        { header: 'Firma', key: 'sub', width: 3 },
        { header: 'Filiale', key: 'branch_name', width: 2.4 },
        { header: 'Objekt', key: 'object_name', width: 3.4 },
        { header: 'Beginn', key: 'start', width: 2.5 },
        { header: 'Ende', key: 'end', width: 2.5 },
        { header: 'Stunden', key: 'hours_fmt', width: 1.4, align: 'right' },
        { header: 'Kontrollen', key: 'control_count', width: 1.4, align: 'right' },
        { header: 'Auffälligkeiten', key: 'flags', width: 4, colorize: true },
      ],
    };
  }
  if (kind === 'scans') {
    const { rows, from, to } = await listScans(user, q);
    const data = rows.map((r) => ({
      ...r,
      time: fmtDateTime(r.created_at),
      type_text: SCAN_TYPES[r.type],
      sub: r.subcontractor_name || 'Hauptfirma',
      coords: `${r.lat.toFixed(6)}, ${r.lng.toFixed(6)}`,
      acc: r.accuracy_m == null ? '' : `${Math.round(r.accuracy_m)} m`,
      dist: `${Math.round(r.distance_m)} m`,
      geofence: r.inside_geofence ? 'innerhalb' : `AUSSERHALB (Radius ${r.radius_m} m)`,
      _color: r.inside_geofence ? null : '#c0392b',
    }));
    return {
      title: 'Scan-Protokoll', from, to, rows: data, filename: 'Scans',
      footer: `${rows.length} Scans`,
      columns: [
        { header: 'Zeit', key: 'time', width: 2.3 },
        { header: 'Art', key: 'type_text', width: 1.8 },
        { header: 'Mitarbeiter', key: 'display_name', width: 2.8 },
        { header: 'Firma', key: 'sub', width: 2.6 },
        { header: 'Objekt', key: 'object_name', width: 3 },
        { header: 'Kontrollpunkt', key: 'checkpoint_name', width: 2 },
        { header: 'GPS', key: 'coords', width: 2.8 },
        { header: 'Genauigk.', key: 'acc', width: 1.3, align: 'right' },
        { header: 'Entfernung', key: 'dist', width: 1.4, align: 'right' },
        { header: 'Geofence', key: 'geofence', width: 2.6, colorize: true },
      ],
      csvColumns: [
        { header: 'Zeit', key: 'time' }, { header: 'Art', key: 'type_text' }, { header: 'Mitarbeiter', key: 'display_name' },
        { header: 'Personalnummer', key: 'personnel_no' }, { header: 'Firma', key: 'sub' }, { header: 'Filiale', key: 'branch_name' },
        { header: 'Objekt', key: 'object_name' }, { header: 'Kontrollpunkt', key: 'checkpoint_name' },
        { header: 'Breitengrad', key: 'lat' }, { header: 'Längengrad', key: 'lng' }, { header: 'Genauigkeit (m)', key: 'accuracy_m' },
        { header: 'Entfernung (m)', key: 'distance_m' }, { header: 'Geofence', key: 'geofence' }, { header: 'Gerät/Browser', key: 'user_agent' },
      ],
    };
  }
  if (kind === 'hours') {
    const r = await hoursReport(user, q);
    const data = r.rows.map((x) => ({ ...x, hours_fmt: fmtHours(x.hours) }));
    return {
      title: `Stundenauswertung nach ${r.groupTitle}`, from: r.from, to: r.to, rows: data, filename: `Stunden-${r.groupTitle}`,
      footer: `Gesamt: ${fmtHours(r.totalHours)} Std.`,
      columns: [
        { header: r.groupTitle, key: 'name', width: 5 },
        { header: 'Dienste', key: 'shifts', width: 1.3, align: 'right' },
        { header: 'Stunden', key: 'hours_fmt', width: 1.5, align: 'right' },
        { header: 'offen', key: 'open_shifts', width: 1.1, align: 'right' },
        { header: 'korrigiert', key: 'corrected', width: 1.3, align: 'right' },
        { header: 'außerhalb Radius', key: 'outside', width: 1.8, align: 'right' },
        { header: 'Kontrollen verpasst', key: 'missed', width: 2, align: 'right' },
      ],
    };
  }
  throw bad('Unbekannter Export.');
}

router.get('/export/:kind.:format', ADMIN, async (req, res) => {
  const { kind, format } = req.params;
  if (!['csv', 'pdf'].includes(format)) throw bad('Unbekanntes Format.');
  const ex = await buildExport(kind, req.user, req.query);
  const name = `StegaGuard-${ex.filename}-${ex.from}_bis_${ex.to}.${format}`;
  await audit(req, 'export', kind, null, { format, from: ex.from, to: ex.to, zeilen: ex.rows.length });
  res.setHeader('Content-Disposition', `attachment; filename="${name}"`);
  if (format === 'csv') {
    // CSV mit deutschem Dezimalkomma bei Stunden
    const cols = ex.csvColumns || ex.columns.map((c) => ({ header: c.header, key: c.key }));
    return res.type('text/csv; charset=utf-8').send(csv(ex.rows, cols));
  }
  const buf = await tablePdf({
    title: ex.title, subtitle: filterText(ex.from, ex.to), columns: ex.columns, rows: ex.rows, footer: ex.footer, companyName: await companyName(),
  });
  res.type('pdf').send(buf);
});

module.exports = router;
