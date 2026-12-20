// Stempel-Terminal: Mitarbeiter ohne funktionierendes Handy stempeln mit Benutzername + PIN
// über das Handy eines Kollegen oder ein Filial-Tablet. GPS kommt vom benutzten Gerät.
import { post } from '../api.js';
import { html, toast, formData, submitting, fmtTime } from '../ui.js';

export function terminalView(root, me) {
  sessionStorage.removeItem('sg_terminal');
  const isEmp = me.role === 'employee';
  root.innerHTML = String(html`
    <section class="terminal">
      <h2 class="page-title">📱 ${isEmp ? 'Für Kollegen stempeln' : 'Stempel-Terminal'}</h2>
      <div class="card">
        <p class="small">${isEmp
    ? 'Ein Kollege hat kein funktionierendes Handy? Er meldet sich hier mit seinem Benutzernamen (oder seiner Personalnummer) und seiner persönlichen Stempel-PIN an und scannt den QR-Code. Gespeichert wird der Scan für ihn – mit dem Standort dieses Handys und dem Hinweis, dass Ihr Gerät benutzt wurde.'
    : 'Dieses Gerät dient als Stempel-Terminal (z. B. Tablet in der Filiale oder am Objekt). Mitarbeiter melden sich mit Benutzername/Personalnummer und Stempel-PIN an und scannen anschließend den QR-Code.'}</p>
        <form id="tf" autocomplete="off">
          <label>Benutzername oder Personalnummer<input name="identifier" required autocapitalize="none" autocomplete="off" spellcheck="false"></label>
          <label>Stempel-PIN<input name="pin" type="password" inputmode="numeric" pattern="[0-9]{4,6}" maxlength="6" required autocomplete="off"></label>
          <button class="btn btn-primary btn-block btn-lg" type="submit">Weiter</button>
        </form>
        <p class="muted small">Keine PIN? Die PIN legt jeder Mitarbeiter unter „Konto“ fest – oder die Einsatzleitung setzt sie. Ohne PIN: Einsatzleitung anrufen, sie trägt den Dienst nach.</p>
      </div>
      <div id="who"></div>
    </section>`);
  const f = root.querySelector('#tf');
  f.addEventListener('submit', async (e) => {
    e.preventDefault();
    const d = formData(f);
    const r = await submitting(f.querySelector('button'), () => post('/terminal/identify', d)).catch(() => null);
    if (!r) return;
    sessionStorage.setItem('sg_terminal', JSON.stringify({ ticket: r.ticket, name: r.name }));
    f.reset();
    const who = root.querySelector('#who');
    who.innerHTML = String(html`<div class="card terminal-who">
      <h3>👤 ${r.name}</h3>
      ${r.onDuty ? html`<p>Im Dienst bei <b>${r.onDuty.objectName}</b> seit ${fmtTime(r.onDuty.startedAt)} Uhr.</p>
        <div class="btn-stack">
          <a class="big-btn control" href="#/terminal/scan/control">⟳ Kontrollscan</a>
          <a class="big-btn stop" href="#/terminal/scan/check_out">■ Dienst beenden</a>
        </div>`
    : html`<p>Derzeit nicht im Dienst.</p><a class="big-btn start" href="#/terminal/scan/check_in"><span class="big-ico">▶</span>Dienst beginnen</a>`}
      <button class="btn btn-block" id="cancel">Abbrechen</button>
      <p class="muted small">Die Anmeldung gilt 5 Minuten und nur für einen Scan.</p>
    </div>`);
    who.querySelector('#cancel').onclick = () => { sessionStorage.removeItem('sg_terminal'); who.innerHTML = ''; toast('Abgebrochen.', 'info'); };
    who.scrollIntoView({ behavior: 'smooth' });
  });
}
