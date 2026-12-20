'use strict';
const config = require('../config');

const tz = config.timezone;
const dt = new Intl.DateTimeFormat('de-DE', { timeZone: tz, day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' });
const d = new Intl.DateTimeFormat('de-DE', { timeZone: tz, day: '2-digit', month: '2-digit', year: 'numeric' });
const t = new Intl.DateTimeFormat('de-DE', { timeZone: tz, hour: '2-digit', minute: '2-digit' });

const fmtDateTime = (v) => (v ? dt.format(new Date(v)) : '');
const fmtDate = (v) => (v ? d.format(new Date(v)) : '');
const fmtTime = (v) => (v ? t.format(new Date(v)) : '');
const fmtMoney = (n) => (n == null ? '' : Number(n).toLocaleString('de-DE', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) + ' €');
const fmtHours = (h) => (h == null ? '' : Number(h).toLocaleString('de-DE', { minimumFractionDigits: 2, maximumFractionDigits: 2 }));

const SCAN_TYPES = { check_in: 'Dienstbeginn', check_out: 'Dienstende', control: 'Kontrollscan' };
const ALERT_TYPES = {
  outside_radius: 'Außerhalb des Radius',
  missed_control: 'Kontrollgang verpasst',
  missing_checkout: 'Check-out fehlt',
  blocked_scan: 'Scan blockiert (außerhalb)',
  no_show: 'Dienst nicht angetreten',
  sos: 'NOTRUF',
  incident: 'Kritisches Ereignis',
  qualification: 'Qualifikation / Nachweis',
  welfare: 'Keine Rückmeldung (Alleinarbeit)',
  absence: 'Abwesenheit / Krankmeldung',
  keys: 'Schlüssel nicht übergeben',
  manual_entry: 'Dienst nachgetragen',
  tracker: 'GPS-Tracker',
};
const ROLES = { superadmin: 'Superadmin', branch_admin: 'Filialleiter', sub_admin: 'Subunternehmer-Admin', employee: 'Mitarbeiter', customer: 'Kunde (Portal)' };

module.exports = { fmtMoney, fmtDateTime, fmtDate, fmtTime, fmtHours, SCAN_TYPES, ALERT_TYPES, ROLES };
