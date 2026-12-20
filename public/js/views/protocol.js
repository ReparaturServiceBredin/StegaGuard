// Protokoll (Dienste/Scans), Dienst-Details mit Korrektur, Stundenauswertung
import { get, put, post, downloadUrl } from '../api.js';
import { html, raw, on, toast, modal, formData, submitting, fmtDateTime, fmtTime, fmtDate, fmtHours, isoDate, toLocalInput, fromLocalInput, SCAN_TYPES, ALERT_TYPES, ALERT_COLORS, SEVERITY, badge, emptyState, signatureSvg, photoThumbs } from '../ui.js';
import { createMap, dotIcon } from '../map.js';

/** Filterleiste (Zeitraum, Filiale, Objekt, Subunternehmer, Mitarbeiter). Speichert Auswahl in sessionStorage. */
export async function filterBar(el, me, onChange, extra = '') {
  const saved = JSON.parse(sessionStorage.getItem('sg_filter') || '{}');
  const f = { from: isoDate(new Date(Date.now() - 13 * 86400000)), to: isoDate(), ...saved };
  const [branches, objects, users, subs] = await Promise.all([
    get('/branches'), get('/objects'), get('/users'), me.role === 'superadmin' ? get('/subcontractors') : Promise.resolve([]),
  ]);
  const opt = (v, label, cur) => html`<option value="${v}" ${String(cur ?? '') === String(v) ? 'selected' : ''}>${label}</option>`;
  el.innerHTML = String(html`<form class="filters" id="filters">
    <label>Von<input type="date" name="from" value="${f.from}"></label>
    <label>Bis<input type="date" name="to" value="${f.to}"></label>
    <label>Filiale<select name="branch_id">${opt('', 'Alle', f.branch_id)}${branches.map((b) => opt(b.id, b.name, f.branch_id))}</select></label>
    <label>Objekt<select name="object_id">${opt('', 'Alle', f.object_id)}${objects.map((o) => opt(o.id, o.name, f.object_id))}</select></label>
    ${me.role === 'superadmin' ? html`<label>Firma<select name="subcontractor_id">${opt('', 'Alle', f.subcontractor_id)}${opt('none', 'Hauptfirma (eigenes Personal)', f.subcontractor_id)}${subs.map((s) => opt(s.id, s.name, f.subcontractor_id))}</select></label>` : ''}
    <label>Mitarbeiter<select name="user_id">${opt('', 'Alle', f.user_id)}${users.filter((u) => u.role === 'employee').map((u) => opt(u.id, u.display_name, f.user_id))}</select></label>
    ${raw(extra)}
    <div class="quick"><button type="button" class="btn btn-sm" data-range="7">7 Tage</button><button type="button" class="btn btn-sm" data-range="30">30 Tage</button><button type="button" class="btn btn-sm" data-range="month">Vormonat</button></div>
  </form>`);
  const form = el.querySelector('#filters');
  const values = () => {
    const d = formData(form);
    sessionStorage.setItem('sg_filter', JSON.stringify({ from: d.from, to: d.to, branch_id: d.branch_id, object_id: d.object_id, subcontractor_id: d.subcontractor_id, user_id: d.user_id }));
    return d;
  };
  form.addEventListener('change', () => onChange(values()));
  on(form, 'click', '[data-range]', (e, b) => {
    const r = b.dataset.range;
    if (r === 'month') {
      const now = new Date();
      const first = new Date(now.getFullYear(), now.getMonth() - 1, 1, 12);
      const last = new Date(now.getFullYear(), now.getMonth(), 0, 12);
      form.from.value = isoDate(first);
      form.to.value = isoDate(last);
    } else {
      form.from.value = isoDate(new Date(Date.now() - (Number(r) - 1) * 86400000));
      form.to.value = isoDate();
    }
    onChange(values());
  });
  return values();
}

function exportButtons(kind, q) {
  return html`<div class="export-btns">
    <a class="btn btn-sm" href="${downloadUrl(`/export/${kind}.csv`, q)}" download>⬇ CSV</a>
    <a class="btn btn-sm" href="${downloadUrl(`/export/${kind}.pdf`, q)}" download>⬇ PDF</a></div>`;
}

