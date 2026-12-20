// UI-Hilfen: sicheres HTML-Templating, Toasts, Modale, Formatierung
const ESC = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
export const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ESC[c]);

class Raw {
  constructor(s) { this.s = s; }
  toString() { return this.s; }
}
export const raw = (s) => new Raw(String(s));

function val(v) {
  if (v instanceof Raw) return v.s;
  if (Array.isArray(v)) return v.map(val).join('');
  if (v === false || v === null || v === undefined) return '';
  return esc(v);
}

/** Tagged Template: Werte werden escaped, außer raw(...) oder verschachteltes html`...`. */
export function html(strings, ...values) {
  let out = '';
  strings.forEach((s, i) => { out += s + (i < values.length ? val(values[i]) : ''); });
  return new Raw(out);
}

export function $(sel, root = document) { return root.querySelector(sel); }
export function $$(sel, root = document) { return [...root.querySelectorAll(sel)]; }

/** Ereignis-Delegation */
export function on(root, type, selector, fn) {
  const h = (e) => {
    const t = e.target.closest(selector);
    if (t && root.contains(t)) fn(e, t);
  };
  root.addEventListener(type, h);
  return () => root.removeEventListener(type, h);
}

export function toast(msg, type = 'info', ms = 4000) {
  const box = document.getElementById('toasts');
  const el = document.createElement('div');
  el.className = `toast toast-${type}`;
  el.textContent = msg;
  box.appendChild(el);
  setTimeout(() => { el.classList.add('hide'); setTimeout(() => el.remove(), 400); }, ms);
}

/** Modal-Dialog. content: html``; gibt {el, close} zurück. onClose wird beim Schließen aufgerufen. */
export function modal(title, content, { wide = false, onClose } = {}) {
  const wrap = document.createElement('div');
  wrap.className = 'modal-backdrop';
  wrap.innerHTML = String(html`<div class="modal ${wide ? 'modal-wide' : ''}" role="dialog" aria-modal="true" aria-label="${title}">
    <div class="modal-head"><h2>${title}</h2><button class="icon-btn" data-close aria-label="Schließen">✕</button></div>
    <div class="modal-body">${content}</div></div>`);
  document.body.appendChild(wrap);
  document.body.classList.add('no-scroll');
  const close = () => {
    wrap.remove();
    if (!document.querySelector('.modal-backdrop')) document.body.classList.remove('no-scroll');
    if (onClose) onClose();
    document.removeEventListener('keydown', esck);
  };
  const esck = (e) => { if (e.key === 'Escape') close(); };
  document.addEventListener('keydown', esck);
  wrap.addEventListener('click', (e) => { if (e.target === wrap || e.target.closest('[data-close]')) close(); });
  const first = wrap.querySelector('input:not([type=hidden]), select, textarea');
  if (first) setTimeout(() => first.focus(), 50);
  return { el: wrap.querySelector('.modal'), close };
}

/** Bestätigung: true = OK, false = Abbrechen-Knopf, null = Dialog geschlossen (✕/Esc). */
export function confirmDialog(message, { ok = 'Bestätigen', cancel = 'Abbrechen', danger = false } = {}) {
  return new Promise((resolve) => {
    let done = false;
    const m = modal('Bitte bestätigen', html`<p class="pre">${message}</p>
      <div class="form-actions"><button class="btn" data-cancel>${cancel}</button>
      <button class="btn ${danger ? 'btn-danger' : 'btn-primary'}" data-ok>${ok}</button></div>`,
    { onClose: () => { if (!done) resolve(null); } });
    m.el.querySelector('[data-ok]').addEventListener('click', () => { done = true; m.close(); resolve(true); });
    m.el.querySelector('[data-cancel]').addEventListener('click', () => { done = true; m.close(); resolve(false); });
  });
}

/** Liest ein Formular als Objekt. Checkboxen -> boolean, Mehrfach-Checkboxen (name[]) -> Array */
export function formData(form) {
  const out = {};
  for (const el of form.elements) {
    if (!el.name || el.disabled) continue;
    if (el.name.endsWith('[]')) {
      const k = el.name.slice(0, -2);
      out[k] = out[k] || [];
      if (el.checked) out[k].push(Number(el.value));
    } else if (el.type === 'checkbox') out[el.name] = el.checked;
    else if (el.type === 'radio') { if (el.checked) out[el.name] = el.value; }
    else out[el.name] = el.value;
  }
  return out;
}

