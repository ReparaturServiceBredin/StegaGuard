// Schlüssel & Ausrüstung: Mitarbeiter-App (übernehmen/übergeben mit Unterschrift) und Verwaltung (Liste, Protokoll)
import { get, post, put, del } from '../api.js';
import { html, on, toast, modal, formData, submitting, confirmDialog, fmtDateTime, badge, emptyState } from '../ui.js';
import { signaturePad } from './signature.js';

export const KEY_KINDS = { key: '🔑 Schlüssel', card: '💳 Karte/Transponder', radio: '📻 Funkgerät', device: '📱 Gerät', document: '📄 Dokument', other: '📦 Sonstiges' };
const kindIco = (k) => (KEY_KINDS[k] || '🔑').split(' ')[0];
const opt = (v, l, cur) => html`<option value="${v}" ${String(cur ?? '') === String(v) ? 'selected' : ''}>${l}</option>`;

/* ======================= Mitarbeiter ======================= */

export async function myKeysView(root) {
  root.innerHTML = '<div class="loading"><div class="spinner"></div></div>';
  const d = await get('/my/keys');
  const inStorage = d.objectKeys.filter((k) => !k.holder_user_id && !k.holder_name);
  const elsewhere = d.objectKeys.filter((k) => (k.holder_user_id || k.holder_name) && !d.mine.some((m) => m.id === k.id));
  root.innerHTML = String(html`
    <section class="keys-view">
      <div class="scan-head control"><button class="icon-btn" id="back" aria-label="Zurück">←</button><h2>🔑 Schlüssel & Ausrüstung</h2></div>
      ${d.shift ? html`<p class="muted">Objekt: <b>${d.shift.object_name}</b></p>` : html`<p class="notice">Sie sind nicht im Dienst. Übernehmen ist nur während eines Dienstes möglich.</p>`}
      <div class="card">
        <h3>Bei mir (${d.mine.length})</h3>
        ${d.mine.length ? html`<form id="mine"><ul class="key-list">${d.mine.map((k) => html`<li><label class="check"><input type="checkbox" name="k" value="${k.id}">
          <span>${kindIco(k.kind)} <b>${k.label}</b>${k.code ? html` <small class="muted">${k.code}</small>` : ''}<br><small class="muted">${k.object_name} · seit ${fmtDateTime(k.held_since)}</small></span></label></li>`)}</ul>
          <button class="btn btn-primary btn-block" type="submit">Ausgewählte übergeben …</button></form>` : html`<p class="muted small">Sie haben keine Schlüssel oder Ausrüstung.</p>`}
      </div>
      ${d.shift ? html`<div class="card">
        <h3>In der Aufbewahrung (${inStorage.length})</h3>
        ${inStorage.length ? html`<form id="take"><ul class="key-list">${inStorage.map((k) => html`<li><label class="check"><input type="checkbox" name="k" value="${k.id}">
          <span>${kindIco(k.kind)} <b>${k.label}</b>${k.code ? html` <small class="muted">${k.code}</small>` : ''}${k.home ? html`<br><small class="muted">${k.home}</small>` : ''}</span></label></li>`)}</ul>
          <button class="btn btn-block" type="submit">Ausgewählte übernehmen</button></form>` : html`<p class="muted small">Nichts in der Aufbewahrung.</p>`}
      </div>
      ${elsewhere.length ? html`<div class="card"><h3>Bei anderen</h3><ul class="key-list plain">${elsewhere.map((k) => html`<li>${kindIco(k.kind)} <b>${k.label}</b> – ${k.holder}<br><small class="muted">seit ${fmtDateTime(k.held_since)}</small></li>`)}</ul>
        <p class="muted small">Die Übergabe erfolgt über das Handy des aktuellen Besitzers.</p></div>` : ''}` : ''}
    </section>`);
  root.querySelector('#back').onclick = () => { location.hash = '#/'; };
  const checked = (f) => [...f.querySelectorAll('input[name=k]:checked')].map((x) => Number(x.value));
  const tf = root.querySelector('#take');
  if (tf) tf.addEventListener('submit', async (e) => {
    e.preventDefault();
    const ids = checked(tf);
    if (!ids.length) return toast('Bitte mindestens einen Eintrag auswählen.', 'warn');
    await submitting(tf.querySelector('button'), () => post('/my/keys/take', { key_ids: ids }))
      .then(() => { toast('Übernommen – im Protokoll vermerkt.', 'success'); myKeysView(root); }).catch(() => {});
  });
  const mf = root.querySelector('#mine');
  if (mf) mf.addEventListener('submit', (e) => {
    e.preventDefault();
    const ids = checked(mf);
    if (!ids.length) return toast('Bitte mindestens einen Eintrag auswählen.', 'warn');
    handoverDialog({ ids, labels: d.mine.filter((k) => ids.includes(k.id)).map((k) => k.label), colleagues: d.colleagues, endpoint: '/my/keys/handover', done: () => myKeysView(root) });
  });
}

