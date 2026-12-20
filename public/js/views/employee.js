// Mobil-Ansicht für Wachpersonal: Dienststatus, QR-Scan mit GPS, Kontrollgänge, Historie
import { get, post } from '../api.js';
import { html, raw, toast, noHttpsNotice, on, modal, confirmDialog, formData, submitting, loadScript, fmtTime, fmtDateTime, fmtDate, fmtHours, fmtDuration, fmtMinutes, SCAN_TYPES, emptyState, badge, isoDate } from '../ui.js';
import { router, logout, start, state } from '../app.js';
import { accountView } from './shared.js';
import { terminalView } from './terminal.js';
import { myKeysView } from './keys.js';
import { planView, logbookView, signoffView, sosView } from './employee-extra.js';

let root;
let me;

export function mountEmployee(app, user) {
  me = user;
  app.innerHTML = String(html`
    <div class="emp-shell">
      <header class="emp-head">
        <div class="brand"><img class="brand-logo" src="/brand/logo-light.png" alt="Stega Sicherheit"></div>
        <div class="emp-user">${me.displayName}${me.subcontractorName ? html`<small>${me.subcontractorName}</small>` : ''}</div>
        <a class="sos-btn" href="#/sos" aria-label="Notruf">SOS</a>
      </header>
      <div class="emp-banner">${noHttpsNotice(true)}</div>
      <main id="emp-main" class="emp-main"></main>
      <nav class="emp-nav">
        <a href="#/" data-nav="/"><span>🛡️</span>Dienst</a>
        <a href="#/plan" data-nav="/plan"><span>📅</span>Plan</a>
        <a href="#/history" data-nav="/history"><span>🕘</span>Historie</a>
        <a href="#/account" data-nav="/account"><span>👤</span>Konto</a>
      </nav>
    </div>`);
  root = app.querySelector('#emp-main');
  window.addEventListener('sg:route', (e) => {
    app.querySelectorAll('[data-nav]').forEach((a) => {
      const p = a.dataset.nav;
      a.classList.toggle('active', p === '/' ? e.detail === '/' || e.detail.startsWith('/scan') : e.detail.startsWith(p));
    });
  });
  router([
    [/^\/$/, home],
    [/^\/scan\/(check_in|check_out|control|auto)$/, scanView],
    [/^\/history$/, history],
    [/^\/plan$/, () => planView(root)],
    [/^\/logbook$/, () => logbookView(root)],
    [/^\/signoff\/(\d+)$/, (id) => signoffView(root, id)],
    [/^\/sos$/, () => sosView(root, me)],
    [/^\/keys$/, () => myKeysView(root)],
    [/^\/terminal$/, () => terminalView(root, me)],
    [/^\/terminal\/scan\/(check_in|check_out|control)$/, (a) => terminalScan(root, a)],
    [/^\/account$/, () => accountView(root, me)],
  ], '/');
}

/* ======================= Startseite / Dienststatus ======================= */