/** Sendet ein Formular mit Lade-Zustand und Fehlermeldung */
export async function submitting(btn, fn) {
  const old = btn.innerHTML;
  btn.disabled = true;
  btn.innerHTML = '<span class="spinner sm"></span>';
  try {
    return await fn();
  } catch (e) {
    // Hinweise mit Rückfrage (409 code=warnings) zeigt der Aufrufer als Dialog an
    if (e.code !== 'warnings') toast(e.message, 'error', 6000);
    throw e;
  } finally {
    btn.disabled = false;
    btn.innerHTML = old;
  }
}

// ---- Formatierung (Europe/Berlin) ----
const TZ = 'Europe/Berlin';
const fDT = new Intl.DateTimeFormat('de-DE', { timeZone: TZ, day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' });
const fD = new Intl.DateTimeFormat('de-DE', { timeZone: TZ, weekday: 'short', day: '2-digit', month: '2-digit', year: 'numeric' });
const fT = new Intl.DateTimeFormat('de-DE', { timeZone: TZ, hour: '2-digit', minute: '2-digit' });
export const fmtDateTime = (v) => (v ? fDT.format(new Date(v)) : '–');
export const fmtDate = (v) => (v ? fD.format(new Date(v)) : '–');
export const fmtTime = (v) => (v ? fT.format(new Date(v)) : '–');
export const fmtHours = (h) => (h == null ? '–' : Number(h).toLocaleString('de-DE', { minimumFractionDigits: 2, maximumFractionDigits: 2 }));
export function fmtDuration(ms) {
  const neg = ms < 0;
  let s = Math.floor(Math.abs(ms) / 1000);
  const hh = Math.floor(s / 3600); s -= hh * 3600;
  const mm = Math.floor(s / 60); s -= mm * 60;
  const p = (n) => String(n).padStart(2, '0');
  return `${neg ? '-' : ''}${hh}:${p(mm)}:${p(s)}`;
}
export function fmtMinutes(ms) {
  const m = Math.round(Math.abs(ms) / 60000);
  if (m < 60) return `${m} Min.`;
  return `${Math.floor(m / 60)} Std. ${m % 60} Min.`;
}
/** YYYY-MM-DD in Berliner Zeit */
export function isoDate(d = new Date()) {
  return new Intl.DateTimeFormat('sv-SE', { timeZone: TZ }).format(d);
}
/** Wert für <input type=datetime-local> in Berliner Zeit */
export function toLocalInput(v) {
  if (!v) return '';
  const d = new Date(v);
  const parts = Object.fromEntries(new Intl.DateTimeFormat('sv-SE', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false }).formatToParts(d).map((p) => [p.type, p.value]));
  return `${parts.year}-${parts.month}-${parts.day}T${parts.hour === '24' ? '00' : parts.hour}:${parts.minute}`;
}
/** datetime-local (Berliner Zeit) -> ISO-String */
export function fromLocalInput(s) {
  if (!s) return null;
  // Offset für das Datum bestimmen (Sommer-/Winterzeit)
  const guess = new Date(s + 'Z');
  const local = new Date(guess.toLocaleString('en-US', { timeZone: TZ }));
  const utc = new Date(guess.toLocaleString('en-US', { timeZone: 'UTC' }));
  return new Date(guess.getTime() - (local - utc)).toISOString();
}

export const SCAN_TYPES = { check_in: 'Dienstbeginn', check_out: 'Dienstende', control: 'Kontrollscan' };
export const ALERT_TYPES = {
  outside_radius: 'Außerhalb des Radius',
  missed_control: 'Kontrollgang verpasst',
  missing_checkout: 'Check-out fehlt',
  blocked_scan: 'Scan blockiert',
  no_show: 'Nicht angetreten',
  sos: 'NOTRUF',
  incident: 'Kritisches Ereignis',
  qualification: 'Nachweis / Qualifikation',
  welfare: 'Keine Rückmeldung',
  absence: 'Abwesenheit',
  keys: 'Schlüssel offen',
  manual_entry: 'Nachgetragen',
  tracker: 'GPS-Tracker',
};
export const ALERT_COLORS = { missed_control: 'orange', no_show: 'orange', missing_checkout: 'red', outside_radius: 'red', blocked_scan: 'red', sos: 'red', incident: 'red', qualification: 'orange', welfare: 'red', absence: 'blue', keys: 'orange', manual_entry: 'gray', tracker: 'purple' };
export const ROLES = { superadmin: 'Superadmin', branch_admin: 'Filialleiter', sub_admin: 'Subunternehmer-Admin', employee: 'Mitarbeiter', customer: 'Kunde (Portal)' };
export const SEVERITY = { info: ['Info', 'gray'], important: ['Wichtig', 'orange'], critical: ['Kritisch', 'red'] };
export const PLAN_STATUS = {
  planned: ['geplant', 'blue'], open: ['offen', 'orange'], running: ['läuft', 'green'], done: ['erledigt', 'gray'],
  no_show: ['nicht angetreten', 'red'], unstaffed: ['unbesetzt', 'red'],
};
export const WEEKDAYS = ['Mo', 'Di', 'Mi', 'Do', 'Fr', 'Sa', 'So'];

/** Unterschrift (Vektor-Striche) als SVG darstellen. */
export function signatureSvg(st, cls = 'sig-svg') {
  if (!st || !st.strokes) return '';
  const path = st.strokes.map((l) => l.map((p, i) => `${i ? 'L' : 'M'}${p[0]} ${p[1]}`).join(' ')).join(' ');
  return raw(`<svg class="${cls}" viewBox="0 0 ${Number(st.w)} ${Number(st.h)}" preserveAspectRatio="xMidYMid meet"><path d="${esc(path)}" fill="none" stroke="#1a2b6d" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"/></svg>`);
}

/** Foto-Vorschaubilder eines Wachbuch-Eintrags (Klick öffnet groß). */
export function photoThumbs(ids) {
  if (!ids || !ids.length) return '';
  return html`<div class="thumbs">${ids.map((id) => html`<a href="/api/incident-photos/${id}" target="_blank" rel="noopener"><img src="/api/incident-photos/${id}" alt="Foto" loading="lazy"></a>`)}</div>`;
}

export function badge(text, kind = '') { return html`<span class="badge ${kind}">${text}</span>`; }

export function emptyState(text) { return html`<div class="empty">${text}</div>`; }

/** Lädt ein Skript einmalig (für Leaflet / html5-qrcode) */
const loaded = {};
export function loadScript(src) {
  if (!loaded[src]) {
    loaded[src] = new Promise((resolve, reject) => {
      const s = document.createElement('script');
      s.src = src;
      s.onload = resolve;
      s.onerror = () => { delete loaded[src]; reject(new Error('Skript konnte nicht geladen werden: ' + src)); };
      document.head.appendChild(s);
    });
  }
  return loaded[src];
}

/** Hinweis für die Demo ohne Domain/HTTPS: Scan und GPS sind dann im Browser gesperrt. */
export const NO_HTTPS = !window.isSecureContext;
export function noHttpsNotice(compact = false) {
  if (!NO_HTTPS) return '';
  return html`<div class="notice warn demo-info">
    <b>ℹ️ Demo-Version ohne Domain</b><br>
    Diese Demo läuft ohne eigene Domain (ohne HTTPS). Deshalb funktionieren <b>QR-Scan mit der Handykamera und die GPS-Standorterfassung nicht</b>. Browser erlauben Kamera und Standort nur auf HTTPS-Seiten.
    ${compact ? '' : html`<br>Alle anderen Funktionen können Sie normal ausprobieren: Live-Übersicht, Warnungen, Protokolle, Stundenauswertung, Exporte (CSV/PDF), QR-Codes und die Verwaltung von Filialen, Objekten, Subunternehmern und Mitarbeitern. Die Beispieldaten der letzten 14 Tage zeigen, wie Scans und Warnungen im Echtbetrieb aussehen.`}
    <br><small>Mit eigener Domain (oder kostenloser sslip.io-Adresse) und HTTPS ist der Scan sofort verfügbar.</small>
  </div>`;
}

export const fmtMoney = (n) => (n == null || n === '' ? '–' : Number(n).toLocaleString('de-DE', { style: 'currency', currency: 'EUR' }));
export const QUAL_STATUS = { ok: ['gültig', 'green'], valid: ['gültig', 'green'], soon: ['läuft bald ab', 'orange'], expired: ['abgelaufen', 'red'], missing: ['§34a fehlt', 'red'] };
export function monthLabel(m) {
  return new Date(`${m}-15T12:00:00Z`).toLocaleDateString('de-DE', { month: 'long', year: 'numeric', timeZone: 'UTC' });
}
export function currentMonth() {
  return isoDate().slice(0, 7);
}
export const ABSENCE_KINDS = { vacation: ['Urlaub', 'blue'], sick: ['Krank', 'red'], off: ['Frei-Wunsch', 'purple'], other: ['Sonstiges', 'gray'] };
export const ABSENCE_STATUS = { requested: ['offen', 'orange'], approved: ['genehmigt', 'green'], rejected: ['abgelehnt', 'red'], cancelled: ['zurückgezogen', 'gray'] };
