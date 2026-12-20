// Live-Übersicht und Warnungen
import { get, post } from '../api.js';
import { html, raw, on, toast, fmtTime, fmtDateTime, fmtDuration, fmtMinutes, ALERT_TYPES, badge, emptyState, confirmDialog } from '../ui.js';
import { createMap, dotIcon } from '../map.js';
import { openShift } from './protocol.js';

const ALERT_KIND = { outside_radius: 'red', blocked_scan: 'red', missed_control: 'orange', missing_checkout: 'purple', no_show: 'orange', sos: 'red', incident: 'red', qualification: 'orange', welfare: 'red', absence: 'blue', keys: 'orange', manual_entry: 'gray', tracker: 'purple' };

function shiftStatus(s) {
  if (s.overdue_checkout) return { color: '#8e44ad', label: 'Check-out überfällig', kind: 'purple' };
  if (s.last_inside === false) return { color: '#d63031', label: 'Außerhalb Radius', kind: 'red' };
  if (s.control_overdue) return { color: '#e67e22', label: 'Kontrolle überfällig', kind: 'orange' };
  return { color: '#16a085', label: 'OK', kind: 'green' };
}

export async function dashboardView(main, me) {
  main.innerHTML = String(html`
    <div class="stats" id="stats"></div>
    <div class="dash-grid">
      <div class="card map-card"><div class="card-head"><h3>Karte</h3><span class="muted small">Objekte (Kreis = erlaubter Radius) und letzte Scan- bzw. GPS-Tracker-Position</span></div><div id="map" class="map"></div></div>
      <div class="card"><div class="card-head"><h3>Im Dienst</h3><span class="muted small" id="updated"></span></div><div id="duty"></div></div>
    </div>
    <div class="card"><div class="card-head"><h3>Offene Warnungen</h3><a href="#/alerts" class="btn btn-sm">Alle anzeigen</a></div><div id="alerts"></div></div>`);

  let mapCtx = null;
  let layer = null;
  let first = true;
  let data = null;
  try {
    mapCtx = await createMap(main.querySelector('#map'));
  } catch (e) {
    main.querySelector('#map').innerHTML = String(html`<p class="muted">Karte konnte nicht geladen werden.</p>`);
  }

  const renderDuty = () => {
    const now = Date.now();
    main.querySelector('#duty').innerHTML = String(data.shifts.length ? html`<ul class="duty-list">${data.shifts.map((s) => {
      const st = shiftStatus(s);
      const due = s.next_control_due_at ? new Date(s.next_control_due_at).getTime() - now : null;
      return html`<li data-shift="${s.id}">
        <span class="dot" style="background:${st.color}"></span>
        <div class="dl-main"><strong>${s.display_name}</strong>${s.subcontractor_name ? html`<small class="muted">${s.subcontractor_name}</small>` : ''}
          <span>${s.object_name}</span>
          <small class="muted">seit ${fmtTime(s.started_at)} Uhr · ${fmtDuration(now - new Date(s.started_at).getTime()).slice(0, -3)} h
          ${due != null ? html` · Kontrolle ${due >= 0 ? `in ${fmtMinutes(due)}` : raw(`<b class="txt-red">überfällig ${fmtMinutes(due)}</b>`)}` : ''}</small></div>
        <div class="dl-side">${badge(st.label, st.kind)}${s.open_alerts > 0 ? badge(`${s.open_alerts} ⚠`, 'red') : ''}</div>
      </li>`;
    })}</ul>` : emptyState('Derzeit ist niemand im Dienst.'));
  };

  const load = async () => {
    data = await get('/dashboard/live');
    const alerts = await get('/alerts', { limit: 8 });
    main.querySelector('#stats').innerHTML = String(html`
      <a class="stat" href="#/dashboard"><span>Im Dienst</span><strong>${data.stats.on_duty}</strong></a>
      <a class="stat ${data.stats.open_alerts > 0 ? 'stat-alert' : ''}" href="#/alerts"><span>Offene Warnungen</span><strong>${data.stats.open_alerts}</strong></a>
      <a class="stat" href="#/protocol"><span>Dienste heute</span><strong>${data.stats.shifts_today}</strong></a>
      <a class="stat ${data.stats.open_planned > 0 ? 'stat-warn' : ''}" href="#/plan"><span>Offene Schichten (48 h)</span><strong>${data.stats.open_planned}</strong></a>`);
    renderDuty();
    main.querySelector('#updated').textContent = `aktualisiert ${fmtTime(new Date())}`;
    main.querySelector('#alerts').innerHTML = String(alertList(alerts, true));
    if (mapCtx) {
      const { L, map } = mapCtx;
      if (layer) layer.remove();
      layer = L.layerGroup().addTo(map);
      const bounds = [];
      for (const o of data.objects) {
        L.circle([o.lat, o.lng], { radius: o.radius_m, color: '#231f20', weight: 1.5, fillOpacity: 0.08 }).addTo(layer)
          .bindPopup(String(html`<b>${o.name}</b><br>${o.address || ''}<br><small>${o.branch_name} · Radius ${o.radius_m} m</small>`));
        bounds.push([o.lat, o.lng]);
      }
      for (const s of data.shifts) {
        const st = shiftStatus(s);
        // Mit GPS-Tracker: aktuelle Tracker-Position (falls jünger als der letzte Scan), sonst letzter Scan
        const tr = s.tracker_lat != null && (!s.last_at || new Date(s.tracker_at) >= new Date(s.last_at));
        const pos = tr ? [s.tracker_lat, s.tracker_lng] : s.last_lat != null ? [s.last_lat, s.last_lng] : [s.object_lat, s.object_lng];
        const initials = s.display_name.split(' ').map((x) => x[0]).join('').slice(0, 2);
        L.marker(pos, { icon: dotIcon(L, st.color, initials) }).addTo(layer)
          .bindPopup(String(html`<b>${s.display_name}</b><br>${s.object_name}<br>Status: ${st.label}<br>
            <small>Letzter Scan: ${fmtTime(s.last_at)} Uhr (${s.last_distance != null ? Math.round(s.last_distance) + ' m' : '–'})</small>
            ${s.tracker_lat != null ? html`<br><small>📡 ${s.tracker_name}: ${fmtTime(s.tracker_at)} Uhr${s.tracker_battery != null ? ` · Akku ${Math.round(s.tracker_battery)} %` : ''}${s.tracker_speed ? ` · ${Math.round(s.tracker_speed)} km/h` : ''}</small>` : ''}`));
        bounds.push(pos);
      }
      if (first && bounds.length) { map.invalidateSize(); map.fitBounds(bounds, { padding: [30, 30], maxZoom: 14 }); first = false; }
    }
  };
  await load().catch((e) => toast(e.message, 'error'));

  on(main, 'click', '[data-shift]', (e, el) => openShift(el.dataset.shift, me, load));
  on(main, 'click', '[data-ack]', async (e, b) => {
    e.stopPropagation();
    await post(`/alerts/${b.dataset.ack}/ack`).then(() => { toast('Warnung quittiert.', 'success'); load(); }).catch((er) => toast(er.message, 'error'));
  });
  const t = setInterval(() => load().catch(() => {}), 30000);
  const t2 = setInterval(() => data && renderDuty(), 30000 / 2);
  return () => { clearInterval(t); clearInterval(t2); if (mapCtx) mapCtx.map.remove(); };
}

