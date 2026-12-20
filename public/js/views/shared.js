// Gemeinsame Ansichten (Konto)
import { get, post } from '../api.js';
import { html, toast, formData, submitting, ROLES } from '../ui.js';
import { logout, state } from '../app.js';

let installPrompt = null;
window.addEventListener('beforeinstallprompt', (e) => { e.preventDefault(); installPrompt = e; });

export function accountView(root, me) {
  const standalone = window.matchMedia('(display-mode: standalone)').matches || navigator.standalone;
  const ios = /iphone|ipad|ipod/i.test(navigator.userAgent);
  if (me.role === 'employee') {
    get('/my/qualifications').then((q) => {
      const box = root.querySelector('#myquals');
      if (!box) return;
      const d = (x) => (x ? x.split('-').reverse().join('.') : '');
      const st = { valid: ['gültig', 'green'], soon: ['läuft bald ab', 'orange'], expired: ['abgelaufen', 'red'] };
      box.innerHTML = String(html`<h3>🪪 Meine Nachweise</h3>
        ${q.bewacher_id ? html`<p class="small">Bewacher-ID: <strong>${q.bewacher_id}</strong></p>` : ''}
        ${q.qualifications.length ? html`<ul class="qual-list">${q.qualifications.map((x) => html`<li><span>${x.name}${x.valid_until ? html`<br><small class="muted">gültig bis ${d(x.valid_until)}</small>` : html`<br><small class="muted">unbefristet</small>`}</span>
          <span class="badge ${st[x.status][1]}">${st[x.status][0]}</span></li>`)}</ul>` : html`<p class="muted small">Keine Nachweise hinterlegt.</p>`}
        ${q.qualifications.some((x) => x.status !== 'valid') ? html`<p class="notice warn">Bitte den erneuerten Nachweis rechtzeitig bei der Einsatzleitung abgeben – ohne gültigen Nachweis ist keine Einplanung möglich.</p>` : ''}`);
    }).catch(() => {});
  }
  root.innerHTML = String(html`
    <section class="account">
      <h2 class="page-title">Mein Konto</h2>
      <div class="card">
        <dl class="kv">
          <dt>Name</dt><dd>${me.displayName}</dd>
          <dt>Benutzername</dt><dd>${me.username}</dd>
          <dt>Rolle</dt><dd>${ROLES[me.role]}</dd>
          <dt>${me.role === 'customer' ? 'Kunde' : 'Firma'}</dt><dd>${me.customerName || me.subcontractorName || me.companyName}</dd>
          ${me.personnelNo ? html`<dt>Personalnr.</dt><dd>${me.personnelNo}</dd>` : ''}
        </dl>
      </div>
      ${me.role === 'employee' ? html`<div class="card" id="myquals"><h3>🪪 Meine Nachweise</h3><div class="loading"><div class="spinner"></div></div></div>` : ''}
      ${me.role === 'employee' ? html`<div class="card">
        <h3>🔢 Stempel-PIN ${me.hasPin ? html`<span class="badge green">eingerichtet</span>` : html`<span class="badge orange">fehlt</span>`}</h3>
        <p class="small">Falls Ihr Handy einmal nicht geht (Akku leer, defekt): Mit Benutzername + PIN können Sie über das Handy eines Kollegen
          oder ein Filial-Tablet stempeln. Die PIN niemandem verraten.</p>
        <form id="pinf">
          <label>Neue PIN (4–6 Ziffern)<input type="password" name="pin" inputmode="numeric" pattern="[0-9]{4,6}" minlength="4" maxlength="6" autocomplete="off" required></label>
          <label>Ihr Passwort zur Bestätigung<input type="password" name="password" autocomplete="current-password" required></label>
          <button class="btn" type="submit">${me.hasPin ? 'PIN ändern' : 'PIN festlegen'}</button>
        </form>
      </div>` : ''}
      ${!standalone ? html`<div class="card">
        <h3>📲 Als App installieren</h3>
        ${ios ? html`<p>Safari: Teilen-Symbol <b>□↑</b> antippen → <b>„Zum Home-Bildschirm“</b>.</p>`
    : html`<p>StegaGuard lässt sich wie eine App auf dem Startbildschirm ablegen.</p><button class="btn" id="install">App installieren</button>`}
      </div>` : ''}
      <div class="card">
        <h3>Passwort ändern</h3>
        <form id="pw">
          <label>Aktuelles Passwort<input type="password" name="currentPassword" autocomplete="current-password" required></label>
          <label>Neues Passwort (mind. 8 Zeichen)<input type="password" name="newPassword" autocomplete="new-password" minlength="8" required></label>
          <label>Wiederholen<input type="password" name="repeat" autocomplete="new-password" minlength="8" required></label>
          <button class="btn btn-primary" type="submit">Passwort ändern</button>
        </form>
      </div>
      ${me.role === 'employee' ? html`<div class="card"><h3>Datenschutz</h3><p class="pre small">${me.privacyText}</p></div>` : ''}
      <button class="btn btn-danger btn-block" id="logout">Abmelden</button>
    </section>`);
  root.querySelector('#logout').onclick = logout;
  const ib = root.querySelector('#install');
  if (ib) ib.onclick = async () => {
    if (!installPrompt) return toast('Bitte im Browser-Menü „App installieren“ bzw. „Zum Startbildschirm hinzufügen“ wählen.', 'info', 7000);
    installPrompt.prompt();
    installPrompt = null;
  };
  const pf = root.querySelector('#pinf');
  if (pf) pf.addEventListener('submit', async (e) => {
    e.preventDefault();
    await submitting(pf.querySelector('button'), () => post('/my/pin', formData(pf))).then(() => {
      toast('Stempel-PIN gespeichert.', 'success');
      me.hasPin = true;
      pf.reset();
    }).catch(() => {});
  });
  const f = root.querySelector('#pw');
  f.addEventListener('submit', async (e) => {
    e.preventDefault();
    const d = formData(f);
    if (d.newPassword !== d.repeat) return toast('Die Passwörter stimmen nicht überein.', 'error');
    await submitting(f.querySelector('button'), () => post('/auth/password', d)).then(() => { toast('Passwort geändert.', 'success'); f.reset(); }).catch(() => {});
  });
}
