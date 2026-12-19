// Anmeldung, Passwort-Pflichtänderung, Datenschutz-Hinweis
import { get, post } from '../api.js';
import { html, toast, formData, submitting } from '../ui.js';
import { logout } from '../app.js';

export async function renderLogin(app, onSuccess) {
  let cfg = { companyName: 'StegaGuard', demoLogins: [] };
  try { cfg = await get('/public/config'); } catch {}
  const pending = sessionStorage.getItem('sg_pending_code');
  app.innerHTML = String(html`
  <div class="login-page">
    <div class="login-card">
      <div class="brand-big"><img src="/icons/icon.svg" alt="" width="64" height="64"><div><h1>StegaGuard</h1><p>${cfg.companyName}</p></div></div>
      ${pending ? html`<div class="notice">QR-Code erkannt. Bitte anmelden, um den Scan abzuschließen.</div>` : ''}
      <form id="login-form" autocomplete="on">
        <label>Benutzername<input name="username" autocomplete="username" autocapitalize="none" required></label>
        <label>Passwort<input name="password" type="password" autocomplete="current-password" required></label>
        <button class="btn btn-primary btn-block btn-lg" type="submit">Anmelden</button>
      </form>
      ${!window.isSecureContext ? html`<div class="notice warn">Hinweis: Diese Seite wird nicht über HTTPS aufgerufen. Kamera und GPS funktionieren im Browser nur über HTTPS.</div>` : ''}
    </div>
    ${cfg.demoLogins.length ? html`
    <div class="demo-box">
      <h3>🎬 Demo-Zugänge</h3>
      <p class="muted">Zum Ausprobieren antippen – die Felder werden ausgefüllt.</p>
      <div class="demo-logins">
        ${cfg.demoLogins.map((d) => html`<button class="demo-login" data-u="${d.username}" data-p="${d.password}">
          <strong>${d.role}</strong><span>${d.username} / ${d.password}</span></button>`)}
      </div>
    </div>` : ''}
  </div>`);
  const form = app.querySelector('#login-form');
  app.querySelectorAll('.demo-login').forEach((b) => b.addEventListener('click', () => {
    form.username.value = b.dataset.u;
    form.password.value = b.dataset.p;
    form.querySelector('button').focus();
  }));
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    await submitting(form.querySelector('button'), () => post('/auth/login', formData(form))).then(onSuccess).catch(() => {});
  });
}

export function renderPasswordGate(app, me, onDone) {
  app.innerHTML = String(html`<div class="center-page"><div class="card narrow">
    <h2>Neues Passwort festlegen</h2>
    <p>Hallo ${me.displayName}, bitte vergeben Sie vor der ersten Nutzung ein eigenes Passwort (mind. 8 Zeichen).</p>
    <form id="pw">
      <label>Aktuelles (Start-)Passwort<input type="password" name="currentPassword" autocomplete="current-password" required></label>
      <label>Neues Passwort<input type="password" name="newPassword" autocomplete="new-password" minlength="8" required></label>
      <label>Neues Passwort wiederholen<input type="password" name="repeat" autocomplete="new-password" minlength="8" required></label>
      <button class="btn btn-primary btn-block" type="submit">Speichern</button>
    </form>
    <button class="btn btn-link" id="lo">Abmelden</button></div></div>`);
  app.querySelector('#lo').onclick = logout;
  const f = app.querySelector('#pw');
  f.addEventListener('submit', async (e) => {
    e.preventDefault();
    const d = formData(f);
    if (d.newPassword !== d.repeat) return toast('Die Passwörter stimmen nicht überein.', 'error');
    await submitting(f.querySelector('button'), () => post('/auth/password', d)).then(() => { toast('Passwort geändert.', 'success'); onDone(); }).catch(() => {});
  });
}

export function renderPrivacyGate(app, me, onDone) {
  app.innerHTML = String(html`<div class="center-page"><div class="card narrow">
    <h2>📍 Hinweis zur Standorterfassung</h2>
    <div class="privacy-text" id="ptext">${me.privacyText}</div>
    <label class="check"><input type="checkbox" id="ok"> Ich habe den Hinweis gelesen und zur Kenntnis genommen.</label>
    <button class="btn btn-primary btn-block" id="accept" disabled>Bestätigen und fortfahren</button>
    <button class="btn btn-link" id="lo">Abmelden</button></div></div>`);
  const ok = app.querySelector('#ok');
  const btn = app.querySelector('#accept');
  ok.onchange = () => { btn.disabled = !ok.checked; };
  app.querySelector('#lo').onclick = logout;
  btn.onclick = () => submitting(btn, () => post('/auth/privacy', { version: me.privacyVersion })).then(onDone).catch(() => {});
}