export function alertList(alerts, compact = false) {
  if (!alerts.length) return emptyState('Keine offenen Warnungen. 👍');
  return html`<ul class="alert-list">${alerts.map((a) => html`
    <li class="${a.acknowledged_at ? 'acked' : ''}" ${a.shift_id ? raw(`data-shift="${a.shift_id}"`) : ''}>
      <div class="al-type">${badge(ALERT_TYPES[a.type] || a.type, ALERT_KIND[a.type])}</div>
      <div class="al-main"><strong>${a.display_name || '–'}</strong> · ${a.object_name || '–'}<br><span>${a.message}</span>
        <small class="muted">${fmtDateTime(a.created_at)}${a.acknowledged_at ? ` · quittiert von ${a.acknowledged_by_name || '–'} am ${fmtDateTime(a.acknowledged_at)}` : ''}</small></div>
      ${!a.acknowledged_at ? html`<button class="btn btn-sm" data-ack="${a.id}">Quittieren</button>` : ''}
    </li>`)}</ul>`;
}

export async function alertsView(main, me) {
  main.innerHTML = String(html`
    <div class="toolbar">
      <select id="status"><option value="open">Nur offene</option><option value="all">Alle (inkl. quittierte)</option></select>
      <select id="type"><option value="">Alle Arten</option>${Object.entries(ALERT_TYPES).map(([k, v]) => html`<option value="${k}">${v}</option>`)}</select>
      <span class="spacer"></span>
      <button class="btn" id="ackall">Alle offenen quittieren</button>
    </div>
    <div class="card" id="list"><div class="loading"><div class="spinner"></div></div></div>`);
  const load = async () => {
    const rows = await get('/alerts', { status: main.querySelector('#status').value, type: main.querySelector('#type').value, limit: 500 });
    main.querySelector('#list').innerHTML = String(alertList(rows));
  };
  main.querySelector('#status').onchange = load;
  main.querySelector('#type').onchange = load;
  main.querySelector('#ackall').onclick = async () => {
    if (!(await confirmDialog('Alle offenen Warnungen als gesehen markieren?'))) return;
    const r = await post('/alerts/ack-all');
    toast(`${r.count} Warnungen quittiert.`, 'success');
    load();
  };
  on(main, 'click', '[data-ack]', async (e, b) => {
    e.stopPropagation();
    await post(`/alerts/${b.dataset.ack}/ack`).then(load).catch((er) => toast(er.message, 'error'));
  });
  on(main, 'click', '[data-shift]', (e, el) => openShift(el.dataset.shift, me, load));
  await load();
}