async function home() {
  // Bei Selbst-Aktualisierung (Timer, Sichtbarkeit) alte Timer/Overlays zuerst beenden
  if (state.cleanup) { try { state.cleanup(); } catch {} state.cleanup = null; }
  root.innerHTML = '<div class="loading"><div class="spinner"></div></div>';
  let st;
  try {
    st = await get('/my/status');
  } catch (e) {
    root.innerHTML = String(html`<div class="card error-card"><p>${e.message}</p><button class="btn" id="reload">Neu laden</button></div>`);
    root.querySelector('#reload').onclick = () => location.reload();
    return;
  }
  const offset = new Date(st.serverTime).getTime() - Date.now();
  const now = () => Date.now() + offset;
  const s = st.shift;

  if (!s) {
    const recent = await get('/my/shifts', { days: 2 }).catch(() => ({ shifts: [] }));
    const pending = recent.shifts.filter((x) => x.needs_signoff);
    const n = st.nextPlanned;
    root.innerHTML = String(html`
      <section class="duty-off">
        <div class="status-pill off">Nicht im Dienst</div>
        ${pending.map((x) => html`<a class="card warn-card link-card" href="#/signoff/${x.id}">✍️ <b>Unterschrift ausstehend:</b> ${x.object_name}, ${fmtDate(x.started_at)} – jetzt abschließen ›</a>`)}
        ${n ? html`<div class="card next-card"><small>Nächste Schicht</small><strong>${n.object_name}</strong>
          <span>${fmtDate(n.starts_at)} · ${fmtTime(n.starts_at)}–${fmtTime(n.ends_at)} Uhr</span>${n.object_address ? html`<small class="muted">${n.object_address}</small>` : ''}</div>` : ''}
        <button class="big-btn start" data-go="check_in"><span class="big-ico">▶</span>Dienst beginnen</button>
        <p class="muted center">Am Objekt den QR-Code scannen. Ihr Standort wird nur im Moment des Scans erfasst.</p>
        <a class="btn btn-block terminal-link" href="#/terminal">📱 Für einen Kollegen stempeln (Handy-Akku leer?)</a>
      </section>`);
    on(root, 'click', '[data-go]', (e, b) => { location.hash = `#/scan/${b.dataset.go}`; });
    return;
  }

  const notifSupported = 'Notification' in window;
  root.innerHTML = String(html`
    <section class="duty-on">
      <div class="status-pill on"><span class="pulse"></span>Im Dienst</div>
      <div class="card duty-card">
        <div class="duty-object">${s.objectName}</div>
        <div class="muted">${s.objectAddress || ''}</div>
        <div class="duty-grid">
          <div><small>Dienstbeginn</small><strong>${fmtTime(s.startedAt)} Uhr</strong><small>${fmtDate(s.startedAt)}</small></div>
          <div><small>Dienstzeit</small><strong id="elapsed" class="mono">–</strong><small>${s.controlCount} Kontrollscans</small></div>
        </div>
      </div>
      ${s.handover && s.handover.length ? html`<div class="card handover-card"><b>📋 Übergabe / Hinweise der Vorschicht</b>
        <ul>${s.handover.map((h) => html`<li class="sev-${h.severity}"><small>${fmtDateTime(h.created_at)} · ${h.display_name || ''}</small>${h.text}</li>`)}</ul></div>` : ''}
      ${s.instructions ? html`<details class="card instr-card"><summary><b>📌 Dienstanweisung${s.orderTitle ? ` – ${s.orderTitle}` : ''}</b></summary><p class="pre">${s.instructions}</p></details>` : ''}
      ${s.overdue ? html`<div class="card warn-card">⚠️ Sie sind seit über ${s.maxShiftHours} Stunden im Dienst. Haben Sie vergessen, den Dienst zu beenden? Bitte jetzt auschecken oder die Einsatzleitung informieren.</div>` : ''}
      ${s.controlIntervalMin ? html`
      <div class="card control-card" id="ctrl">
        <small>Nächster Kontrollgang (alle ${s.controlIntervalMin} Min.)</small>
        <div id="countdown" class="countdown mono">–</div>
        <div id="due-text" class="muted"></div>
      </div>` : ''}
      ${s.welfareIntervalMin ? html`
      <div class="card welfare-card" id="welf">
        <div><small>🛟 Alleinarbeit – „Alles in Ordnung?“ alle ${s.welfareIntervalMin} Min.</small>
          <div class="muted small">Nächste Abfrage in <b id="welf-cd" class="mono">–</b> · Kontrollscans zählen mit</div></div>
        <button class="btn btn-sm" id="welf-ok">✔ Alles OK</button>
      </div>` : ''}
      <div class="btn-stack">
        <button class="big-btn control" data-go="control"><span class="big-ico">⟳</span>Kontrollscan</button>
        <a class="big-btn logbook" href="#/logbook"><span class="big-ico">📓</span>Wachbuch${s.incidentCount ? ` (${s.incidentCount})` : ''}</a>
        ${s.keysTotal ? html`<a class="big-btn keys" href="#/keys"><span class="big-ico">🔑</span>Schlüssel${s.keysMine ? ` (${s.keysMine} bei mir)` : ''}</a>` : ''}
        <button class="big-btn stop" data-go="check_out"><span class="big-ico">■</span>Dienst beenden</button>
      </div>
      ${s.requireSignature ? html`<p class="muted small center">✍️ Nach Dienstende unterschreibt der Kunde den Leistungsnachweis auf diesem Handy.</p>` : ''}
      ${s.controlIntervalMin && notifSupported && Notification.permission === 'default' ? html`
        <button class="btn btn-block" id="notif">🔔 Erinnerungen für Kontrollgänge aktivieren</button>` : ''}
      ${s.controlIntervalMin && notifSupported && Notification.permission === 'denied' ? html`
        <p class="muted small center">Benachrichtigungen sind im Browser blockiert. Erinnerungen erscheinen nur in der geöffneten App.</p>` : ''}
      ${s.controlIntervalMin ? html`<p class="muted small center">Hinweis: Erinnerungen funktionieren zuverlässig, solange StegaGuard geöffnet ist (Bildschirm an).</p>` : ''}
    </section>`);
  on(root, 'click', '[data-go]', async (e, b) => {
    if (b.dataset.go === 'check_out' && s.keysMine) {
      const go = await confirmDialog(`Sie haben noch ${s.keysMine} Schlüssel/Ausrüstung dieses Objekts. Bitte vor Dienstende an die Ablösung oder in die Aufbewahrung übergeben.`, { ok: 'Jetzt übergeben', cancel: 'Trotzdem beenden' });
      if (go === null) return;
      if (go) { location.hash = '#/keys'; return; }
    }
    location.hash = `#/scan/${b.dataset.go}`;
  });
  const nb = root.querySelector('#notif');
  if (nb) nb.onclick = async () => {
    const p = await Notification.requestPermission();
    if (p === 'granted') { toast('Erinnerungen aktiviert.', 'success'); notify('StegaGuard', 'Erinnerungen sind aktiv.'); nb.remove(); }
    else toast('Benachrichtigungen wurden nicht erlaubt.', 'warn');
  };

  // ---- Alleinarbeit: Lebenszeichen ----
  let welfareDue = s.welfareDueAt ? new Date(s.welfareDueAt).getTime() : null;
  let welfareBox = null;
  const sendWelfare = async (btn) => {
    try {
      const r = await submitting(btn, () => post('/my/welfare'));
      welfareDue = new Date(r.welfareDueAt).getTime();
      if (welfareBox) { welfareBox.remove(); welfareBox = null; }
      toast('Danke – Rückmeldung gespeichert.', 'success');
    } catch {}
  };
  const wok = root.querySelector('#welf-ok');
  if (wok) wok.onclick = () => sendWelfare(wok);
  const welfarePrompt = (rem) => {
    if (!welfareBox) {
      welfareBox = document.createElement('div');
      welfareBox.className = 'welfare-overlay';
      welfareBox.innerHTML = String(html`<div class="welfare-box" role="alertdialog" aria-label="Lebenszeichen">
        <div class="wf-ico">🛟</div><h2>Alles in Ordnung?</h2>
        <p>Bitte bestätigen Sie, dass es Ihnen gut geht.</p>
        <button class="big-btn start" id="wf-yes">✔ Ja, alles OK</button>
        <p class="small" id="wf-left"></p>
        <a class="btn btn-danger btn-block" href="#/sos">🚨 Ich brauche Hilfe (Notruf)</a></div>`);
      document.body.appendChild(welfareBox);
      welfareBox.querySelector('#wf-yes').onclick = (e) => sendWelfare(e.currentTarget);
      welfareBox.querySelector('a').onclick = () => { welfareBox.remove(); welfareBox = null; };
      if (navigator.vibrate) navigator.vibrate([600, 200, 600, 200, 600]);
      notify('Alles in Ordnung?', 'Bitte in StegaGuard bestätigen – sonst wird die Leitstelle alarmiert.');
      try {
        const ctx = new (window.AudioContext || window.webkitAudioContext)();
        const o = ctx.createOscillator(); o.frequency.value = 880; o.connect(ctx.destination); o.start(); setTimeout(() => { o.stop(); ctx.close(); }, 700);
      } catch {}
    }
    const left = (s.welfareGraceMin || 5) * 60000 + rem;
    welfareBox.querySelector('#wf-left').textContent = left > 0
      ? `Ohne Antwort wird in ${fmtDuration(left)} die Leitstelle alarmiert.`
      : 'Die Leitstelle wurde alarmiert und versucht Sie zu erreichen. Bitte trotzdem bestätigen.';
  };

  const elapsed = root.querySelector('#elapsed');
  const cd = root.querySelector('#countdown');
  const dueText = root.querySelector('#due-text');
  const ctrl = root.querySelector('#ctrl');
  const welfCd = root.querySelector('#welf-cd');
  const tick = () => {
    elapsed.textContent = fmtDuration(now() - new Date(s.startedAt).getTime());
    if (welfareDue) {
      const rem = welfareDue - now();
      if (welfCd) welfCd.textContent = rem > 0 ? fmtDuration(rem) : 'jetzt';
      if (rem <= 0) welfarePrompt(rem);
    }
    if (cd && s.nextControlDueAt) {
      const due = new Date(s.nextControlDueAt).getTime();
      const rem = due - now();
      cd.textContent = rem >= 0 ? fmtDuration(rem) : '+' + fmtDuration(-rem);
      ctrl.classList.toggle('soon', rem < 5 * 60000 && rem >= 0);
      ctrl.classList.toggle('overdue', rem < 0);
      dueText.textContent = rem >= 0 ? `fällig um ${fmtTime(due)} Uhr` : `überfällig seit ${fmtMinutes(rem)} – bitte sofort Kontrollscan durchführen!`;
      remind(due, rem, s.objectName);
    }
  };
  tick();
  const t1 = setInterval(tick, 1000);
  const t2 = setInterval(() => { if (document.visibilityState === 'visible') home(); }, 120000);
  const vis = () => { if (document.visibilityState === 'visible') home(); };
  document.addEventListener('visibilitychange', vis);
  const cleanup = () => { clearInterval(t1); clearInterval(t2); document.removeEventListener('visibilitychange', vis); if (welfareBox) welfareBox.remove(); };
  state.cleanup = cleanup;
  return cleanup;
}