/** Übergabe-Dialog mit Empfängerauswahl und Unterschrift des Empfängers. */
function handoverDialog({ ids, labels, colleagues, endpoint, done, users = null }) {
  const people = users || colleagues || [];
  const m = modal('Übergabe', html`
    <form id="hf" class="form-stack">
      <p><b>${labels.join(', ')}</b></p>
      <label>Empfänger<select name="to" id="to" required>
        ${people.length ? html`<optgroup label="Mitarbeiter">${people.map((u) => opt(`u:${u.id}`, u.display_name))}</optgroup>` : ''}
        <option value="external">Kunde / Hausmeister / Sonstige (Name eingeben)</option>
        <option value="storage">Zurück in die Aufbewahrung (z. B. Schlüsseltresor)</option>
      </select></label>
      <label id="lname" hidden>Name des Empfängers<input name="to_label" autocomplete="off" placeholder="z. B. H. Schmid (Hausmeister)"></label>
      <label>Bemerkung (optional)<input name="note" maxlength="500" placeholder="z. B. Bund vollständig, 5 Schlüssel"></label>
      <div id="sigbox"><p class="small"><b>Unterschrift des Empfängers</b> – bitte das Handy übergeben:</p>
        <div class="sig-wrap"><canvas id="pad" aria-label="Unterschriftenfeld"></canvas><button type="button" class="btn btn-sm" id="clr">Löschen</button></div></div>
      <button class="btn btn-primary btn-block btn-lg" type="submit">Übergabe bestätigen</button>
    </form>`, { onClose: () => pad && pad.destroy() });
  const f = m.el.querySelector('#hf');
  const pad = signaturePad(m.el.querySelector('#pad'));
  m.el.querySelector('#clr').onclick = () => pad.clear();
  const sync = () => {
    const v = f.to.value;
    m.el.querySelector('#lname').hidden = v !== 'external';
    f.to_label.required = v === 'external';
    m.el.querySelector('#sigbox').hidden = v === 'storage';
  };
  f.to.onchange = sync;
  sync();
  f.addEventListener('submit', async (e) => {
    e.preventDefault();
    const d = formData(f);
    const body = { key_ids: ids, note: d.note };
    if (d.to === 'storage') body.to_kind = 'storage';
    else if (d.to === 'external') Object.assign(body, { to_kind: 'external', to_label: d.to_label, signer_name: d.to_label });
    else Object.assign(body, { to_kind: 'employee', to_user_id: Number(d.to.slice(2)) });
    if (body.to_kind !== 'storage') {
      if (pad.isEmpty()) return toast('Bitte den Empfänger unterschreiben lassen.', 'warn');
      body.strokes = pad.value();
    }
    await submitting(f.querySelector('[type=submit]'), () => post(endpoint, body))
      .then((r) => { toast('Übergabe protokolliert.', 'success'); m.close(); done(r); }).catch(() => {});
  });
}

/* ======================= Verwaltung ======================= */

