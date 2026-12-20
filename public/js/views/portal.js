// Kundenportal: Live-Status, Leistungsnachweise je Monat (Soll/Ist), Wachbuch, Monatsbestätigung
import { get, post, downloadUrl } from '../api.js';
import { html, toast, formData, submitting, fmtDate, fmtTime, fmtDateTime, fmtHours, isoDate, badge, emptyState, SEVERITY, photoThumbs } from '../ui.js';
import { router, logout } from '../app.js';
import { accountView } from './shared.js';

let root;

export function mountPortal(app, me) {
  app.innerHTML = String(html`
    <div class="portal-shell">
      <header class="portal-head">
        <div class="brand"><img class="brand-logo" src="/brand/logo-light.png" alt="Stega Sicherheit"><div><span>${me.companyName}</span><small>Kundenportal · ${me.customerName}</small></div></div>
        <nav>
          <a href="#/" data-nav="/">Übersicht</a>
          <a href="#/reports" data-nav="/reports">Leistungsnachweise</a>
          <a href="#/logbook" data-nav="/logbook">Wachbuch</a>
          <a href="#/invoices" data-nav="/invoices">Rechnungen</a>
          <a href="#/account" data-nav="/account">Konto</a>
        </nav>
        <button class="btn btn-sm" id="logout">Abmelden</button>
      </header>
      <main id="portal-main" class="content"></main>
    </div>`);
  root = app.querySelector('#portal-main');
  app.querySelector('#logout').onclick = logout;
  window.addEventListener('sg:route', (e) => {
    app.querySelectorAll('[data-nav]').forEach((a) => {
      const p = a.dataset.nav;
      a.classList.toggle('active', p === '/' ? e.detail === '/' : e.detail.startsWith(p));
    });
  });
  router([
    [/^\/$/, () => overview(me)],
    [/^\/reports$/, () => reports(me)],
    [/^\/logbook$/, () => logbook()],
    [/^\/invoices$/, () => invoices()],
    [/^\/account$/, () => accountView(root, me)],
  ], '/');
}

const monthNow = () => isoDate().slice(0, 7);
function monthOptions(cur) {
  const out = [];
  const d = new Date(`${monthNow()}-15T12:00:00Z`);
  for (let i = 0; i < 12; i++) {
    const m = d.toISOString().slice(0, 7);
    out.push(html`<option value="${m}" ${m === cur ? 'selected' : ''}>${d.toLocaleDateString('de-DE', { month: 'long', year: 'numeric', timeZone: 'UTC' })}</option>`);
    d.setUTCMonth(d.getUTCMonth() - 1);
  }
  return out;
}

async function overview(me) {
  root.innerHTML = '<div class="loading"><div class="spinner"></div></div>';
  const d = await get('/portal/overview');
  root.innerHTML = String(html`
    <h2 class="page-title">Guten Tag${d.customer.contact_name ? `, ${d.customer.contact_name}` : ''}</h2>
    <div class="dash-grid">
      <div class="card"><div class="card-head"><h3>Jetzt im Einsatz</h3></div>
        ${d.onDuty.length ? html`<ul class="duty-list">${d.onDuty.map((s) => html`<li><span class="dot" style="background:#16a085"></span>
          <div class="dl-main"><strong>${s.object_name}</strong><span>${s.display_name} · seit ${fmtTime(s.started_at)} Uhr${s.planned_end ? ` · bis ${fmtTime(s.planned_end)} Uhr` : ''}</span></div>
          <div class="dl-side"><small>letzte Kontrolle</small><strong>${s.last_control ? `${fmtTime(s.last_control)} Uhr` : '–'}</strong></div></li>`)}</ul>`
    : emptyState('Derzeit ist niemand im Einsatz.')}
      </div>
      <div class="card"><div class="card-head"><h3>Geplante Einsätze (7 Tage)</h3></div>
        ${d.upcoming.length ? html`<ul class="plain compact">${d.upcoming.map((u) => html`<li>${fmtDate(u.starts_at)} · ${fmtTime(u.starts_at)}–${fmtTime(u.ends_at)} · ${u.object_name} ${u.staffed ? badge('besetzt', 'green') : badge('in Planung', 'orange')}</li>`)}</ul>` : emptyState('Keine Einsätze geplant.')}
      </div>
    </div>
    <div class="card"><div class="card-head"><h3>Meldungen der letzten 7 Tage</h3><a class="btn btn-sm" href="#/logbook">Wachbuch</a></div>
      ${d.recentIncidents.length ? html`<ul class="inc-list">${d.recentIncidents.map((i) => html`<li class="sev-${i.severity}"><div><b>${fmtDateTime(i.created_at)}</b> ${i.category} ${badge(SEVERITY[i.severity][0], SEVERITY[i.severity][1])} <span class="muted">${i.object_name}</span></div><p>${i.text}</p></li>`)}</ul>`
    : emptyState('Keine besonderen Vorkommnisse. 👍')}
    </div>
    <div class="card"><div class="card-head"><h3>Ihre Objekte</h3></div><ul class="plain">${d.objects.map((o) => html`<li><b>${o.name}</b> <span class="muted">${o.address || ''}</span></li>`)}</ul>
      <p class="muted small">Leistungsnachweise werden nach jedem Dienst an <b>${d.customer.report_email || d.customer.email || '–'}</b> gesendet und stehen hier dauerhaft zum Abruf bereit.</p></div>`);
}

