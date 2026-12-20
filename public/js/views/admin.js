// Verwaltungsoberfläche: Layout, Navigation, Routing
import { html, noHttpsNotice, fmtTime, toast, ROLES } from '../ui.js';
import { get, post } from '../api.js';
import { router, logout } from '../app.js';
import { accountView } from './shared.js';

export function mountAdmin(app, me) {
  const sup = me.role === 'superadmin';
  const nav = [
    ['/dashboard', '📊', 'Live-Übersicht'],
    ['/alerts', '⚠️', 'Warnungen'],
    ['/protocol', '📋', 'Protokoll'],
    ['/reports', '⏱️', 'Stunden'],
    ['/plan', '📅', 'Dienstplan'],
    ['/logbook', '📓', 'Wachbuch'],
    ['/keys', '🔑', 'Schlüssel'],
    ['/staff', '🪪', 'Personal & §34a'],
    sup && ['/billing', '💶', 'Abrechnung'],
    null,
    sup && ['/customers', '🧾', 'Kunden & Aufträge'],
    ['/objects', '🏢', 'Objekte'],
    sup && ['/branches', '📍', 'Filialen'],
    sup && ['/subcontractors', '🤝', 'Subunternehmer'],
    ['/users', '👥', sup ? 'Benutzer' : 'Mitarbeiter'],
    null,
    ['/qr-print', '🖨️', 'QR-Druckansicht'],
    ['/terminal', '📟', 'Stempel-Terminal'],
    sup && ['/audit', '🧾', 'Audit-Log'],
    sup && ['/trackers', '📡', 'GPS-Tracker'],
    sup && ['/settings', '⚙️', 'Einstellungen'],
    ['/account', '👤', 'Mein Konto'],
  ];
  app.innerHTML = String(html`
    <div class="admin-shell">
      <aside class="sidebar" id="sidebar">
        <div class="brand"><img class="brand-logo" src="/brand/logo-light.png" alt="Stega Sicherheit"><small>StegaGuard · ${me.subcontractorName || (me.branchName ? `Filiale ${me.branchName}` : me.companyName)}</small></div>
        <nav>${nav.map((n) => (n === null ? html`<hr>` : n ? html`<a href="#${n[0]}" data-nav="${n[0]}" data-title="${n[2]}"><span class="ico">${n[1]}</span>${n[2]}</a>` : ''))}</nav>
        <div class="sidebar-foot">
          <div class="who">${me.displayName}<small>${ROLES[me.role] || me.role}</small></div>
          <button class="btn btn-sm" id="logout">Abmelden</button>
        </div>
      </aside>
      <div class="admin-main">
        <header class="topbar">
          <button class="icon-btn menu-btn" id="menu" aria-label="Menü">☰</button>
          <h1 id="page-title">StegaGuard</h1>
          ${me.demoMode ? html`<span class="badge orange">DEMO</span>` : ''}
        </header>
        <div class="content content-banner">${noHttpsNotice()}</div>
        <main id="admin-main" class="content"></main>
      </div>
      <div class="sidebar-backdrop" id="sb-back"></div>
    </div>`);
  const main = app.querySelector('#admin-main');
  const sb = app.querySelector('#sidebar');
  const toggle = (open) => app.querySelector('.admin-shell').classList.toggle('menu-open', open);
  app.querySelector('#menu').onclick = () => toggle(true);
  app.querySelector('#sb-back').onclick = () => toggle(false);
  app.querySelector('#logout').onclick = logout;
  window.addEventListener('sg:route', (e) => {
    toggle(false);
    let title = 'StegaGuard';
    sb.querySelectorAll('[data-nav]').forEach((a) => {
      const active = e.detail.startsWith(a.dataset.nav);
      a.classList.toggle('active', active);
      if (active) title = a.dataset.title;
    });
    app.querySelector('#page-title').textContent = title;
  });

  const lazy = (mod, fn) => async (...args) => (await import(mod))[fn](main, me, ...args);
  router([
    [/^\/dashboard$/, lazy('./dashboard.js', 'dashboardView')],
    [/^\/alerts$/, lazy('./dashboard.js', 'alertsView')],
    [/^\/protocol$/, lazy('./protocol.js', 'protocolView')],
    [/^\/reports$/, lazy('./protocol.js', 'reportsView')],
    [/^\/plan$/, lazy('./plan.js', 'planView')],
    [/^\/logbook$/, lazy('./logbook.js', 'logbookView')],
    [/^\/staff$/, lazy('./staff.js', 'staffView')],
    [/^\/billing$/, lazy('./billing.js', 'billingView')],
    [/^\/customers$/, lazy('./customers.js', 'customersView')],
    [/^\/objects$/, lazy('./objects.js', 'objectsView')],
    [/^\/objects\/(new|\d+)$/, lazy('./objects.js', 'objectEditView')],
    [/^\/branches$/, lazy('./manage.js', 'branchesView')],
    [/^\/subcontractors$/, lazy('./manage.js', 'subcontractorsView')],
    [/^\/users$/, lazy('./manage.js', 'usersView')],
    [/^\/settings$/, lazy('./manage.js', 'settingsView')],
    [/^\/audit$/, lazy('./manage.js', 'auditView')],
    [/^\/qr-print$/, lazy('./manage.js', 'qrPrintView')],
    [/^\/keys$/, lazy('./keys.js', 'keysAdminView')],
    [/^\/trackers$/, lazy('./trackers.js', 'trackersView')],
    [/^\/terminal$/, lazy('./terminal.js', 'terminalView')],
    [/^\/terminal\/scan\/(check_in|check_out|control)$/, async (a) => (await import('./employee.js')).terminalScan(main, a)],
    [/^\/account$/, () => accountView(main, me)],
  ], '/dashboard');
  watchSos(app);
}