async function notify(title, body) {
  try {
    if (!('Notification' in window) || Notification.permission !== 'granted') return;
    const reg = await navigator.serviceWorker?.getRegistration();
    const opts = { body, icon: '/icons/icon-192.png', badge: '/icons/icon-192.png', tag: 'sg-control', renotify: true, vibrate: [300, 100, 300] };
    if (reg) await reg.showNotification(title, opts);
    else new Notification(title, opts);
  } catch {}
}

function remind(due, rem, objectName) {
  const key = 'sg_notified';
  const sent = JSON.parse(localStorage.getItem(key) || '{}');
  const id = String(due);
  if (rem <= 5 * 60000 && rem > 0 && !sent[id + 'pre']) {
    sent[id + 'pre'] = 1;
    notify('Kontrollgang in 5 Minuten', `${objectName}: Bitte Kontrollrunde vorbereiten.`);
  }
  if (rem <= 0 && !sent[id + 'due']) {
    sent[id + 'due'] = 1;
    notify('Kontrollgang jetzt fällig!', `${objectName}: Bitte jetzt den Kontrollscan durchführen.`);
    if (navigator.vibrate) navigator.vibrate([400, 150, 400, 150, 400]);
    toast('Kontrollgang ist jetzt fällig!', 'warn', 8000);
  }
  // Alte Einträge aufräumen
  const keys = Object.keys(sent);
  if (keys.length > 40) keys.slice(0, keys.length - 20).forEach((k) => delete sent[k]);
  localStorage.setItem(key, JSON.stringify(sent));
}

