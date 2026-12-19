// Verwaltungsoberfläche: Layout, Navigation, Routing
import { html, noHttpsNotice } from '../ui.js';
import { router, logout } from '../app.js';
import { accountView } from './shared.js';

export function mountAdmin(app, me) {
  const sup = me.role === 'superadmin';
  const nav = [
    ['/dashboard', '📊', 'Live-Übersicht'],
    ['/alerts', '⚠️', 'Warnungen'],
    ['/protocol', '📋', 'Protokoll'],
    ['/reports', '⏱️', 'Stunden'],
    null,
    ['/objects', '🏢', 'Objekte'],
    sup && ['/branches', '📍', 'Filialen'],
    sup && ['/subcontractors', '🤝', 'Subunternehmer'],
    ['/users', '👥', sup ? 'Benutzer' : 'Mitarbeiter'],
    null,
    ['/qr-print', '🖨️', 'QR-Druckansicht'],
    sup && ['/audit', '🧾', 'Audit-Log'],
    sup && ['/settings', '⚙️', 'Einstellungen'],
    ['/account', '👤', 'Mein Konto'],
  ];
  app.innerHTML = String(html`
    <div class="admin-shell">
      <aside class="sidebar" id="sidebar">
        <div class="brand"><img src="/icons/icon.svg" alt="" width="32" height="32"><div><span>StegaGuard</span><small>${me.subcontractorName || me.companyName}</small></div></div>
        <nav>${nav.map((n) => (n === null ? html`<hr>` : n ? html`<a href="#${n[0]}" data-nav="${n[0]}" data-title="${n[2]}"><span class="ico">${n[1]}</span>${n[2]}</a>` : ''))}</nav>
        <div class="sidebar-foot">
          <div class="who">${me.displayName}<small>${me.role === 'superadmin' ? 'Superadmin' : 'Subunternehmer-Admin'}</small></div>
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
    [/^\/objects$/, lazy('./objects.js', 'objectsView')],
    [/^\/objects\/(new|\d+)$/, lazy('./objects.js', 'objectEditView')],
    [/^\/branches$/, lazy('./manage.js', 'branchesView')],
    [/^\/subcontractors$/, lazy('./manage.js', 'subcontractorsView')],
    [/^\/users$/, lazy('./manage.js', 'usersView')],
    [/^\/settings$/, lazy('./manage.js', 'settingsView')],
    [/^\/audit$/, lazy('./manage.js', 'auditView')],
    [/^\/qr-print$/, lazy('./manage.js', 'qrPrintView')],
    [/^\/account$/, () => accountView(main, me)],
  ], '/dashboard');
}