export async function keysAdminView(main, me) {
  const lead = ['superadmin', 'branch_admin'].includes(me.role);
  const saved = sessionStorage.getItem('sg_keys_obj') || '';
  const [objects, keys, handovers, users] = await Promise.all([
    get('/objects'), get('/keys', saved ? { object_id: saved } : {}), get('/keys/handovers', saved ? { object_id: saved } : {}),
    lead ? get('/shifts/manual/options').then((o) => o.users).catch(() => []) : Promise.resolve([]),
  ]);
  const out = keys.filter((k) => k.holder);
  main.innerHTML = String(html`
    <div class="toolbar">
      <label>Objekt <select id="obj">${opt('', 'Alle Objekte', saved)}${objects.map((o) => opt(o.id, o.name, saved))}</select></label>
      <span class="spacer"></span>
      ${lead ? html`<button class="btn" id="hand">Ausgabe/Rücknahme …</button><button class="btn btn-primary" id="add">+ Schlüssel/Ausrüstung</button>` : ''}
    </div>
    <div class="stat-row">
      <div class="card stat"><span>Gesamt</span><strong>${keys.length}</strong></div>
      <div class="card stat"><span>Ausgegeben</span><strong>${out.length}</strong></div>
      <div class="card stat"><span>In Aufbewahrung</span><strong>${keys.length - out.length}</strong></div>
    </div>
    <div class="card table-card">${keys.length ? html`<div class="table-wrap"><table class="table"><thead><tr><th>Bezeichnung</th><th>Objekt</th><th>Wo ist es gerade?</th><th>seit</th><th></th></tr></thead>
      <tbody>${keys.map((k) => html`<tr>
        <td>${kindIco(k.kind)} <strong>${k.label}</strong>${k.code ? html` <small class="muted">${k.code}</small>` : ''}${k.home ? html`<br><small class="muted">Aufbewahrung: ${k.home}</small>` : ''}</td>
        <td>${k.object_name}</td>
        <td>${k.holder ? badge(k.holder, k.holder_user_id ? 'blue' : 'purple') : badge('in Aufbewahrung', 'green')}</td>
        <td><small>${k.held_since ? fmtDateTime(k.held_since) : ''}</small></td>
        <td class="actions"><button class="btn btn-sm" data-hist="${k.id}">Verlauf</button>${lead ? html`<button class="btn btn-sm" data-edit="${k.id}">Bearbeiten</button>` : ''}</td></tr>`)}</tbody></table></div>`
    : emptyState('Noch keine Schlüssel oder Ausrüstung erfasst.')}</div>
    <div class="card"><h3>Übergabeprotokoll</h3>
      ${handovers.length ? html`<div class="table-wrap"><table class="table table-sm"><thead><tr><th>Zeit</th><th>Objekt</th><th>Gegenstände</th><th>von</th><th>an</th><th></th></tr></thead>
      <tbody>${handovers.map((x) => html`<tr><td>${fmtDateTime(x.created_at)}</td><td>${x.object_name}</td><td>${(x.items || []).join(', ')}</td><td>${x.from_label}</td>
        <td>${x.to_label} ${x.signed ? badge('unterschrieben', 'green') : ''}</td>
        <td><a class="btn btn-sm" href="/api/keys/handovers/${x.id}.pdf" target="_blank" rel="noopener">PDF</a></td></tr>`)}</tbody></table></div>` : html`<p class="muted">Noch keine Übergaben.</p>`}
    </div>`);
  const reload = () => keysAdminView(main, me);
  main.querySelector('#obj').onchange = (e) => { sessionStorage.setItem('sg_keys_obj', e.target.value); reload(); };
  const form = (k = { kind: 'key', active: true, object_id: saved }) => {
    const m = modal(k.id ? 'Bearbeiten' : 'Schlüssel/Ausrüstung anlegen', html`<form id="kf" class="form-grid">
      ${!k.id ? html`<label class="span2">Objekt<select name="object_id" required>${opt('', '– bitte wählen –', k.object_id)}${objects.map((o) => opt(o.id, o.name, k.object_id))}</select></label>` : ''}
      <label>Bezeichnung<input name="label" value="${k.label || ''}" required maxlength="120" placeholder="z. B. Generalschlüssel Tor Nord"></label>
      <label>Art<select name="kind">${Object.entries(KEY_KINDS).map(([v, l]) => opt(v, l, k.kind))}</select></label>
      <label>Nummer (optional)<input name="code" value="${k.code || ''}" maxlength="60" placeholder="z. B. S-12"></label>
      <label>Aufbewahrungsort<input name="home" value="${k.home || ''}" maxlength="160" placeholder="z. B. Schlüsseltresor Pforte"></label>
      <label class="check span2"><input type="checkbox" name="active" ${k.active ? 'checked' : ''}> aktiv</label>
      <div class="form-actions span2">${k.id ? html`<button type="button" class="btn btn-danger-outline" id="kdel">Löschen</button>` : ''}<span class="spacer"></span>
        <button type="button" class="btn" data-close>Abbrechen</button><button class="btn btn-primary" type="submit">Speichern</button></div></form>`);
    const f = m.el.querySelector('#kf');
    f.addEventListener('submit', async (e) => {
      e.preventDefault();
      await submitting(f.querySelector('[type=submit]'), () => (k.id ? put(`/keys/${k.id}`, formData(f)) : post('/keys', formData(f))))
        .then(() => { toast('Gespeichert.', 'success'); m.close(); reload(); }).catch(() => {});
    });
    const kd = m.el.querySelector('#kdel');
    if (kd) kd.onclick = async () => {
      if (!(await confirmDialog('Eintrag löschen? Mit vorhandenem Protokoll wird er nur deaktiviert.', { ok: 'Löschen', danger: true }))) return;
      await del(`/keys/${k.id}`).then(() => { m.close(); reload(); }).catch((er) => toast(er.message, 'error'));
    };
  };
  const add = main.querySelector('#add');
  if (add) add.onclick = () => form();
  on(main, 'click', '[data-edit]', (e, b) => form(keys.find((k) => k.id === Number(b.dataset.edit))));
  on(main, 'click', '[data-hist]', async (e, b) => {
    const k = keys.find((x) => x.id === Number(b.dataset.hist));
    const list = await get('/keys/handovers', { key_id: k.id });
    modal(`Verlauf: ${k.label}`, list.length ? html`<ul class="timeline">${list.map((x) => html`<li><b>${fmtDateTime(x.created_at)}</b> ${x.from_label} → <b>${x.to_label}</b>
      ${x.signed ? badge('unterschrieben', 'green') : ''} <a href="/api/keys/handovers/${x.id}.pdf" target="_blank" rel="noopener">PDF</a>${x.note ? html`<br><small>${x.note}</small>` : ''}</li>`)}</ul>` : html`<p class="muted">Noch keine Übergaben.</p>`);
  });
  const hb = main.querySelector('#hand');
  if (hb) hb.onclick = () => {
    if (!keys.length) return toast('Bitte zuerst Schlüssel anlegen.', 'warn');
    const m = modal('Ausgabe / Rücknahme', html`<form id="sel" class="form-stack">
      <p class="small">Für Übergaben im Büro, z. B. Schlüssel an den Kunden zurückgeben oder einem Mitarbeiter vorab aushändigen.</p>
      <ul class="key-list">${keys.map((k) => html`<li><label class="check"><input type="checkbox" name="k" value="${k.id}"><span>${kindIco(k.kind)} <b>${k.label}</b> · ${k.object_name}<br><small class="muted">${k.holder || 'in Aufbewahrung'}</small></span></label></li>`)}</ul>
      <button class="btn btn-primary btn-block" type="submit">Weiter</button></form>`);
    const f = m.el.querySelector('#sel');
    f.addEventListener('submit', (e) => {
      e.preventDefault();
      const ids = [...f.querySelectorAll('input[name=k]:checked')].map((x) => Number(x.value));
      if (!ids.length) return toast('Bitte mindestens einen Eintrag auswählen.', 'warn');
      const objs = new Set(keys.filter((k) => ids.includes(k.id)).map((k) => k.object_id));
      if (objs.size > 1) return toast('Bitte nur Gegenstände eines Objekts gemeinsam übergeben.', 'warn');
      m.close();
      handoverDialog({ ids, labels: keys.filter((k) => ids.includes(k.id)).map((k) => k.label), users, endpoint: '/keys/handover', done: reload });
    });
  };
}