export async function protocolView(main, me) {
  let tab = sessionStorage.getItem('sg_ptab') || 'shifts';
  main.innerHTML = String(html`
    <div id="fb"></div>
    <div class="tabs"><button data-tab="shifts">Dienste</button><button data-tab="scans">Einzelne Scans</button>
      <label class="check inline"><input type="checkbox" id="issues"> nur Auffälligkeiten</label><span class="spacer"></span>
      ${['superadmin', 'branch_admin'].includes(me.role) ? html`<button class="btn btn-sm" id="manual">✍️ Dienst nachtragen</button>` : ''}<span id="exp"></span></div>
    <div class="card table-card" id="list"></div>`);
  let q = await filterBar(main.querySelector('#fb'), me, (v) => { q = v; load(); });
  const load = async () => {
    main.querySelectorAll('[data-tab]').forEach((b) => b.classList.toggle('active', b.dataset.tab === tab));
    const query = { ...q, only_issues: main.querySelector('#issues').checked ? 1 : '' };
    main.querySelector('#exp').innerHTML = String(exportButtons(tab, query));
    const list = main.querySelector('#list');
    list.innerHTML = '<div class="loading"><div class="spinner"></div></div>';
    try {
      if (tab === 'shifts') {
        const rows = await get('/shifts', query);
        const total = rows.reduce((t, r) => t + (r.hours ? Number(r.hours) : 0), 0);
        list.innerHTML = String(rows.length ? html`<div class="table-wrap"><table class="table">
          <thead><tr><th>Mitarbeiter</th><th>Firma</th><th>Objekt</th><th>Beginn</th><th>Ende</th><th class="num">Std.</th><th class="num">Kontr.</th><th>Hinweise</th></tr></thead>
          <tbody>${rows.map((r) => html`<tr data-shift="${r.id}" class="clickable">
            <td><strong>${r.display_name}</strong><br><small class="muted">${r.personnel_no || ''}</small></td>
            <td>${r.subcontractor_name || 'Hauptfirma'}</td>
            <td>${r.object_name}<br><small class="muted">${r.branch_name}</small></td>
            <td>${fmtDateTime(r.started_at)}</td>
            <td>${r.ended_at ? fmtDateTime(r.ended_at) : badge('läuft', 'green')}</td>
            <td class="num">${fmtHours(r.hours)}</td>
            <td class="num">${r.control_count}</td>
            <td>${r.outside_count > 0 ? badge(`${r.outside_count}× außerhalb`, 'red') : ''}${r.missed_count > 0 ? badge(`${r.missed_count}× verpasst`, 'orange') : ''}${r.missing_checkout_count > 0 ? badge('Check-out fehlte', 'purple') : ''}${r.manual ? badge('nachgetragen', 'orange') : r.corrected ? badge('korrigiert', 'gray') : ''}${r.proxy_count > 0 ? badge('Ersatzgerät', 'blue') : ''}</td>
          </tr>`)}</tbody>
          <tfoot><tr><td colspan="5">${rows.length} Dienste</td><td class="num"><strong>${fmtHours(total)}</strong></td><td colspan="2"></td></tr></tfoot></table></div>`
          : emptyState('Keine Dienste im gewählten Zeitraum.'));
      } else {
        const rows = await get('/scans', query);
        list.innerHTML = String(rows.length ? html`<div class="table-wrap"><table class="table">
          <thead><tr><th>Zeit</th><th>Art</th><th>Mitarbeiter</th><th>Objekt / Kontrollpunkt</th><th class="num">Entfernung</th><th class="num">GPS ±</th><th>Geofence</th></tr></thead>
          <tbody>${rows.map((r) => html`<tr data-shift="${r.shift_id}" class="clickable ${r.inside_geofence ? '' : 'row-bad'}">
            <td>${fmtDateTime(r.created_at)}</td><td>${SCAN_TYPES[r.type]}</td>
            <td>${r.display_name}<br><small class="muted">${r.subcontractor_name || 'Hauptfirma'}</small></td>
            <td>${r.object_name}${r.checkpoint_name ? html`<br><small class="muted">${r.checkpoint_name}</small>` : ''}</td>
            <td class="num">${Math.round(r.distance_m)} m</td><td class="num">${r.accuracy_m != null ? Math.round(r.accuracy_m) + ' m' : '–'}</td>
            <td>${r.inside_geofence ? badge('innerhalb', 'green') : badge(`außerhalb (${r.radius_m} m)`, 'red')}</td></tr>`)}</tbody></table></div>`
          : emptyState('Keine Scans im gewählten Zeitraum.'));
      }
    } catch (e) {
      list.innerHTML = String(html`<p class="txt-red">${e.message}</p>`);
    }
  };
  on(main, 'click', '[data-tab]', (e, b) => { tab = b.dataset.tab; sessionStorage.setItem('sg_ptab', tab); load(); });
  main.querySelector('#issues').onchange = load;
  on(main, 'click', '[data-shift]', (e, el) => openShift(el.dataset.shift, me, load));
  const mb = main.querySelector('#manual');
  if (mb) mb.onclick = () => manualEntry(load);
  await load();
}

