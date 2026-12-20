'use strict';
/**
 * Leistungsnachweis je Dienst (PDF) inkl. Soll/Ist, Kontrollgängen, Wachbuch, Fotos und Unterschriften,
 * Monatsübersicht für Kunden sowie automatischer Versand per E-Mail.
 */
const PDFDocument = require('pdfkit');
const db = require('../db');
const config = require('../config');
const mailer = require('./mailer');
const { toBuffer } = require('./pdf');
const { fmtDateTime, fmtDate, fmtTime, fmtHours } = require('./format');

const { BLACK: NAVY, RED: BRAND_RED, drawLogo } = require('./brand');
const GREY = '#5b6573';
const RED = '#c0392b';
const SEVERITY = { info: 'Info', important: 'Wichtig', critical: 'Kritisch' };

/** Auftrag zu einem Dienst: über die geplante Schicht, sonst gültiger Auftrag am Objekt. */
async function orderForShift(q, shift) {
  if (shift.planned_shift_id) {
    const r = (await q.query(
      `SELECT ord.* FROM planned_shifts p JOIN orders ord ON ord.id = p.order_id WHERE p.id = $1`, [shift.planned_shift_id])).rows[0];
    if (r) return r;
  }
  return (await q.query(
    `SELECT * FROM orders WHERE object_id = $1 AND active
        AND valid_from <= ($2::timestamptz AT TIME ZONE $3)::date
        AND (valid_to IS NULL OR valid_to >= ($2::timestamptz AT TIME ZONE $3)::date)
      ORDER BY require_signature DESC, id LIMIT 1`,
    [shift.object_id, shift.started_at, config.timezone])).rows[0] || null;
}

async function loadShiftData(shiftId) {
  const s = await db.one(
    `SELECT s.*, u.display_name, u.personnel_no, sub.name AS subcontractor_name,
            o.name AS object_name, o.address AS object_address, o.customer_id,
            cu.name AS customer_name, cu.contact_name AS customer_contact, COALESCE(cu.report_email, cu.email) AS customer_email,
            p.starts_at AS planned_start, p.ends_at AS planned_end
       FROM shifts s JOIN users u ON u.id = s.user_id
       LEFT JOIN subcontractors sub ON sub.id = s.subcontractor_id
       JOIN objects o ON o.id = s.object_id
       LEFT JOIN customers cu ON cu.id = o.customer_id
       LEFT JOIN planned_shifts p ON p.id = s.planned_shift_id
      WHERE s.id = $1`, [shiftId]);
  if (!s) return null;
  const order = await orderForShift(db, s);
  const scans = await db.many(
    `SELECT sc.type, sc.created_at, sc.distance_m, sc.inside_geofence, sc.source, cp.name AS checkpoint_name
       FROM scans sc LEFT JOIN checkpoints cp ON cp.id = sc.checkpoint_id WHERE sc.shift_id = $1 ORDER BY sc.created_at`, [shiftId]);
  const missed = await db.many(`SELECT due_at, message FROM alerts WHERE shift_id = $1 AND type = 'missed_control' ORDER BY due_at`, [shiftId]);
  const incidents = await db.many(
    `SELECT i.id, i.category, i.severity, i.text, i.created_at, u.display_name FROM incidents i LEFT JOIN users u ON u.id = i.user_id
      WHERE i.shift_id = $1 ORDER BY i.created_at`, [shiftId]);
  const photos = incidents.length
    ? await db.many('SELECT id, incident_id, mime, data FROM incident_photos WHERE incident_id = ANY($1) ORDER BY id', [incidents.map((i) => i.id)])
    : [];
  const signatures = await db.many('SELECT signer_name, signer_role, strokes, created_at FROM shift_signatures WHERE shift_id = $1 ORDER BY signer_role', [shiftId]);
  const company = await db.one('SELECT name, address, emergency_phone FROM company WHERE id = 1');
  return { s, order, scans, missed, incidents, photos, signatures, company };
}