/* ======================= Scan-Ablauf ======================= */

const ACTION_TEXT = {
  check_in: { title: 'Dienst beginnen', cls: 'start' },
  check_out: { title: 'Dienst beenden', cls: 'stop' },
  control: { title: 'Kontrollscan', cls: 'control' },
};

const GPS_HELP = html`
  <div class="help">
    <h3>So erlauben Sie den Standort</h3>
    <details open><summary><b>iPhone / iPad (Safari)</b></summary><ol>
      <li>In der Adressleiste auf <b>„aA“</b> bzw. das Symbol links tippen → <b>Website-Einstellungen</b> → <b>Standort: Erlauben</b>.</li>
      <li>Falls nicht möglich: <b>Einstellungen → Datenschutz &amp; Sicherheit → Ortungsdienste</b> einschalten.</li>
      <li>Dort <b>Safari-Websites</b> (bzw. die StegaGuard-App) → <b>„Beim Verwenden der App“</b> und <b>„Genauer Standort“</b> aktivieren.</li>
    </ol></details>
    <details><summary><b>Android (Chrome)</b></summary><ol>
      <li>Standort in den Schnelleinstellungen (vom oberen Bildschirmrand wischen) <b>einschalten</b>.</li>
      <li>In Chrome auf das <b>Schloss-/Einstellungs-Symbol</b> links neben der Adresse tippen → <b>Berechtigungen → Standort → Zulassen</b>.</li>
      <li>Als App installiert: App-Symbol lange drücken → <b>App-Info → Berechtigungen → Standort → Zulassen</b>.</li>
    </ol></details>
    <details><summary><b>Andere Browser</b></summary><p>In den Website-Einstellungen des Browsers für diese Seite den Zugriff auf den Standort erlauben und die Seite neu laden.</p></details>
  </div>`;