/** Leitstelle trägt einen Dienst ohne Scan nach (Akku leer, kein Ersatzgerät). */
export async function manualEntry(onDone) {
  const o = await get('/shifts/manual/options').catch((e) => { toast(e.message, 'error'); return null; });
  if (!o) return;
  const now = new Date();
  now.setSeconds(0, 0);
  const m = modal('Dienst nachtragen (ohne Scan)', html`
    <form id="mf" class="form-grid">
      <p class="span2 notice">Nur für Notfälle, z. B. Handy-Akku leer und kein Kollegen-Handy/Terminal verfügbar. Der Dienst wird im Protokoll,
        im Leistungsnachweis und für den Kunden deutlich als <b>„nachgetragen“</b> gekennzeichnet. Laufende Dienste ohne Ende beendet der Mitarbeiter
        später normal per Scan oder Sie tragen das Ende über „Dienst korrigieren“ nach.</p>
      <label>Mitarbeiter<select name="user_id" required><option value="">– bitte wählen –</option>${o.users.map((u) => html`<option value="${u.id}">${u.display_name}${u.subcontractor_name ? ` (${u.subcontractor_name})` : ''}</option>`)}</select></label>
      <label>Objekt<select name="object_id" required><option value="">– bitte wählen –</option>${o.objects.map((x) => html`<option value="${x.id}">${x.name}</option>`)}</select></label>
      <label>Dienstbeginn<input type="datetime-local" name="started_at" value="${toLocalInput(now)}" required></label>
      <label>Dienstende (leer = läuft noch)<input type="datetime-local" name="ended_at"></label>
      <label class="span2">Grund (Pflicht, wird protokolliert)<input name="reason" required minlength="5" maxlength="500" placeholder="z. B. Akku leer, Mitarbeiter hat 18:02 Uhr telefonisch Dienstbeginn gemeldet"></label>
      <div class="form-actions span2"><button type="button" class="btn" data-close>Abbrechen</button><button class="btn btn-primary" type="submit">Nachtragen</button></div>
    </form>`);
  const f = m.el.querySelector('#mf');
  f.addEventListener('submit', async (e) => {
    e.preventDefault();
    const d = formData(f);
    await submitting(f.querySelector('[type=submit]'), () => post('/shifts/manual', {
      user_id: d.user_id, object_id: d.object_id, started_at: fromLocalInput(d.started_at), ended_at: fromLocalInput(d.ended_at), reason: d.reason,
    })).then(() => { toast('Dienst nachgetragen und protokolliert.', 'success'); m.close(); if (onDone) onDone(); }).catch(() => {});
  });
}