function drawSignature(doc, sig, x, y, w, h) {
  doc.save().lineWidth(0.6).strokeColor('#c7ced8').rect(x, y, w, h).stroke().restore();
  const st = sig.strokes || {};
  const sw = st.w || 600;
  const sh = st.h || 200;
  const scale = Math.min((w - 10) / sw, (h - 10) / sh);
  const ox = x + (w - sw * scale) / 2;
  const oy = y + (h - sh * scale) / 2;
  doc.save().lineWidth(1.2).strokeColor('#1a2b6d').lineCap('round').lineJoin('round');
  for (const line of st.strokes || []) {
    if (!line.length) continue;
    doc.moveTo(ox + line[0][0] * scale, oy + line[0][1] * scale);
    if (line.length === 1) doc.lineTo(ox + line[0][0] * scale + 0.5, oy + line[0][1] * scale + 0.5);
    for (let i = 1; i < line.length; i++) doc.lineTo(ox + line[i][0] * scale, oy + line[i][1] * scale);
    doc.stroke();
  }
  doc.restore();
}

function header(doc, company, title) {
  const W = doc.page.width;
  drawLogo(doc, 40, 34, 110, 50);
  doc.fillColor(NAVY).font('Helvetica-Bold').fontSize(12).text(company.name, 170, 40, { width: W - 210, align: 'right' });
  doc.font('Helvetica').fontSize(8).fillColor(GREY).text(company.address || '', 170, 56, { width: W - 210, align: 'right' });
  doc.moveTo(40, 92).lineTo(W - 40, 92).strokeColor(BRAND_RED).lineWidth(1.5).stroke();
  doc.fillColor(NAVY).font('Helvetica-Bold').fontSize(17).text(title, 40, 104);
}

function kv(doc, rows, x, y, labelW, valueW) {
  let yy = y;
  for (const [k, val, color] of rows) {
    doc.font('Helvetica').fontSize(9).fillColor(GREY).text(k, x, yy, { width: labelW });
    doc.font('Helvetica-Bold').fontSize(9).fillColor(color || '#1f2a37').text(val || '–', x + labelW, yy, { width: valueW });
    yy = Math.max(doc.y, yy + 12) + 2;
  }
  return yy;
}

function ensure(doc, need) {
  if (doc.y + need > doc.page.height - 60) {
    doc.addPage();
    doc.y = 50;
  }
}

function section(doc, title) {
  ensure(doc, 40);
  doc.moveDown(0.6);
  doc.font('Helvetica-Bold').fontSize(11).fillColor(NAVY).text(title, 40, doc.y);
  doc.moveTo(40, doc.y + 2).lineTo(doc.page.width - 40, doc.y + 2).strokeColor('#d5dbe3').lineWidth(0.7).stroke();
  doc.y += 6;
}

