'use strict';
// Zugangsdaten der Demo-Konten (werden vom Seed angelegt und auf der Login-Seite angezeigt,
// sofern SHOW_DEMO_LOGINS=true). In Produktion DEMO_MODE und SHOW_DEMO_LOGINS abschalten!
const DEMO_PASSWORD = 'Demo2026!';
const DEMO_LOGINS = [
  { role: 'Superadmin (Inhaber)', username: 'admin', password: DEMO_PASSWORD },
  { role: 'Subunternehmer-Admin (Nordwacht)', username: 'nordwacht', password: DEMO_PASSWORD },
  { role: 'Subunternehmer-Admin (Neckar Security)', username: 'neckarsec', password: DEMO_PASSWORD },
  { role: 'Mitarbeiter Hauptfirma', username: 'm.schneider', password: DEMO_PASSWORD },
  { role: 'Mitarbeiter Subunternehmer', username: 'l.wagner', password: DEMO_PASSWORD },
  { role: 'Kunde (Kundenportal Müller Logistik)', username: 'kunde.mueller', password: DEMO_PASSWORD },
];
module.exports = { DEMO_PASSWORD, DEMO_LOGINS };
