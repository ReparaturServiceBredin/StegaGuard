// GPS-Tracker: eigene Ortungsgeräte für das Wachpersonal (Positionen nur während des Dienstes)
import { get, post, put, del } from '../api.js';
import { html, on, toast, modal, formData, submitting, confirmDialog, badge, emptyState, fmtDateTime } from '../ui.js';

const ago = (v) => {
  if (!v) return 'noch nie';
  const min = Math.round((Date.now() - new Date(v)) / 60000);
  if (min < 1) return 'gerade eben';
  if (min < 60) return `vor ${min} Min.`;
  if (min < 48 * 60) return `vor ${Math.round(min / 60)} Std.`;
  return fmtDateTime(v);
};

async function copy(text) {
  try { await navigator.clipboard.writeText(text); toast('Kopiert.', 'success'); } catch { window.prompt('Zum Kopieren markieren:', text); }
}

export async function trackersView(main) {
  const [d, users] = await Promise.all([get('/trackers'), get('/trackers/users')]);
  const reload = () => trackersView(main);
  main.innerHTML = String(html`
    <div class="toolbar"><h2 class="grow">GPS-Tracker</h2><button class="btn btn-primary" id="add">+ Tracker anlegen</button></div>
    ${!d.enabled ? html`<div class="notice warn">Die Tracker-Schnittstelle ist in den Einstellungen abgeschaltet – es werden keine Positionen gespeichert.</div>` : ''}
    <div class="card info-card">
      <p><b>So funktioniert’s:</b> Jeder Mitarbeiter bekommt einen kleinen GPS-Tracker (Akku hält je nach Gerät mehrere Tage). Solange er eingestempelt ist,
        erscheint seine Position live auf der Karte der Live-Übersicht, und die Wegstrecke ist beim Dienst im Protokoll zu sehen.
        <b>Außerhalb des Dienstes wird nichts gespeichert</b> – nur „zuletzt gesehen“ und der Akkustand. Die SOS-Taste am Tracker löst einen Notruf in der Leitstelle aus.</p>
      <p class="muted small">Positionen werden nach ${d.retention_days} Tagen automatisch gelöscht (Einstellungen). Vor dem Einsatz: Mitarbeiter schriftlich informieren und – falls vorhanden – den Betriebsrat beteiligen.</p>
    </div>
    <div class="card table-card">${d.devices.length ? html`<div class="table-wrap"><table class="table">
      <thead><tr><th>Gerät</th><th>Mitarbeiter</th><th>Zuletzt gesehen</th><th>Akku</th><th class="num">Positionen 24 h</th><th></th></tr></thead>
      <tbody>${d.devices.map((x) => html`<tr class="${x.active ? '' : 'inactive'}">
        <td><strong>${x.name}</strong><br><small class="muted mono">${x.identifier}</small>${x.active ? '' : html`<br>${badge('deaktiviert', 'gray')}`}</td>
        <td>${x.display_name || html`<span class="muted">nicht zugeordnet</span>`}${x.subcontractor_name ? html`<br><small class="muted">${x.subcontractor_name}</small>` : ''}</td>
        <td>${ago(x.last_seen_at)}${x.last_seen_at ? html`<br>${x.last_in_shift ? badge('im Dienst – wird aufgezeichnet', 'green') : badge('außer Dienst – keine Aufzeichnung', 'gray')}` : ''}</td>
        <td>${x.last_battery == null ? '–' : html`<span class="${Number(x.last_battery) <= 20 ? 'txt-red' : ''}">${Math.round(x.last_battery)} %</span>`}</td>
        <td class="num">${x.positions_24h}</td>
        <td class="actions"><button class="btn btn-sm" data-setup="${x.id}">Einrichten</button><button class="btn btn-sm" data-edit="${x.id}">Bearbeiten</button>
          <button class="btn btn-sm btn-danger-outline" data-del="${x.id}" aria-label="Löschen">✕</button></td></tr>`)}</tbody></table></div>`
    : emptyState('Noch keine Tracker angelegt.')}</div>

    <h3>Tracker mit eigenem Protokoll (über Traccar)</h3>
    <div class="card">
      <p>Die meisten günstigen Tracker (z. B. GT06/Concox, Teltonika, Queclink, Coban) senden in einem eigenen Format. Dafür einmal den kostenlosen
        <b>Traccar-Server</b> installieren (läuft z. B. auf demselben Server) und dort die Weiterleitung an StegaGuard eintragen:</p>
      <pre class="code">forward.enable = true
forward.json = true
forward.url = ${d.webhook_url}
forward.header = Authorization: Bearer ${d.webhook_token || '‹zuerst Schlüssel erzeugen›'}</pre>
      <p class="muted small">In Traccar heißt das Gerät gleich wie die „Geräte-ID“ hier (meist die IMEI). Geräte direkt mit HTTP-Upload (OsmAnd) oder die Traccar-Client-App auf einem Diensthandy brauchen keinen Traccar-Server: Adresse unter „Einrichten“.</p>
      <div class="form-actions"><button class="btn" id="copyhook" ${d.webhook_token ? '' : 'disabled'}>Konfiguration kopieren</button>
        <button class="btn" id="newhook">${d.webhook_token ? 'Schlüssel erneuern' : 'Schlüssel erzeugen'}</button></div>
    </div>`);

  const form = (x = { active: true }) => {
    const m = modal(x.id ? 'Tracker bearbeiten' : 'Tracker anlegen', html`<form id="tf" class="form-grid">
      <label>Bezeichnung<input name="name" required maxlength="80" value="${x.name || ''}" placeholder="z. B. Tracker 3 (schwarz)"></label>
      <label>Geräte-ID / IMEI<input name="identifier" required maxlength="64" value="${x.identifier || ''}" placeholder="steht auf dem Gerät"></label>
      <label class="span2">Mitarbeiter<select name="user_id"><option value="">– niemand (Gerät im Büro) –</option>
        ${users.map((u) => html`<option value="${u.id}" ${x.user_id === u.id ? 'selected' : ''}>${u.display_name}${u.subcontractor_name ? ` (${u.subcontractor_name})` : ''}</option>`)}</select></label>
      <label class="check span2"><input type="checkbox" name="active" ${x.active ? 'checked' : ''}> aktiv</label>
      <div class="form-actions span2"><button type="button" class="btn" data-close>Abbrechen</button><button class="btn btn-primary" type="submit">Speichern</button></div></form>`);
    const f = m.el.querySelector('#tf');
    f.addEventListener('submit', async (e) => {
      e.preventDefault();
      const r = await submitting(f.querySelector('[type=submit]'), () => (x.id ? put(`/trackers/${x.id}`, formData(f)) : post('/trackers', formData(f)))).catch(() => null);
      if (!r) return;
      m.close();
      toast('Gespeichert.', 'success');
      await reload();
      if (!x.id && r.setup_url) setup({ ...formData(f), setup_url: r.setup_url });
    });
  };

  const setup = (x) => {
    const url = x.setup_url;
    const m = modal(`Einrichten: ${x.name}`, html`
      <p><b>Server-Adresse für das Gerät</b> (OsmAnd-Protokoll, HTTPS):</p>
      <pre class="code wrap">${url}</pre>
      <ol class="small">
        <li><b>Traccar-Client-App</b> (Android/iPhone, z. B. auf einem Diensthandy): Einstellungen → „Server-URL“ = Adresse oben, Intervall z. B. 60 s.</li>
        <li><b>Tracker mit HTTP-Upload</b>: Adresse oben als Ziel eintragen (Protokoll „OsmAnd“ / „HTTP GET“).</li>
        <li><b>Tracker mit eigenem Protokoll</b> (GT06 usw.): über Traccar-Server, siehe Anleitung auf der Tracker-Seite – dort Geräte-ID <b>${x.identifier}</b> verwenden.</li>
      </ol>
      <p class="muted small">Die Adresse enthält einen geheimen Schlüssel. Bei Verlust des Geräts „Neuen Schlüssel“ wählen – die alte Adresse funktioniert dann nicht mehr.</p>
      <div class="form-actions"><button class="btn" id="cp">Adresse kopieren</button>${x.id ? html`<button class="btn btn-danger-outline" id="rt">Neuen Schlüssel</button>` : ''}<button class="btn btn-primary" data-close>Fertig</button></div>`);
    m.el.querySelector('#cp').addEventListener('click', () => copy(url));
    const rt = m.el.querySelector('#rt');
    if (rt) rt.addEventListener('click', async () => {
      if (!(await confirmDialog('Neuen Schlüssel erzeugen? Das Gerät muss danach mit der neuen Adresse eingerichtet werden.', { ok: 'Erneuern', danger: true }))) return;
      const r = await post(`/trackers/${x.id}/token`, {});
      m.close();
      await reload();
      setup({ ...x, setup_url: r.setup_url });
    });
  };

  const byId = (id) => d.devices.find((x) => x.id === Number(id));
  main.querySelector('#add').addEventListener('click', () => form());
  on(main, 'click', '[data-edit]', (e, b) => form(byId(b.dataset.edit)));
  on(main, 'click', '[data-setup]', (e, b) => setup(byId(b.dataset.setup)));
  on(main, 'click', '[data-del]', async (e, b) => {
    if (!(await confirmDialog('Tracker löschen? Bereits aufgezeichnete Wegstrecken dieses Geräts werden ebenfalls gelöscht.', { ok: 'Löschen', danger: true }))) return;
    await del(`/trackers/${b.dataset.del}`).then(reload).catch((x) => toast(x.message, 'error'));
  });
  main.querySelector('#copyhook').addEventListener('click', () => copy(main.querySelector('pre.code').textContent));
  main.querySelector('#newhook').addEventListener('click', async () => {
    if (d.webhook_token && !(await confirmDialog('Neuen Schlüssel erzeugen? Danach muss er auch im Traccar-Server geändert werden.', { ok: 'Erneuern', danger: true }))) return;
    await post('/trackers/webhook-token', {});
    reload();
  });
}