/** PDF-Leistungsnachweis für einen Dienst. */
async function shiftReportPdf(shiftId) {
  const d = await loadShiftData(shiftId);
  if (!d) return null;
  const { s, order, scans, missed, incidents, photos, signatures, company } = d;
  const doc = new PDFDocument({ size: 'A4', margin: 40, bufferPages: true, info: { Title: `Leistungsnachweis ${s.object_name} ${fmtDate(s.started_at)}`, Author: company.name } });
  const W = doc.page.width;
  header(doc, company, 'Leistungsnachweis / Wachbericht');
  doc.font('Helvetica').fontSize(9).fillColor(GREY).text(`Bericht-Nr. ${s.id}  ·  erstellt ${fmtDateTime(new Date())}`, 40, doc.y + 2);

  const hours = s.ended_at ? (new Date(s.ended_at) - new Date(s.started_at)) / 3600000 : null;
  let y = doc.y + 12;
  const colW = (W - 80) / 2;
  const y1 = kv(doc, [
    ['Kunde', s.customer_name],
    ['Objekt', s.object_name],
    ['Adresse', s.object_address],
    ['Auftrag', order ? order.title : null],
  ], 40, y, 70, colW - 80);
  const lateMin = s.planned_start ? Math.round((new Date(s.started_at) - new Date(s.planned_start)) / 60000) : null;
  const earlyMin = s.planned_end && s.ended_at ? Math.round((new Date(s.planned_end) - new Date(s.ended_at)) / 60000) : null;
  const y2 = kv(doc, [
    ['Wachperson', `${s.display_name}${s.personnel_no ? ` (${s.personnel_no})` : ''}`],
    ['Soll', s.planned_start ? `${fmtDateTime(s.planned_start)} – ${fmtTime(s.planned_end)}` : 'keine Planung'],
    ['Ist', `${fmtDateTime(s.started_at)} – ${s.ended_at ? fmtTime(s.ended_at) : 'läuft'}`,
      (lateMin != null && lateMin > 10) || (earlyMin != null && earlyMin > 15) ? RED : null],
    ['Dauer', hours != null ? `${fmtHours(hours)} Std.` : '–'],
  ], 40 + colW, y, 70, colW - 80);
  doc.y = Math.max(y1, y2);
  const notes = [];
  if (lateMin != null && lateMin > 10) notes.push(`Dienstbeginn ${lateMin} Min. nach Soll`);
  if (earlyMin != null && earlyMin > 15) notes.push(`Dienstende ${earlyMin} Min. vor Soll`);
  if (s.manual) notes.push(`Dienst ohne Scan von der Leitstelle nachgetragen: ${s.manual_reason}`);
  else if (s.corrected) notes.push(`Zeiten nachträglich durch die Einsatzleitung korrigiert${s.note ? `: ${s.note}` : ''}`);
  if (scans.some((x) => x.source && x.source !== 'app')) notes.push('Mindestens ein Scan erfolgte mit PIN über ein Ersatzgerät (Kollegen-Handy/Stempel-Terminal)');
  if (notes.length) doc.font('Helvetica').fontSize(8.5).fillColor(RED).text(notes.join('  ·  '), 40, doc.y + 2, { width: W - 80 });

  if (order && order.scope) {
    section(doc, 'Leistungsumfang');
    doc.font('Helvetica').fontSize(9).fillColor('#1f2a37').text(order.scope, 40, doc.y, { width: W - 80 });
  }

  // Kontrollgänge
  const controls = scans.filter((x) => x.type === 'control');
  section(doc, `Kontrollgänge (${controls.length} durchgeführt${missed.length ? `, ${missed.length} verpasst` : ''})`);
  doc.font('Helvetica').fontSize(8.5);
  const timeline = [
    ...scans.map((x) => ({ at: x.created_at, text: (x.type === 'check_in' ? 'Dienstbeginn (QR + GPS)' : x.type === 'check_out' ? 'Dienstende (QR + GPS)' : `Kontrollscan${x.checkpoint_name ? ` – ${x.checkpoint_name}` : ''}`) + (x.source && x.source !== 'app' ? ' – Ersatzgerät/PIN' : ''), warn: !x.inside_geofence ? `außerhalb Radius (${x.distance_m} m)` : null })),
    ...missed.map((m) => ({ at: m.due_at, text: 'Kontrollgang nicht durchgeführt', warn: 'verpasst', red: true })),
  ].sort((a, b) => new Date(a.at) - new Date(b.at));
  const cols = 3;
  const cw = (W - 80) / cols;
  const rowsPerCol = Math.ceil(timeline.length / cols);
  const startY = doc.y;
  let maxY = startY;
  timeline.forEach((e, i) => {
    const c = Math.floor(i / Math.max(rowsPerCol, 1));
    const r = i % Math.max(rowsPerCol, 1);
    const yy = startY + r * 12;
    if (yy > doc.page.height - 80) return;
    doc.fillColor(e.red ? RED : '#1f2a37').text(`${fmtTime(e.at)}  ${e.text}${e.warn && !e.red ? ` (${e.warn})` : ''}`, 40 + c * cw, yy, { width: cw - 6, lineBreak: false, ellipsis: true });
    maxY = Math.max(maxY, yy + 12);
  });
  doc.y = maxY + 2;

  // Wachbuch
  section(doc, `Wachbuch / Vorkommnisse (${incidents.length})`);
  if (!incidents.length) doc.font('Helvetica').fontSize(9).fillColor(GREY).text('Keine besonderen Vorkommnisse.', 40, doc.y);
  for (const i of incidents) {
    ensure(doc, 40);
    doc.font('Helvetica-Bold').fontSize(9).fillColor(i.severity === 'critical' ? RED : NAVY)
      .text(`${fmtTime(i.created_at)}  ${i.category}  ·  ${SEVERITY[i.severity]}`, 40, doc.y + 2);
    doc.font('Helvetica').fontSize(9).fillColor('#1f2a37').text(i.text, 40, doc.y + 1, { width: W - 80 });
    const ph = photos.filter((p) => p.incident_id === i.id);
    if (ph.length) {
      ensure(doc, 110);
      let x = 40;
      const yy = doc.y + 4;
      for (const p of ph) {
        try {
          doc.image(p.data, x, yy, { fit: [130, 100] });
          x += 138;
        } catch { /* nicht darstellbares Bild überspringen */ }
      }
      doc.y = yy + 104;
    }
  }

  // Unterschriften
  section(doc, 'Bestätigung');
  ensure(doc, 120);
  const sy = doc.y + 4;
  const sigW = (W - 100) / 2;
  const slots = [['guard', 'Wachperson'], ['customer', 'Kunde / Auftraggeber']];
  slots.forEach(([role, label], idx) => {
    const x = 40 + idx * (sigW + 20);
    const sig = signatures.find((g) => g.signer_role === role);
    if (sig) drawSignature(doc, sig, x, sy, sigW, 70);
    else {
      doc.save().lineWidth(0.6).strokeColor('#c7ced8').rect(x, sy, sigW, 70).stroke().restore();
      const t = role === 'guard' ? 'digital bestätigt per QR-Code + GPS' : s.signature_skipped_reason ? 'nicht unterschrieben' : '';
      if (t) doc.font('Helvetica-Oblique').fontSize(9).fillColor('#9aa4b2').text(t, x, sy + 30, { width: sigW, align: 'center' });
    }
    doc.font('Helvetica').fontSize(8).fillColor(GREY).text(
      sig ? `${label}: ${sig.signer_name}, ${fmtDateTime(sig.created_at)}` : role === 'guard' ? `${label}: ${s.display_name} (bestätigt durch QR-/GPS-Scan)` : `${label}: ${s.signature_skipped_reason ? `nicht unterschrieben – ${s.signature_skipped_reason}` : 'keine Unterschrift'}`,
      x, sy + 74, { width: sigW });
  });
  doc.y = sy + 100;
  doc.font('Helvetica').fontSize(7.5).fillColor('#9aa4b2').text(
    'Zeiten sind Serverzeiten des Kontrollsystems StegaGuard. Dienstbeginn, Kontrollgänge und Dienstende wurden per QR-Code am Objekt und GPS-Standort erfasst.',
    40, doc.y, { width: W - 80 });

  const range = doc.bufferedPageRange();
  for (let i = range.start; i < range.start + range.count; i++) {
    doc.switchToPage(i);
    doc.page.margins.bottom = 0;
    doc.font('Helvetica').fontSize(7).fillColor('#9aa4b2').text(`Seite ${i + 1} von ${range.count}  ·  ${company.name}  ·  StegaGuard`, 40, doc.page.height - 28, { width: W - 80, align: 'center', lineBreak: false });
  }
  return { buffer: await toBuffer(doc), data: d };
}