async function reports() {
  let month = sessionStorage.getItem('sg_pmonth') || monthNow();
  root.innerHTML = String(html`<div class="toolbar"><select id="month">${monthOptions(month)}</select><span class="spacer"></span>
    <a class="btn" id="mpdf" target="_blank" rel="noopener">📄 Monatsübersicht (PDF)</a></div><div id="body"></div>`);
  const load = async () => {
    const d = await get('/portal/shifts', { month });
    root.querySelector('#mpdf').href = downloadUrl('/portal/month.pdf', { month });
    root.querySelector('#body').innerHTML = String(html`
      <div class="stats"><div class="stat"><span>Dienste</span><strong>${d.shifts.length}</strong></div>
        <div class="stat"><span>Stunden</span><strong>${fmtHours(d.totalHours)}</strong></div>
        <div class="stat"><span>Kontrollgänge</span><strong>${d.shifts.reduce((t, s) => t + Number(s.control_count), 0)}</strong></div>
        <div class="stat"><span>Wachbuch-Einträge</span><strong>${d.shifts.reduce((t, s) => t + Number(s.incident_count), 0)}</strong></div></div>
      <div class="card table-card">${d.shifts.length ? html`<div class="table-wrap"><table class="table"><thead><tr><th>Datum</th><th>Objekt</th><th>Wachperson</th><th>Soll</th><th>Ist</th><th class="num">Std.</th><th class="num">Kontrollen</th><th class="num">Wachbuch</th><th>Unterschrift</th><th></th></tr></thead>
        <tbody>${d.shifts.map((s) => html`<tr><td class="nowrap">${fmtDate(s.started_at)}</td><td>${s.object_name}</td><td>${s.display_name}</td>
          <td class="nowrap">${s.planned_start ? `${fmtTime(s.planned_start)}–${fmtTime(s.planned_end)}` : '–'}</td>
          <td class="nowrap">${fmtTime(s.started_at)}–${s.ended_at ? fmtTime(s.ended_at) : badge('läuft', 'green')}${s.corrected ? html` ${badge('korr.', 'gray')}` : ''}</td>
          <td class="num">${fmtHours(s.hours)}</td><td class="num">${s.control_count}${Number(s.missed_count) ? html` <span class="txt-red">(−${s.missed_count})</span>` : ''}</td>
          <td class="num">${s.incident_count}</td><td>${s.signed ? '✔' : ''}</td>
          <td>${s.ended_at ? html`<a class="btn btn-sm" href="/api/shifts/${s.id}/report.pdf" target="_blank" rel="noopener">PDF</a>` : ''}</td></tr>`)}</tbody>
        <tfoot><tr><td colspan="5">Summe</td><td class="num">${fmtHours(d.totalHours)}</td><td colspan="4"></td></tr></tfoot></table></div>` : emptyState('Keine Dienste in diesem Monat.')}</div>
      <div class="card">${d.confirmation ? html`<p>✔ <b>Monat bestätigt</b> von ${d.confirmation.confirmed_name} am ${fmtDateTime(d.confirmation.created_at)}${d.confirmation.remark ? html`<br><i>„${d.confirmation.remark}“</i>` : ''}</p>`
    : d.shifts.length ? html`<h3>Leistungen für ${d.label} bestätigen</h3>
        <form id="conf" class="form-grid"><label>Ihr Name<input name="name" required minlength="2"></label>
          <label>Anmerkung (optional)<input name="remark" maxlength="1000" placeholder="z. B. Rückfragen zu einzelnen Diensten"></label>
          <div class="form-actions span2"><button class="btn btn-primary" type="submit">Leistungen bestätigen</button></div></form>
        <p class="muted small">Die Bestätigung dient als Grundlage für die Abrechnung und wird mit Datum und Namen gespeichert.</p>` : ''}</div>`);
    const f = root.querySelector('#conf');
    if (f) f.addEventListener('submit', async (e) => {
      e.preventDefault();
      await submitting(f.querySelector('button'), () => post('/portal/confirm', { ...formData(f), month })).then(() => { toast('Vielen Dank – Monat bestätigt.', 'success'); load(); }).catch(() => {});
    });
  };
  root.querySelector('#month').onchange = (e) => { month = e.target.value; sessionStorage.setItem('sg_pmonth', month); load(); };
  await load();
}

