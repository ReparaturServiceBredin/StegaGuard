// StegaGuard – Einstiegspunkt: Sitzung prüfen, Gates (Passwort, Datenschutz), Routing
import { get, post } from './api.js';
import { html, toast } from './ui.js';
import { renderLogin } from './views/login.js';

const app = document.getElementById('app');
export const state = { me: null, cleanup: null };

if ('serviceWorker' in navigator) {
  window.addEventListener('load', () => navigator.serviceWorker.register('/sw.js').catch(() => {}));
}

window.addEventListener('sg:unauthorized', () => {
  if (state.me) {
    state.me = null;
    toast('Sitzung abgelaufen – bitte erneut anmelden.', 'warn');
    start();
  }
});

// QR-Codes enthalten /s/<token>. Den Code merken und zur App-Startseite wechseln.
function captureScanLink() {
  const m = location.pathname.match(/^\/s\/([A-Za-z0-9_.-]+)$/);
  if (m) {
    sessionStorage.setItem('sg_pending_code', location.href);
    history.replaceState(null, '', '/#/scan/auto');
  }
}

export async function start() {
  captureScanLink();
  if (state.cleanup) { try { state.cleanup(); } catch {} state.cleanup = null; }
  try {
    state.me = await get('/me');
  } catch (e) {
    if (e.status === 401) {
      state.me = null;
      return renderLogin(app, start);
    }
    app.innerHTML = String(html`<div class="center-page"><div class="card"><h2>Verbindungsfehler</h2><p>${e.message}</p>
      <button class="btn btn-primary" id="retry">Erneut versuchen</button></div></div>`);
    document.getElementById('retry').onclick = start;
    return;
  }
  const me = state.me;
  if (me.mustChangePassword) {
    const { renderPasswordGate } = await import('./views/login.js');
    return renderPasswordGate(app, me, start);
  }
  if (me.role === 'employee' && !me.privacyAccepted) {
    const { renderPrivacyGate } = await import('./views/login.js');
    return renderPrivacyGate(app, me, start);
  }
  if (me.role === 'employee') {
    const { mountEmployee } = await import('./views/employee.js');
    mountEmployee(app, me);
  } else if (me.role === 'customer') {
    const { mountPortal } = await import('./views/portal.js');
    mountPortal(app, me);
  } else {
    const { mountAdmin } = await import('./views/admin.js');
    mountAdmin(app, me);
  }
}

export async function logout() {
  await post('/auth/logout').catch(() => {});
  state.me = null;
  location.hash = '';
  start();
}

/** Einfacher Hash-Router. routes: [[RegExp, (params) => cleanup?]] */
export function router(routes, fallback) {
  const run = async () => {
    if (state.cleanup) { try { state.cleanup(); } catch {} state.cleanup = null; }
    const path = location.hash.replace(/^#/, '') || '/';
    for (const [re, fn] of routes) {
      const m = path.match(re);
      if (m) {
        const c = await fn(...m.slice(1).map(decodeURIComponent));
        if (typeof c === 'function') state.cleanup = c;
        window.dispatchEvent(new CustomEvent('sg:route', { detail: path }));
        return;
      }
    }
    location.hash = fallback;
  };
  window.onhashchange = run;
  run();
}

start();