/** Monatsübersicht für einen Kunden (Querformat-Tabelle mit Soll/Ist). */
async function monthRows(customerId, month) {
  return db.many(
    `SELECT s.id, s.started_at, s.ended_at, s.corrected, u.display_name, o.name AS object_name,
            p.starts_at AS planned_start, p.ends_at AS planned_end,
            CASE WHEN s.ended_at IS NULL THEN NULL ELSE EXTRACT(EPOCH FROM (s.ended_at - s.started_at)) / 3600 END AS hours,
            (SELECT count(*) FROM scans sc WHERE sc.shift_id = s.id AND sc.type = 'control') AS control_count,
            (SELECT count(*) FROM alerts a WHERE a.shift_id = s.id AND a.type = 'missed_control') AS missed_count,
            (SELECT count(*) FROM incidents i WHERE i.shift_id = s.id) AS incident_count,
            EXISTS (SELECT 1 FROM shift_signatures g WHERE g.shift_id = s.id AND g.signer_role = 'customer') AS signed
       FROM shifts s JOIN objects o ON o.id = s.object_id JOIN users u ON u.id = s.user_id
       LEFT JOIN planned_shifts p ON p.id = s.planned_shift_id
      WHERE o.customer_id = $1
        AND s.started_at >= ($2::date)::timestamp AT TIME ZONE $3
        AND s.started_at < (($2::date + interval '1 month')::timestamp) AT TIME ZONE $3
      ORDER BY s.started_at`,
    [customerId, month, config.timezone]
  );
}