async function logbook() {
  let month = sessionStorage.getItem('sg_pmonth') || monthNow();
  root.innerHTML = String(html`<div class="toolbar"><select id="month">${monthOptions(month)}</select></div><div class="card" id="body"></div>`);
  const load = async () => {
    const rows = await get('/portal/incidents', { month });
    root.querySelector('#body').innerHTML = String(rows.length ? html`<ul class="inc-list wide">${rows.map((i) => html`<li class="sev-${i.severity}">
      <div class="inc-head"><b>${fmtDateTime(i.created_at)}</b> ${badge(i.category, 'blue')} ${badge(SEVERITY[i.severity][0], SEVERITY[i.severity][1])} <span class="muted">${i.object_name} · ${i.display_name || ''}</span>
        <span class="spacer"></span><a class="btn btn-sm" href="/api/shifts/${i.shift_id}/report.pdf" target="_blank" rel="noopener">Bericht</a></div>
      <p>${i.text}</p>${photoThumbs(i.photo_ids)}</li>`)}</ul>` : emptyState('Keine Einträge in diesem Monat.'));
  };
  root.querySelector('#month').onchange = (e) => { month = e.target.value; sessionStorage.setItem('sg_pmonth', month); load(); };
  await load();
}

/* ---------- Rechnungen ---------- */
async function invoices() {
  root.innerHTML = '<div class="loading"><div class="spinner"></div></div>';
  const rows = await get('/portal/invoices');
  const eur = (n) => Number(n).toLocaleString('de-DE', { style: 'currency', currency: 'EUR' });
  const mon = (m) => new Date(`${m}-15T12:00:00Z`).toLocaleDateString('de-DE', { month: 'long', year: 'numeric', timeZone: 'UTC' });
  root.innerHTML = String(html`<h2 class="page-title">Rechnungen</h2>
    <div class="card table-card">${rows.length ? html`<div class="table-wrap"><table class="table">
      <thead><tr><th>Rechnung</th><th>Zeitraum</th><th>Datum</th><th>Fällig</th><th class="num">Betrag</th><th>Status</th><th></th></tr></thead>
      <tbody>${rows.map((i) => html`<tr><td><strong>${i.number}</strong></td><td>${mon(i.month)}</td><td>${fmtDate(i.created_at)}</td><td>${fmtDate(i.due_date)}</td>
        <td class="num">${eur(i.gross)}</td><td>${i.status === 'paid' ? badge('bezahlt', 'green') : i.overdue ? badge('überfällig', 'red') : badge('offen', 'orange')}</td>
        <td class="actions"><a class="btn btn-sm" href="${downloadUrl(`/billing/invoices/${i.id}.pdf`)}" target="_blank" rel="noopener">📄 PDF</a></td></tr>`)}</tbody></table></div>`
      : emptyState('Noch keine Rechnungen vorhanden.')}</div>
    <p class="muted small">Grundlage jeder Rechnung sind die Leistungsnachweise des Monats (Menü „Leistungsnachweise“).</p>`);
}