/* ---------- Notruf-Überwachung: rotes Vollbild-Banner mit Ton, bis quittiert ---------- */
let sosTimer = null;
function watchSos(app) {
  clearInterval(sosTimer);
  const box = document.createElement('div');
  box.className = 'sos-overlay';
  box.hidden = true;
  document.body.appendChild(box);
  let audioCtx = null;
  const beep = () => {
    try {
      audioCtx = audioCtx || new (window.AudioContext || window.webkitAudioContext)();
      const o = audioCtx.createOscillator();
      const g = audioCtx.createGain();
      o.type = 'square';
      o.frequency.value = 880;
      g.gain.value = 0.08;
      o.connect(g).connect(audioCtx.destination);
      o.start();
      o.stop(audioCtx.currentTime + 0.35);
    } catch { /* Ton erst nach Benutzerinteraktion möglich */ }
  };
  const check = async () => {
    if (!document.body.contains(app.querySelector('.admin-shell'))) { clearInterval(sosTimer); box.remove(); return; }
    let list;
    try { list = await get('/alerts/sos-open'); } catch { return; }
    if (!list.length) { box.hidden = true; return; }
    box.hidden = false;
    const onlyWelfare = list.every((a) => a.type === 'welfare');
    box.innerHTML = String(html`<div class="sos-box" role="alertdialog" aria-label="Notruf">
      <h2>${onlyWelfare ? '⏱️ KEINE RÜCKMELDUNG' : '🚨 NOTRUF'}</h2>
      ${list.map((a) => html`<div class="sos-item">
        ${a.type === 'welfare' ? html`<div class="sos-kind">Alleinarbeit: Lebenszeichen ausgeblieben</div>` : html`<div class="sos-kind">Notruf-Knopf gedrückt</div>`}
        <div><b>${a.display_name || 'Unbekannt'}</b>${a.personnel_no ? ` (${a.personnel_no})` : ''} · ${a.type === 'welfare' ? 'gemeldet' : 'ausgelöst'} ${fmtTime(a.created_at)} Uhr</div>
        ${a.type === 'welfare' ? html`<div class="small">${a.message}</div>` : ''}
        <div>${a.object_name ? html`${a.object_name}${a.object_address ? `, ${a.object_address}` : ''}` : 'nicht im Dienst / Objekt unbekannt'}</div>
        <div class="sos-actions">
          ${a.lat != null ? html`<a class="btn" target="_blank" rel="noopener" href="https://www.openstreetmap.org/?mlat=${a.lat}&mlon=${a.lng}#map=18/${a.lat}/${a.lng}">📍 ${a.type === 'welfare' ? 'letzter Scan-Standort' : 'Standort'} (± ${Math.round(a.accuracy_m || 0)} m)</a>` : html`<span class="muted">kein Standort</span>`}
          ${a.phone ? html`<a class="btn" href="tel:${a.phone.replace(/[^\d+]/g, '')}">📞 ${a.phone}</a>` : ''}
          <button class="btn btn-danger" data-sos-ack="${a.id}">Übernommen – quittieren</button>
        </div></div>`)}
      <p class="small">Bei Gefahr für Leib und Leben: 110 / 112 verständigen.</p></div>`);
    beep();
  };
  box.addEventListener('click', async (e) => {
    const b = e.target.closest('[data-sos-ack]');
    if (!b) return;
    await post(`/alerts/${b.dataset.sosAck}/ack`).then(() => { toast('Alarm quittiert.', 'success'); check(); }).catch((er) => toast(er.message, 'error'));
  });
  check();
  sosTimer = setInterval(check, 10000);
}
