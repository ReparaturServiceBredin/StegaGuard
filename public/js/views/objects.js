// Objekte: Liste, Bearbeiten mit Karte (Koordinaten per Klick), QR-Codes und Kontrollpunkte
import { get, post, put, del, downloadUrl } from '../api.js';
import { html, on, toast, modal, formData, submitting, confirmDialog, fmtDateTime, badge, emptyState } from '../ui.js';
import { createMap } from '../map.js';

export async function objectsView(main, me) {
  const sup = me.role === 'superadmin';
  const rows = await get('/objects');
  main.innerHTML = String(html`
    <div class="toolbar">
      <input type="search" id="q" placeholder="Objekt suchen …">
      <span class="spacer"></span>
      <a class="btn" href="${downloadUrl('/qr.pdf')}" download>🖨️ Alle QR-Codes (PDF)</a>
      ${sup ? html`<a class="btn btn-primary" href="#/objects/new">+ Neues Objekt</a>` : ''}
    </div>
    <div class="card table-card">${rows.length ? html`<div class="table-wrap"><table class="table" id="tbl">
      <thead><tr><th>Objekt</th><th>Filiale</th><th class="num">Radius</th><th>Kontrollgang</th><th class="num">Kontrollpkt.</th><th>Subunternehmer</th><th>Status</th></tr></thead>
      <tbody>${rows.map((o) => html`<tr class="clickable" data-href="#/objects/${o.id}" data-search="${(o.name + ' ' + (o.address || '') + ' ' + o.branch_name).toLowerCase()}">
        <td><strong>${o.name}</strong><br><small class="muted">${o.address || ''}</small></td>
        <td>${o.branch_name}</td><td class="num">${o.radius_m} m</td>
        <td>${o.control_interval_min ? `alle ${o.control_interval_min} Min.` : '–'}${o.welfare_interval_min ? html`<br><small class="muted">🛟 Lebenszeichen ${o.welfare_interval_min} Min.</small>` : ''}</td>
        <td class="num">${o.checkpoint_count}</td><td><small>${o.subcontractors || '–'}</small></td>
        <td>${o.active ? badge('aktiv', 'green') : badge('inaktiv', 'gray')}${!o.qr_active ? badge('QR gesperrt', 'red') : ''}</td></tr>`)}</tbody></table></div>`
    : emptyState('Noch keine Objekte angelegt.')}</div>`);
  on(main, 'click', '[data-href]', (e, tr) => { location.hash = tr.dataset.href; });
  const q = main.querySelector('#q');
  q.oninput = () => main.querySelectorAll('[data-search]').forEach((tr) => { tr.hidden = !tr.dataset.search.includes(q.value.toLowerCase()); });
}