/** Versendet den Leistungsnachweis eines Dienstes, sofern der Auftrag das vorsieht. */
async function sendShiftReport(shiftId, { force = false } = {}) {
  const r = await shiftReportPdf(shiftId);
  if (!r) return { sent: false, reason: 'Dienst nicht gefunden.' };
  const { s, order } = r.data;
  if (!force && order && order.report_mode === 'none') return { sent: false, reason: 'Für diesen Auftrag ist kein Berichtsversand vorgesehen.' };
  if (!s.customer_id) return { sent: false, reason: 'Dem Objekt ist kein Kunde zugeordnet.' };
  let result;
  try {
    result = await mailer.send({
      to: s.customer_email,
      subject: `Leistungsnachweis ${s.object_name} – ${fmtDate(s.started_at)}`,
      text: `Guten Tag${s.customer_contact ? ` ${s.customer_contact}` : ''},\n\nanbei erhalten Sie den Leistungsnachweis für den Wachdienst im Objekt „${s.object_name}“ ` +
        `am ${fmtDate(s.started_at)} (${fmtTime(s.started_at)}–${s.ended_at ? fmtTime(s.ended_at) : 'laufend'} Uhr, Wachperson: ${s.display_name}).\n\n` +
        `Alle Berichte finden Sie auch im Kundenportal: ${config.publicUrl}\n\nMit freundlichen Grüßen\n${r.data.company.name}`,
      attachments: [{ filename: `Leistungsnachweis_${s.id}.pdf`, content: r.buffer, contentType: 'application/pdf' }],
    });
  } catch (e) {
    result = { sent: false, reason: `Versand fehlgeschlagen: ${e.message}` };
  }
  if (result.sent) {
    await db.query('UPDATE shifts SET report_sent_at = now(), report_sent_to = $2, report_error = NULL WHERE id = $1', [shiftId, s.customer_email]);
  } else {
    await db.query('UPDATE shifts SET report_error = $2 WHERE id = $1', [shiftId, result.reason]);
  }
  return result;
}

// Versand im Hintergrund, damit der Scan nicht auf den Mailserver warten muss
const pending = new Set();
function queueReport(shiftId) {
  const p = sendShiftReport(shiftId)
    .catch((e) => console.error('Berichtsversand fehlgeschlagen:', e.message))
    .finally(() => pending.delete(p));
  pending.add(p);
  return p;
}
async function flushReports() {
  await Promise.all([...pending]);
}

/**
 * Nach Check-out: Muss noch unterschrieben werden? Sonst soll der Bericht direkt versendet werden.
 * Liefert Info für die App.
 */
async function afterCheckout(q, shift) {
  const order = await orderForShift(q, shift);
  const needsSignature = !!(order && order.require_signature);
  const reportMode = order ? order.report_mode : 'shift';
  // Versand erst nach dem Commit auslösen (sendNow), sonst sieht der Bericht den Dienst noch offen
  return { needsSignature, reportMode, shiftId: shift.id, sendNow: !needsSignature && reportMode !== 'none' };
}

module.exports = { shiftReportPdf, sendShiftReport, queueReport, flushReports, afterCheckout, orderForShift, monthRows, drawSignature, header };