const CAM_HELP = html`
  <div class="help">
    <h3>Kamera erlauben</h3>
    <p><b>iPhone:</b> „aA“ in der Adressleiste → Website-Einstellungen → Kamera: Erlauben. <br><b>Android:</b> Schloss-Symbol → Berechtigungen → Kamera → Zulassen.</p>
    <p>Alternativ unten „Foto aufnehmen“ verwenden.</p>
  </div>`;

function getPosition(opts) {
  return new Promise((resolve, reject) => {
    if (!('geolocation' in navigator)) return reject(Object.assign(new Error('Dieses Gerät/dieser Browser unterstützt keine Standortbestimmung.'), { code: 99 }));
    navigator.geolocation.getCurrentPosition(resolve, reject, opts);
  });
}

/** Scan im Terminal-Modus (Kollegen-Handy/Filial-Tablet) in einem beliebigen Container. */
export function terminalScan(container, action) {
  root = container;
  const ctx = JSON.parse(sessionStorage.getItem('sg_terminal') || 'null');
  if (!ctx || !ctx.ticket) { location.hash = '#/terminal'; return undefined; }
  return scanView(action, ctx);
}

async function scanView(action, ctx = null) {
  const backHash = ctx ? '#/terminal' : '#/';
  const pendingCode = sessionStorage.getItem('sg_pending_code');
  sessionStorage.removeItem('sg_pending_code');
  let qr = null;
  let disposed = false;
  let position = null;

  const stopCamera = async () => {
    if (qr) {
      const q = qr;
      qr = null;
      try { if (q.isScanning) await q.stop(); } catch {}
      try { q.clear(); } catch {}
    }
  };

  const shell = (title, cls, body) => {
    root.innerHTML = String(html`<section class="scan-view">
      <div class="scan-head ${cls}"><button class="icon-btn" id="back" aria-label="Zurück">←</button><h2>${title}</h2></div>
      <div id="scan-body">${body}</div></section>`);
    root.querySelector('#back').onclick = () => { location.hash = backHash; };
  };

  // "auto": Aktion anhand des Dienststatus bestimmen (QR-Link aus Kamera-App)
  if (action === 'auto' && !ctx) {
    let st;
    try { st = await get('/my/status'); } catch (e) { toast(e.message, 'error'); location.hash = '#/'; return; }
    if (!st.shift) action = 'check_in';
    else {
      shell('QR-Code erkannt', 'control', html`<div class="card"><p>Sie sind im Dienst bei <b>${st.shift.objectName}</b>. Was möchten Sie tun?</p>
        <div class="btn-stack"><button class="big-btn control" data-a="control">⟳ Kontrollscan</button>
        <button class="big-btn stop" data-a="check_out">■ Dienst beenden</button></div></div>`);
      on(root, 'click', '[data-a]', (e, b) => {
        if (pendingCode) sessionStorage.setItem('sg_pending_code', pendingCode);
        location.hash = `#/scan/${b.dataset.a}`;
      });
      return;
    }
  }
  const A = ctx ? { ...ACTION_TEXT[action], title: `${ACTION_TEXT[action].title}: ${ctx.name}` } : ACTION_TEXT[action];

  if (!window.isSecureContext) {
    shell(A.title, A.cls, html`<div class="card error-card"><h3>📷 Scan in dieser Demo nicht verfügbar</h3>
      <p>Diese Demo läuft ohne eigene Domain (ohne HTTPS). Browser erlauben Kamera und GPS nur auf HTTPS-Seiten. Deshalb ist der QR-Scan hier nicht möglich.</p>
      <p>Im Echtbetrieb mit Domain läuft der Ablauf so: <b>1.</b> Standort wird erfasst, <b>2.</b> QR-Code am Objekt scannen, <b>3.</b> Bestätigung mit Zeit, Objekt und Entfernung. Liegt man außerhalb des erlaubten Radius, wird der Scan rot markiert.</p>
      <p class="small muted">Unter „Historie“ sehen Sie Beispiel-Dienste dieses Mitarbeiters.</p>
      <button class="btn btn-primary btn-block" id="back2">Zurück zur Übersicht</button></div>`);
    root.querySelector('#back2').onclick = () => { location.hash = '#/'; };
    return;
  }

  // ---- Schritt 1: Standort ----
  const stepGps = async () => {
    shell(A.title, A.cls, html`<ol class="steps"><li class="active">Standort</li><li>QR-Code</li><li>Fertig</li></ol>
      <div class="card center"><div class="spinner"></div><p>Standort wird ermittelt …</p><p class="muted small">Bitte die Standortabfrage des Browsers mit <b>„Erlauben“</b> bestätigen.</p></div>`);
    try {
      position = await getPosition({ enableHighAccuracy: true, timeout: 20000, maximumAge: 0 });
    } catch (err) {
      if (disposed) return;
      const denied = err.code === 1;
      const msg = denied ? 'Der Zugriff auf Ihren Standort wurde verweigert.'
        : err.code === 2 ? 'Ihr Standort konnte nicht bestimmt werden. Bitte GPS/Ortungsdienste einschalten.'
          : err.code === 3 ? 'Die Standortbestimmung hat zu lange gedauert. Bitte erneut versuchen (ggf. ins Freie gehen).'
            : err.message;
      shell(A.title, A.cls, html`<ol class="steps"><li class="active err">Standort</li><li>QR-Code</li><li>Fertig</li></ol>
        <div class="card error-card"><h3>📍 Ohne Standort kein Scan möglich</h3><p>${msg}</p>
        <p class="small">Ihr Standort wird ausschließlich im Moment des Scans gespeichert – es findet kein Dauer-Tracking statt.</p>
        <button class="btn btn-primary btn-block" id="retry">Erneut versuchen</button></div>
        ${denied || err.code === 2 ? GPS_HELP : ''}`);
      root.querySelector('#retry').onclick = stepGps;
      return;
    }
    if (disposed) return;
    if (pendingCode) return submit(pendingCode);
    stepCamera();
  };

  // ---- Schritt 2: QR-Code scannen ----
  const stepCamera = async () => {
    const acc = Math.round(position.coords.accuracy);
    shell(A.title, A.cls, html`<ol class="steps"><li class="done">Standort</li><li class="active">QR-Code</li><li>Fertig</li></ol>
      <div class="gps-ok ${acc > 100 ? 'weak' : ''}">📍 Standort erfasst (Genauigkeit ± ${acc} m)${acc > 100 ? ' – ungenau, GPS prüfen' : ''}</div>
      <div id="reader" class="reader"><div class="reader-placeholder"><div class="spinner"></div><p>Kamera wird gestartet …</p></div></div>
      <p class="center muted">QR-Code am Objekt in den Rahmen halten.</p>
      <div id="cam-error"></div>
      <details class="fallback"><summary>Probleme mit der Kamera?</summary>
        <label class="btn btn-block file-btn">📷 Foto aufnehmen / Bild wählen<input type="file" accept="image/*" capture="environment" id="file" hidden></label>
        <form id="manual"><label>Code manuell eingeben (Demo)<input name="code" placeholder="https://…/s/… oder Code" autocomplete="off"></label>
        <button class="btn btn-block" type="submit">Absenden</button></form>
      </details>
      <div id="file-reader" hidden></div>`);
    root.querySelector('#manual').addEventListener('submit', (e) => {
      e.preventDefault();
      const c = e.target.code.value.trim();
      if (c) { stopCamera(); submit(c); }
    });
    root.querySelector('#file').addEventListener('change', async (e) => {
      const f = e.target.files[0];
      if (!f) return;
      try {
        await loadScript('/vendor/html5-qrcode/html5-qrcode.min.js');
        await stopCamera();
        const fr = new window.Html5Qrcode('file-reader');
        const text = await fr.scanFile(f, false);
        fr.clear();
        submit(text);
      } catch {
        toast('Auf dem Foto wurde kein QR-Code erkannt. Bitte erneut versuchen.', 'error');
      }
    });
    try {
      await loadScript('/vendor/html5-qrcode/html5-qrcode.min.js');
      if (disposed) return;
      qr = new window.Html5Qrcode('reader', { verbose: false });
      let handled = false;
      await qr.start(
        { facingMode: 'environment' },
        { fps: 10, qrbox: (w, h) => { const s = Math.floor(Math.min(w, h) * 0.72); return { width: s, height: s }; }, aspectRatio: 1 },
        async (text) => {
          if (handled) return;
          handled = true;
          if (navigator.vibrate) navigator.vibrate(80);
          await stopCamera();
          submit(text);
        },
        () => {}
      );
      if (disposed) stopCamera();
    } catch (err) {
      const ph = root.querySelector('#reader');
      if (ph) ph.hidden = true;
      const ce = root.querySelector('#cam-error');
      if (ce) ce.innerHTML = String(html`<div class="card error-card"><p>Kamera konnte nicht gestartet werden: ${String(err && err.message || err).slice(0, 160)}</p></div>${CAM_HELP}`);
      root.querySelector('details.fallback')?.setAttribute('open', '');
    }
  };

  // ---- Schritt 3: Absenden ----
  const submit = async (code) => {
    shell(A.title, A.cls, html`<ol class="steps"><li class="done">Standort</li><li class="done">QR-Code</li><li class="active">Fertig</li></ol>
      <div class="card center"><div class="spinner"></div><p>Wird gespeichert …</p></div>`);
    // Position möglichst aktuell: kurz nachmessen, sonst die vorherige verwenden
    try {
      const fresh = await getPosition({ enableHighAccuracy: true, timeout: 6000, maximumAge: 5000 });
      if (!position || fresh.coords.accuracy <= position.coords.accuracy * 1.5) position = fresh;
    } catch {}
    try {
      const r = await post(ctx ? '/terminal/scan' : '/scan', {
        action, code, ticket: ctx ? ctx.ticket : undefined,
        lat: position.coords.latitude, lng: position.coords.longitude, accuracy: position.coords.accuracy,
      });
      if (ctx) sessionStorage.removeItem('sg_terminal'); // ein Ticket je Vorgang
      if (navigator.vibrate) navigator.vibrate(r.inside ? [100] : [300, 100, 300]);
      result(r);
    } catch (e) {
      if (e.code === 'privacy' && !ctx) return start();
      if (e.code === 'ticket') { sessionStorage.removeItem('sg_terminal'); toast(e.message, 'error', 6000); location.hash = '#/terminal'; return; }
      shell(A.title, A.cls, html`<ol class="steps"><li class="done">Standort</li><li class="done">QR-Code</li><li class="active err">Fertig</li></ol>
        <div class="card error-card result-err"><div class="result-ico">✖</div><h3>Scan nicht gespeichert</h3><p>${e.message}</p>
        <div class="btn-stack"><button class="btn btn-primary btn-block" id="again">Erneut scannen</button>
        <button class="btn btn-block" id="home">Zur Übersicht</button></div></div>`);
      root.querySelector('#again').onclick = () => stepCamera();
      root.querySelector('#home').onclick = () => { location.hash = backHash; };
    }
  };

  const result = (r) => {
    const ok = r.inside;
    shell(A.title, A.cls, html`
      <div class="card result ${ok ? 'result-ok' : 'result-outside'}">
        <div class="result-ico">${ok ? '✔' : '!'}</div>
        <h3>${{ check_in: 'Dienst begonnen', check_out: 'Dienst beendet', control: 'Kontrollscan gespeichert' }[r.action]}${ctx ? html`<br><small>für ${r.employeeName}</small>` : ''}</h3>
        ${r.keysHeld && r.keysHeld.length ? html`<p class="notice warn">🔑 Noch nicht übergeben: <b>${r.keysHeld.map((k) => k.label).join(', ')}</b>. Bitte an die Ablösung oder in die Aufbewahrung übergeben – die Einsatzleitung wurde informiert.</p>` : ''}
        ${!ok ? html`<p class="outside-text">Außerhalb des Radius! Sie waren ${r.distance} m vom Objekt entfernt (erlaubt: ${r.radius} m). Der Scan wurde gespeichert und für die Einsatzleitung markiert.</p>` : ''}
        <dl class="kv">
          <dt>Objekt</dt><dd>${r.objectName}</dd>
          ${r.checkpointName ? html`<dt>Kontrollpunkt</dt><dd>${r.checkpointName}</dd>` : ''}
          <dt>Zeit</dt><dd>${r.timeText} Uhr</dd>
          <dt>Entfernung</dt><dd>${r.distance} m ${r.accuracy ? html`<small>(GPS ± ${Math.round(r.accuracy)} m)</small>` : ''}</dd>
          ${r.hours != null ? html`<dt>Dienstzeit</dt><dd>${fmtHours(r.hours)} Std.</dd>` : ''}
        </dl>
        ${r.signoff && r.signoff.needsSignature && !ctx ? html`<a class="btn btn-primary btn-block btn-lg" href="#/signoff/${r.shiftId}">✍️ Weiter zur Kundenunterschrift</a>`
    : html`${r.signoff && r.signoff.reportMode !== 'none' ? html`<p class="muted small">📧 Der Leistungsnachweis wird automatisch an den Kunden gesendet.</p>` : ''}
        <button class="btn btn-primary btn-block btn-lg" id="done">Fertig</button>`}
      </div>`);
    const d = root.querySelector('#done');
    if (d) d.onclick = () => { location.hash = backHash; };
  };

  stepGps();
  return () => { disposed = true; stopCamera(); };
}