/** Detailansicht eines Dienstes inkl. Karte, Scans, Warnungen, Korrekturen und Korrekturformular */
export async function openShift(id, me, onChange) {
  const s = await get(`/shifts/${id}`).catch((e) => { toast(e.message, 'error'); return null; });
  if (!s) return;
  let mapCtx = null;
  const m = modal(`Dienst: ${s.display_name}`, html`
    <div class="shift-detail">
      <dl class="kv">
        <dt>Objekt</dt><dd>${s.object_name} <small class="muted">(${s.branch_name})</small></dd>
        <dt>Firma</dt><dd>${s.subcontractor_name || 'Hauptfirma'}</dd>
        ${s.customer_name ? html`<dt>Kunde</dt><dd>${s.customer_name}${s.order_title ? html` <small class="muted">· ${s.order_title}</small>` : ''}</dd>` : ''}
        <dt>Soll</dt><dd>${s.planned_start ? `${fmtDateTime(s.planned_start)} – ${fmtTime(s.planned_end)}` : html`<span class="muted">nicht geplant</span>`}</dd>
        <dt>Beginn</dt><dd>${fmtDateTime(s.started_at)}${s.planned_start && new Date(s.started_at) - new Date(s.planned_start) > 600000 ? html` ${badge(`${Math.round((new Date(s.started_at) - new Date(s.planned_start)) / 60000)} Min. zu spät`, 'orange')}` : ''}</dd>
        <dt>Ende</dt><dd>${s.ended_at ? fmtDateTime(s.ended_at) : badge('läuft noch', 'green')}${s.planned_end && s.ended_at && new Date(s.planned_end) - new Date(s.ended_at) > 900000 ? html` ${badge(`${Math.round((new Date(s.planned_end) - new Date(s.ended_at)) / 60000)} Min. zu früh`, 'orange')}` : ''}</dd>
        <dt>Dauer</dt><dd>${s.hours != null ? fmtHours(s.hours) + ' Std.' : '–'}</dd>
        ${s.control_interval_min ? html`<dt>Kontrollintervall</dt><dd>alle ${s.control_interval_min} Min.</dd>` : ''}
        ${s.manual ? html`<dt>Nachtrag</dt><dd>${badge('ohne Scan nachgetragen', 'orange')} ${s.manual_reason}</dd>` : s.note ? html`<dt>Notiz</dt><dd>${s.note}</dd>` : ''}
      </dl>
      <div id="smap" class="map map-sm"></div><p id="tracknote" class="muted small"></p>
      <h3>Scans</h3>
      <div class="table-wrap"><table class="table table-sm"><thead><tr><th>Zeit</th><th>Art</th><th>Kontrollpunkt</th><th class="num">Entf.</th><th class="num">GPS ±</th><th>Koordinaten</th><th>Gerät</th></tr></thead>
      <tbody>${s.scans.map((x) => html`<tr class="${x.inside_geofence ? '' : 'row-bad'}"><td>${fmtDateTime(x.created_at)}</td><td>${SCAN_TYPES[x.type]}</td><td>${x.checkpoint_name || '–'}</td>
        <td class="num">${Math.round(x.distance_m)} m</td><td class="num">${x.accuracy_m != null ? Math.round(x.accuracy_m) + ' m' : '–'}</td>
        <td><small>${x.lat.toFixed(5)}, ${x.lng.toFixed(5)}</small></td><td><small class="ua" title="${x.user_agent || ''}">${x.source && x.source !== 'app' ? html`${badge(x.source === 'proxy' ? 'Kollegen-Handy' : 'Terminal', 'blue')} ${x.via_name || ''}<br>` : ''}${uaShort(x.user_agent)}</small></td></tr>`)}</tbody></table></div>
      ${s.incidents.length ? html`<h3>Wachbuch</h3><ul class="inc-list">${s.incidents.map((i) => html`<li class="sev-${i.severity}">
        <div><b>${fmtTime(i.created_at)}</b> ${i.category} ${badge(SEVERITY[i.severity][0], SEVERITY[i.severity][1])}</div><p>${i.text}</p>${photoThumbs(i.photo_ids)}</li>`)}</ul>` : ''}
      ${s.ended_at ? html`<h3>Leistungsnachweis</h3>
        <div class="report-box">
          <div class="sigs">${s.signatures.length ? s.signatures.map((g) => html`<figure>${signatureSvg(g.strokes)}<figcaption>${g.signer_role === 'customer' ? 'Kunde' : 'Wachperson'}: ${g.signer_name}<br><small>${fmtDateTime(g.created_at)}</small></figcaption></figure>`)
    : html`<p class="muted">${s.signature_skipped_reason ? `Ohne Unterschrift abgeschlossen: ${s.signature_skipped_reason}` : 'Keine Kundenunterschrift.'}</p>`}</div>
          <p>${s.report_sent_at ? html`📧 Versendet an <b>${s.report_sent_to}</b> am ${fmtDateTime(s.report_sent_at)}` : s.report_error ? html`<span class="muted">Nicht per E-Mail versendet: ${s.report_error}</span>` : html`<span class="muted">Noch nicht versendet.</span>`}</p>
          <div class="btn-row"><a class="btn btn-sm" href="/api/shifts/${s.id}/report.pdf" target="_blank" rel="noopener">📄 PDF öffnen</a>
          ${me.role === 'superadmin' ? html`<button class="btn btn-sm" id="send-rep">📧 ${s.report_sent_at ? 'Erneut senden' : 'An Kunden senden'}</button>` : ''}</div>
        </div>` : ''}
      ${s.alerts.length ? html`<h3>Warnungen</h3><ul class="plain">${s.alerts.map((a) => html`<li>${badge(ALERT_TYPES[a.type], ALERT_COLORS[a.type] || 'red')} ${a.message} <small class="muted">${fmtDateTime(a.created_at)}${a.acknowledged_at ? ' · quittiert' : ''}</small></li>`)}</ul>` : ''}
      ${s.corrections.length ? html`<h3>Korrekturen</h3><ul class="plain">${s.corrections.map((c) => html`<li><b>${fmtDateTime(c.created_at)}</b> durch ${c.admin_name || '–'}: 
        Beginn ${fmtDateTime(c.old_started_at)} → ${fmtDateTime(c.new_started_at)}, Ende ${c.old_ended_at ? fmtDateTime(c.old_ended_at) : 'offen'} → ${c.new_ended_at ? fmtDateTime(c.new_ended_at) : 'offen'}<br><i>„${c.reason}“</i></li>`)}</ul>` : ''}
      ${['superadmin', 'branch_admin'].includes(me.role) ? html`
        <details class="correct" ${!s.ended_at ? 'open' : ''}><summary><b>✏️ Dienst korrigieren</b> ${!s.ended_at ? '(z. B. vergessener Check-out)' : ''}</summary>
          <form id="corr" class="form-grid">
            <label>Dienstbeginn<input type="datetime-local" name="started_at" value="${toLocalInput(s.started_at)}" required></label>
            <label>Dienstende<input type="datetime-local" name="ended_at" value="${toLocalInput(s.ended_at)}" ${s.ended_at ? 'required' : ''}></label>
            <label class="span2">Begründung (Pflicht, wird protokolliert)<input name="reason" required minlength="5" placeholder="z. B. Check-out vergessen, laut Dienstbuch 06:00 Uhr"></label>
            <div class="form-actions span2"><button class="btn btn-primary" type="submit">Korrektur speichern</button></div>
          </form></details>` : ''}
    </div>`, { wide: true, onClose: () => { if (mapCtx) mapCtx.map.remove(); } });

  const sr = m.el.querySelector('#send-rep');
  if (sr) sr.onclick = () => submitting(sr, () => post(`/shifts/${id}/send-report`)).then(() => toast('Leistungsnachweis versendet.', 'success')).catch(() => {});
  const f = m.el.querySelector('#corr');
  if (f) f.addEventListener('submit', async (e) => {
    e.preventDefault();
    const d = formData(f);
    await submitting(f.querySelector('button'), () => put(`/shifts/${id}`, {
      started_at: fromLocalInput(d.started_at), ended_at: fromLocalInput(d.ended_at), reason: d.reason,
    })).then(() => { toast('Korrektur gespeichert und protokolliert.', 'success'); m.close(); if (onChange) onChange(); }).catch(() => {});
  });

  try {
    mapCtx = await createMap(m.el.querySelector('#smap'), { center: [s.object.lat, s.object.lng], zoom: 16 });
    const { L, map } = mapCtx;
    const geo = L.circle([s.object.lat, s.object.lng], { radius: s.object.radius_m, color: '#231f20', weight: 1.5, fillOpacity: 0.08 }).addTo(map);
    const b = geo.getBounds();
    const pts = [[b.getSouth(), b.getWest()], [b.getNorth(), b.getEast()]];
    s.scans.forEach((x) => {
      const c = !x.inside_geofence ? '#d63031' : x.type === 'control' ? '#2980b9' : '#16a085';
      L.marker([x.lat, x.lng], { icon: dotIcon(L, c, { check_in: 'B', check_out: 'E', control: 'K' }[x.type]) }).addTo(map)
        .bindPopup(String(html`${SCAN_TYPES[x.type]} ${fmtTime(x.created_at)} Uhr<br>${Math.round(x.distance_m)} m, GPS ± ${Math.round(x.accuracy_m || 0)} m`));
      if (x.accuracy_m) L.circle([x.lat, x.lng], { radius: x.accuracy_m, color: c, weight: 0.5, fillOpacity: 0.05 }).addTo(map);
      pts.push([x.lat, x.lng]);
    });
    // Wegstrecke vom GPS-Tracker (nur während des Dienstes aufgezeichnet)
    const tr = await get(`/shifts/${s.id}/track`).catch(() => ({ points: [] }));
    if (tr.points.length) {
      const line = tr.points.map((p) => [p.lat, p.lng]);
      L.polyline(line, { color: '#c8102e', weight: 3, opacity: 0.8 }).addTo(map)
        .bindPopup(String(html`📡 ${tr.points[0].device_name}: ${tr.points.length} Positionen<br>${fmtTime(tr.points[0].recorded_at)}–${fmtTime(tr.points[tr.points.length - 1].recorded_at)} Uhr`));
      const lastP = tr.points[tr.points.length - 1];
      L.circleMarker([lastP.lat, lastP.lng], { radius: 6, color: '#fff', weight: 2, fillColor: '#c8102e', fillOpacity: 1 }).addTo(map)
        .bindPopup(String(html`Letzte Tracker-Position ${fmtTime(lastP.recorded_at)} Uhr${lastP.battery != null ? ` · Akku ${Math.round(lastP.battery)} %` : ''}`));
      pts.push(...line);
      const note = m.el.querySelector('#tracknote');
      if (note) note.textContent = `📡 Wegstrecke vom GPS-Tracker „${tr.points[0].device_name}“ (${tr.points.length} Positionen, rote Linie).`;
    }
    map.invalidateSize();
    map.fitBounds(pts, { padding: [25, 25], maxZoom: 17 });
  } catch {}
}