export async function objectEditView(main, me, idParam) {
  const sup = me.role === 'superadmin';
  const isNew = idParam === 'new';
  if (isNew && !sup) { location.hash = '#/objects'; return; }
  const [branches, o, settings, customers, qtypes] = await Promise.all([
    get('/branches'),
    isNew ? Promise.resolve({ radius_m: 150, active: true, lat: null, lng: null, checkpoints: [] }) : get(`/objects/${idParam}`),
    sup ? get('/settings') : Promise.resolve(null),
    sup ? get('/customers') : Promise.resolve([]),
    get('/qualification-types'),
  ]);
  const reqQ = o.required_qualification_ids || [];
  const ro = !sup ? 'disabled' : '';
  const opt = (v, l, cur) => html`<option value="${v}" ${String(cur ?? '') === String(v) ? 'selected' : ''}>${l}</option>`;
  main.innerHTML = String(html`
    <a href="#/objects" class="back-link">← Zurück zu den Objekten</a>
    <div class="obj-grid">
      <div class="card">
        <h2>${isNew ? 'Neues Objekt' : o.name}</h2>
        <form id="of" class="form-grid">
          <label class="span2">Name<input name="name" value="${o.name || ''}" required ${ro}></label>
          <label>Filiale<select name="branch_id" required ${ro}>${opt('', '– bitte wählen –', o.branch_id)}${branches.map((b) => opt(b.id, b.name, o.branch_id))}</select></label>
          <label>Erlaubter Radius (m)<input type="number" name="radius_m" min="10" max="10000" value="${o.radius_m}" required ${ro}></label>
          <fieldset class="span2"><legend>Pflicht-Qualifikationen für dieses Objekt</legend><div class="check-grid">
            ${qtypes.filter((t) => t.active || reqQ.includes(t.id)).map((t) => html`<label class="check"><input type="checkbox" name="required_qualification_ids[]" value="${t.id}" ${reqQ.includes(t.id) ? 'checked' : ''} ${ro}> ${t.name}</label>`)}</div>
            <small class="muted">Wachpersonal ohne gültigen Nachweis kann hier nicht eingeplant werden (zusätzlich zum §34a-Grundnachweis).</small></fieldset>
          ${sup ? html`<label class="span2">Kunde (Auftraggeber)<select name="customer_id">${opt('', '– kein Kunde –', o.customer_id)}${customers.map((c) => opt(c.id, c.name, o.customer_id))}</select></label>` : ''}
          <label class="span2">Adresse
            <div class="input-row"><input name="address" value="${o.address || ''}" ${ro}>${sup ? html`<button type="button" class="btn" id="geo">📍 Suchen</button>` : ''}</div></label>
          <label>Breitengrad<input name="lat" value="${o.lat ?? ''}" required inputmode="decimal" ${ro}></label>
          <label>Längengrad<input name="lng" value="${o.lng ?? ''}" required inputmode="decimal" ${ro}></label>
          <p class="span2 muted small">${sup ? 'Tipp: Auf die Karte klicken, um die Koordinaten zu setzen. Der Kreis zeigt den erlaubten Radius (Geofence).' : ''}</p>
          <label>Kontrollscan alle … Minuten<input type="number" name="control_interval_min" min="5" max="1440" value="${o.control_interval_min ?? ''}" placeholder="leer = keine Intervalle" ${ro}></label>
          <label>Alleinarbeit: „Alles in Ordnung?“ alle … Minuten<input type="number" name="welfare_interval_min" min="5" max="240" value="${o.welfare_interval_min ?? ''}" placeholder="leer = aus" ${ro}></label>
          <label>Max. Dienstdauer (Std.)<input type="number" name="max_shift_hours" min="1" max="72" value="${o.max_shift_hours ?? ''}" placeholder="Standard${settings ? ` (${settings.max_shift_hours})` : ''}" ${ro}></label>
          <label class="span2">Außerhalb des Radius
            <select name="geofence_mode" ${ro}>${opt('', `Firmeneinstellung${settings ? ` (${settings.geofence_mode === 'block' ? 'blockieren' : 'speichern + markieren'})` : ''}`, o.geofence_mode)}
              ${opt('flag', 'Scan speichern, aber rot markieren', o.geofence_mode)}${opt('block', 'Scan blockieren', o.geofence_mode)}</select></label>
          <label class="span2">Hinweise für das Wachpersonal / intern<textarea name="notes" rows="3" ${ro}>${o.notes || ''}</textarea></label>
          <label class="check span2"><input type="checkbox" name="active" ${o.active ? 'checked' : ''} ${ro}> Objekt aktiv</label>
          ${sup ? html`<div class="form-actions span2">
            ${!isNew ? html`<button type="button" class="btn btn-danger-outline" id="delete">Löschen</button>` : ''}
            <span class="spacer"></span><button class="btn btn-primary" type="submit">Speichern</button></div>` : ''}
        </form>
      </div>
      <div class="card map-card"><div id="omap" class="map map-tall"></div></div>
    </div>
    ${!isNew ? html`<div class="obj-grid">
      <div class="card">
        <div class="card-head"><h3>QR-Code Objekt (Dienstbeginn/-ende)</h3>${o.qr_active ? badge('aktiv', 'green') : badge('gesperrt', 'red')}</div>
        <div class="qr-box">
          <img src="/api/objects/${o.id}/qr.png?v=${encodeURIComponent(o.qr_generated_at)}" alt="QR-Code ${o.name}" class="qr-img ${o.qr_active ? '' : 'qr-off'}">
          <div>
            <p class="small muted">Erzeugt: ${fmtDateTime(o.qr_generated_at)}<br>Der Code enthält ein signiertes, nicht erratbares Token.</p>
            <div class="btn-col">
              <a class="btn" href="${downloadUrl('/qr.pdf', { objects: o.id })}" download>🖨️ PDF (inkl. Kontrollpunkte)</a>
              ${sup ? html`<button class="btn" id="regen">🔄 Neu erzeugen</button>
                <button class="btn ${o.qr_active ? 'btn-danger-outline' : ''}" id="lock">${o.qr_active ? '🔒 Sperren' : '🔓 Entsperren'}</button>` : ''}
            </div>
          </div>
        </div>
      </div>
      <div class="card">
        <div class="card-head"><h3>Kontrollpunkte</h3>${sup ? html`<button class="btn btn-sm btn-primary" id="addcp">+ Kontrollpunkt</button>` : ''}</div>
        ${o.checkpoints.length ? html`<ul class="cp-list">${o.checkpoints.map((c) => html`<li>
          <img src="/api/checkpoints/${c.id}/qr.png?v=${encodeURIComponent(c.qr_generated_at)}" alt="" class="qr-thumb">
          <div class="cp-main"><strong>${c.name}</strong>${!c.active ? badge('inaktiv', 'gray') : ''}<small class="muted">erzeugt ${fmtDateTime(c.qr_generated_at)}</small></div>
          ${sup ? html`<div class="cp-actions"><button class="btn btn-sm" data-cp-edit="${c.id}" data-name="${c.name}" data-active="${c.active}">Bearbeiten</button>
            <button class="btn btn-sm" data-cp-regen="${c.id}">Neu erzeugen</button><button class="btn btn-sm btn-danger-outline" data-cp-del="${c.id}">✕</button></div>` : ''}
        </li>`)}</ul>` : emptyState('Keine Kontrollpunkte. Kontrollscans sind auch mit dem Objekt-QR-Code möglich.')}
      </div></div>` : ''}`);

  // ---- Karte ----
  const form = main.querySelector('#of');
  let mapCtx;
  try {
    const center = o.lat != null ? [o.lat, o.lng] : [49.1427, 9.2109];
    mapCtx = await createMap(main.querySelector('#omap'), { center, zoom: o.lat != null ? 16 : 11 });
  } catch {}
  let marker = null;
  let circle = null;
  const draw = () => {
    if (!mapCtx) return;
    const { L, map } = mapCtx;
    const lat = parseFloat(String(form.lat.value).replace(',', '.'));
    const lng = parseFloat(String(form.lng.value).replace(',', '.'));
    const r = parseInt(form.radius_m.value, 10) || 0;
    if (!Number.isFinite(lat) || !Number.isFinite(lng)) return;
    if (!marker) {
      marker = L.marker([lat, lng], { draggable: sup }).addTo(map);
      marker.on('dragend', () => { const p = marker.getLatLng(); setPos(p.lat, p.lng, false); });
      circle = L.circle([lat, lng], { radius: r, color: '#ed1c24', weight: 2, fillOpacity: 0.15 }).addTo(map);
    } else {
      marker.setLatLng([lat, lng]);
      circle.setLatLng([lat, lng]);
      circle.setRadius(r);
    }
  };
  const setPos = (lat, lng, pan = true) => {
    form.lat.value = lat.toFixed(6);
    form.lng.value = lng.toFixed(6);
    draw();
    if (pan && mapCtx) mapCtx.map.panTo([lat, lng]);
  };
  // Leaflet lädt keine Standard-Marker-Bilder ohne Pfad – Pfad setzen
  if (mapCtx) {
    mapCtx.L.Icon.Default.imagePath = '/vendor/leaflet/images/';
    draw();
    if (sup) mapCtx.map.on('click', (e) => setPos(e.latlng.lat, e.latlng.lng, false));
  }
  ['lat', 'lng', 'radius_m'].forEach((n) => form[n].addEventListener('input', draw));

  const geo = main.querySelector('#geo');
  if (geo) geo.onclick = async () => {
    const qv = form.address.value.trim();
    if (!qv) return toast('Bitte zuerst eine Adresse eingeben.', 'warn');
    await submitting(geo, async () => {
      const r = await fetch(`https://nominatim.openstreetmap.org/search?format=json&limit=1&countrycodes=de&q=${encodeURIComponent(qv)}`, { headers: { 'Accept-Language': 'de' } });
      const j = await r.json();
      if (!j.length) throw new Error('Adresse nicht gefunden – bitte Position auf der Karte anklicken.');
      setPos(parseFloat(j[0].lat), parseFloat(j[0].lon));
      mapCtx && mapCtx.map.setZoom(17);
    }).catch(() => {});
  };

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const d = formData(form);
    d.lat = String(d.lat).replace(',', '.');
    d.lng = String(d.lng).replace(',', '.');
    await submitting(form.querySelector('[type=submit]'), async () => {
      if (isNew) {
        const r = await post('/objects', d);
        toast('Objekt angelegt. QR-Code wurde erzeugt.', 'success');
        location.hash = `#/objects/${r.id}`;
      } else {
        await put(`/objects/${o.id}`, d);
        toast('Gespeichert.', 'success');
      }
    }).catch(() => {});
  });

  const reload = () => objectEditView(main, me, idParam);
  const bind = (sel, fn) => { const el = main.querySelector(sel); if (el) el.onclick = fn; };
  bind('#delete', async () => {
    if (!(await confirmDialog(`Objekt „${o.name}“ wirklich löschen?`, { ok: 'Löschen', danger: true }))) return;
    await del(`/objects/${o.id}`).then(() => { toast('Objekt gelöscht.', 'success'); location.hash = '#/objects'; }).catch((er) => toast(er.message, 'error', 7000));
  });
  bind('#regen', async () => {
    if (!(await confirmDialog('Neuen QR-Code erzeugen?\n\nDer bisherige Aushang wird sofort ungültig und muss ersetzt werden.', { ok: 'Neu erzeugen', danger: true }))) return;
    await post(`/objects/${o.id}/qr/regenerate`);
    toast('Neuer QR-Code erzeugt. Bitte neu ausdrucken.', 'success');
    reload();
  });
  bind('#lock', async () => {
    const lock = o.qr_active;
    if (lock && !(await confirmDialog('QR-Code sperren? Check-ins mit diesem Code sind dann nicht mehr möglich.', { ok: 'Sperren', danger: true }))) return;
    await post(`/objects/${o.id}/qr/active`, { active: !lock });
    reload();
  });
  bind('#addcp', () => cpForm(o.id, null, reload));
  on(main, 'click', '[data-cp-edit]', (e, b) => cpForm(o.id, { id: b.dataset.cpEdit, name: b.dataset.name, active: b.dataset.active === 'true' }, reload));
  on(main, 'click', '[data-cp-regen]', async (e, b) => {
    if (!(await confirmDialog('QR-Code des Kontrollpunkts neu erzeugen? Der alte Aushang wird ungültig.', { danger: true }))) return;
    await post(`/checkpoints/${b.dataset.cpRegen}/qr/regenerate`);
    reload();
  });
  on(main, 'click', '[data-cp-del]', async (e, b) => {
    if (!(await confirmDialog('Kontrollpunkt löschen?', { ok: 'Löschen', danger: true }))) return;
    await del(`/checkpoints/${b.dataset.cpDel}`);
    reload();
  });
  return () => { if (mapCtx) mapCtx.map.remove(); };
}

function cpForm(objectId, cp, done) {
  const m = modal(cp ? 'Kontrollpunkt bearbeiten' : 'Neuer Kontrollpunkt', html`<form id="cpf">
    <label>Bezeichnung (z. B. „Tor Nord“, „Halle 2“)<input name="name" value="${cp ? cp.name : ''}" required></label>
    ${cp ? html`<label class="check"><input type="checkbox" name="active" ${cp.active ? 'checked' : ''}> aktiv</label>` : ''}
    <div class="form-actions"><button type="button" class="btn" data-close>Abbrechen</button><button class="btn btn-primary" type="submit">Speichern</button></div></form>`);
  const f = m.el.querySelector('#cpf');
  f.addEventListener('submit', async (e) => {
    e.preventDefault();
    await submitting(f.querySelector('[type=submit]'), () => (cp ? put(`/checkpoints/${cp.id}`, formData(f)) : post(`/objects/${objectId}/checkpoints`, formData(f))))
      .then(() => { m.close(); done(); }).catch(() => {});
  });
}