/* ======================= Historie ======================= */

async function history() {
  root.innerHTML = '<div class="loading"><div class="spinner"></div></div>';
  const month = isoDate().slice(0, 7);
  const [d, ts] = await Promise.all([get('/my/shifts', { days: 30 }), get('/my/timesheet', { month }).catch(() => null)]);
  root.innerHTML = String(html`
    <section>
      <h2 class="page-title">Meine Dienste <small>(30 Tage)</small></h2>
      ${ts ? html`<div class="card month-card"><h3>${new Date(`${month}-15T12:00:00Z`).toLocaleDateString('de-DE', { month: 'long', year: 'numeric', timeZone: 'UTC' })}</h3>
        <div class="mc-grid"><div><strong>${fmtHours(ts.total)}</strong><span>Stunden</span></div><div><strong>${fmtHours(ts.night)}</strong><span>Nacht</span></div>
          <div><strong>${fmtHours(ts.sunday)}</strong><span>Sonntag</span></div><div><strong>${fmtHours(ts.holiday)}</strong><span>Feiertag</span></div></div>
        ${ts.can_pdf ? html`<a class="btn btn-sm" href="/api/my/timesheet.pdf?month=${month}" target="_blank" rel="noopener">📄 Stundenzettel (PDF)</a>` : ''}</div>` : ''}
      <div class="card stat-inline"><span>Summe abgeschlossene Dienste (30 Tage)</span><strong>${fmtHours(d.totalHours)} Std.</strong></div>
      ${d.shifts.length ? html`<ul class="shift-list">${d.shifts.map((s) => html`
        <li data-id="${s.id}">
          <div class="sl-main"><strong>${s.object_name}</strong>
            <span>${fmtDate(s.started_at)} · ${fmtTime(s.started_at)}–${s.ended_at ? fmtTime(s.ended_at) : 'läuft'}</span></div>
          <div class="sl-side"><strong>${s.ended_at ? fmtHours(s.hours) + ' h' : badge('aktiv', 'green')}</strong>
            <span>${s.needs_signoff ? badge('Unterschrift fehlt', 'orange') : ''}${s.outside_count > 0 ? badge('außerhalb', 'red') : ''}${s.missed_count > 0 ? badge(`${s.missed_count}× verpasst`, 'orange') : ''}${s.corrected ? badge('korrigiert', 'gray') : ''}</span></div>
        </li>`)}</ul>` : emptyState('Noch keine Dienste in den letzten 30 Tagen.')}
    </section>`);
  on(root, 'click', '[data-id]', async (e, li) => {
    const s = await get(`/my/shifts/${li.dataset.id}`);
    const needs = d.shifts.find((x) => String(x.id) === li.dataset.id)?.needs_signoff;
    modal(s.object_name, html`
      ${needs ? html`<a class="btn btn-primary btn-block" href="#/signoff/${s.id}" data-close>✍️ Kundenunterschrift einholen</a>` : ''}
      <p>${fmtDateTime(s.started_at)} – ${s.ended_at ? fmtDateTime(s.ended_at) : 'läuft'}</p>
      ${s.note ? html`<p class="notice">Korrektur: ${s.note}</p>` : ''}
      <ul class="timeline">${s.scans.map((x) => html`<li class="${x.inside_geofence ? '' : 'bad'}">
        <b>${fmtTime(x.created_at)}</b> ${SCAN_TYPES[x.type]}${x.checkpoint_name ? ` – ${x.checkpoint_name}` : ''}
        <small>${Math.round(x.distance_m)} m ${x.inside_geofence ? '' : '· außerhalb'}</small></li>`)}</ul>`);
  });
}