function uaShort(ua) {
  if (!ua) return '–';
  const os = /iPhone|iPad/.test(ua) ? 'iOS' : /Android/.test(ua) ? 'Android' : /Windows/.test(ua) ? 'Windows' : /Mac OS/.test(ua) ? 'macOS' : /Linux/.test(ua) ? 'Linux' : '';
  const br = /Edg\//.test(ua) ? 'Edge' : /Firefox\//.test(ua) ? 'Firefox' : /Chrome\//.test(ua) ? 'Chrome' : /Safari\//.test(ua) ? 'Safari' : '';
  return [os, br].filter(Boolean).join(' / ') || ua.slice(0, 30);
}

export async function reportsView(main, me) {
  let group = sessionStorage.getItem('sg_group') || 'user';
  const groups = { user: 'Mitarbeiter', subcontractor: 'Subunternehmer', object: 'Objekt', branch: 'Filiale' };
  main.innerHTML = String(html`
    <div id="fb"></div>
    <div class="tabs">${Object.entries(groups).map(([k, v]) => html`<button data-g="${k}">nach ${v}</button>`)}<span class="spacer"></span><span id="exp"></span></div>
    <div class="card table-card" id="list"></div>
    <p class="muted small">Grundlage: abgeschlossene Dienste mit Beginn im gewählten Zeitraum. Korrigierte Dienste fließen mit den korrigierten Zeiten ein. Laufende Dienste werden separat ausgewiesen.</p>`);
  let q = await filterBar(main.querySelector('#fb'), me, (v) => { q = v; load(); });
  const load = async () => {
    main.querySelectorAll('[data-g]').forEach((b) => b.classList.toggle('active', b.dataset.g === group));
    const query = { ...q, group };
    main.querySelector('#exp').innerHTML = String(exportButtons('hours', query));
    const r = await get('/reports/hours', query);
    const max = Math.max(1, ...r.rows.map((x) => Number(x.hours)));
    main.querySelector('#list').innerHTML = String(r.rows.length ? html`<div class="table-wrap"><table class="table">
      <thead><tr><th>${r.groupTitle}</th><th class="num">Dienste</th><th class="num">Stunden</th><th class="bar-col"></th><th class="num">offen</th><th class="num">korrigiert</th><th class="num">außerhalb</th><th class="num">verpasst</th></tr></thead>
      <tbody>${r.rows.map((x) => html`<tr><td><strong>${x.name}</strong></td><td class="num">${x.shifts}</td><td class="num"><strong>${fmtHours(x.hours)}</strong></td>
        <td class="bar-col"><div class="bar"><span style="width:${(Number(x.hours) / max) * 100}%"></span></div></td>
        <td class="num">${x.open_shifts || ''}</td><td class="num">${x.corrected || ''}</td>
        <td class="num ${x.outside > 0 ? 'txt-red' : ''}">${x.outside || ''}</td><td class="num ${x.missed > 0 ? 'txt-orange' : ''}">${x.missed || ''}</td></tr>`)}</tbody>
      <tfoot><tr><td>Gesamt (${fmtDate(r.from + 'T12:00:00Z')} – ${fmtDate(r.to + 'T12:00:00Z')})</td><td></td><td class="num"><strong>${fmtHours(r.totalHours)}</strong></td><td colspan="5"></td></tr></tfoot>
      </table></div>` : emptyState('Keine Daten im gewählten Zeitraum.'));
  };
  on(main, 'click', '[data-g]', (e, b) => { group = b.dataset.g; sessionStorage.setItem('sg_group', group); load(); });
  await load();
}
