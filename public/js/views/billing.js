// Abrechnung: Lohnliste (eigenes Personal), Subunternehmer, Kundenrechnungen
import { get, post, downloadUrl } from '../api.js';
import { html, on, toast, modal, submitting, confirmDialog, badge, emptyState, fmtDate, fmtHours, fmtMoney, monthLabel, currentMonth } from '../ui.js';

const addMonth = (m, n) => {
  const d = new Date(`${m}-15T12:00:00Z`);
  d.setUTCMonth(d.getUTCMonth() + n);
  return d.toISOString().slice(0, 7);
};
const INV_STATUS = { open: ['offen', 'orange'], paid: ['bezahlt', 'green'], cancelled: ['storniert', 'gray'] };

export async function billingView(main) {
  let tab = sessionStorage.getItem('sg_btab') || 'payroll';
  let month = sessionStorage.getItem('sg_bmonth') || currentMonth();
  main.innerHTML = String(html`
    <div class="tabs"><button data-tab="payroll">Lohn (eigenes Personal)</button><button data-tab="subs">Subunternehmer</button><button data-tab="invoices">Kundenrechnungen</button></div>
    <div class="toolbar month-nav"><button class="btn btn-sm" id="prev" aria-label="Vormonat">◀</button><strong id="mlabel"></strong>
      <button class="btn btn-sm" id="next" aria-label="Folgemonat">▶</button><span class="spacer"></span><span id="actions"></span></div>
    <div id="body"><div class="loading"><div class="spinner"></div></div></div>`);
  const body = main.querySelector('#body');
  const actions = main.querySelector('#actions');

  const load = async () => {
    main.querySelectorAll('[data-tab]').forEach((b) => b.classList.toggle('active', b.dataset.tab === tab));
    main.querySelector('#mlabel').textContent = monthLabel(month);
    body.innerHTML = '<div class="loading"><div class="spinner"></div></div>';
    actions.innerHTML = '';
    if (tab === 'payroll') return payrollTab();
    if (tab === 'subs') return subsTab();
    return invoicesTab();
  };

  /* ---------- Lohn ---------- */
  const payrollTab = async () => {
    const p = await get('/billing/payroll', { month });
    const r = p.rules;
    actions.innerHTML = String(html`<a class="btn btn-sm" href="${downloadUrl('/billing/payroll.csv', { month })}" download>⬇ CSV für Lohnbüro</a>
      <a class="btn btn-sm" href="${downloadUrl('/billing/payroll.pdf', { month })}" download>⬇ PDF</a>`);
    const missing = p.rows.filter((x) => x.missing_wage);
    body.innerHTML = String(html`
      <div class="stats">
        <div class="stat"><span>Stunden gesamt</span><strong>${fmtHours(p.totals.total)}</strong></div>
        <div class="stat"><span>davon Nacht (${r.night_start}–${r.night_end})</span><strong>${fmtHours(p.totals.night)}</strong></div>
        <div class="stat"><span>Sonn-/Feiertag</span><strong>${fmtHours(p.totals.sunday + p.totals.holiday)}</strong></div>
        <div class="stat"><span>Bruttolohn (Vorschau)</span><strong>${fmtMoney(p.totals.gross)}</strong></div>
      </div>
      ${missing.length ? html`<div class="notice warn">Für ${missing.map((x) => x.display_name).join(', ')} ist kein Stundenlohn hinterlegt (unter „Personal &amp; §34a“ eintragen).</div>` : ''}
      <div class="card table-card">${p.rows.length ? html`<div class="table-wrap"><table class="table">
        <thead><tr><th>Mitarbeiter</th><th class="num">Dienste</th><th class="num">Std.</th><th class="num">Nacht</th><th class="num">Sonntag</th><th class="num">Feiertag</th>
          <th class="num">Lohn/Std.</th><th class="num">Grundlohn</th><th class="num">Zuschläge</th><th class="num">Brutto</th><th></th></tr></thead>
        <tbody>${p.rows.map((x) => html`<tr>
          <td><strong>${x.display_name}</strong><br><small class="muted">${x.personnel_no || ''}</small></td>
          <td class="num">${x.shifts}</td><td class="num">${fmtHours(x.total)}</td><td class="num">${fmtHours(x.night)}</td>
          <td class="num">${fmtHours(x.sunday)}</td><td class="num">${fmtHours(x.holiday)}</td>
          <td class="num">${x.missing_wage ? html`<span class="txt-red">fehlt</span>` : fmtMoney(x.hourly_wage)}</td>
          <td class="num">${fmtMoney(x.base)}</td><td class="num">${x.missing_wage ? '–' : fmtMoney(x.sur_night + x.sur_sunday + x.sur_holiday)}</td>
          <td class="num"><strong>${fmtMoney(x.gross)}</strong></td>
          <td class="actions"><a class="btn btn-sm" href="${downloadUrl(`/billing/timesheet/${x.user_id}.pdf`, { month })}" target="_blank" rel="noopener">Stundenzettel</a></td></tr>`)}</tbody></table></div>`
        : emptyState('Keine abgeschlossenen Dienste des eigenen Personals in diesem Monat.')}</div>
      <p class="muted small">Zuschläge laut Einstellungen: Nacht +${Number(r.night_pct)} %, Sonntag +${Number(r.sunday_pct)} %, Feiertag (${r.holiday_state}) +${Number(r.holiday_pct)} %.
        Feiertag ersetzt am selben Tag den Sonntagszuschlag, der Nachtzuschlag kommt zusätzlich dazu. Grundlage sind die tatsächlichen Dienstzeiten (Check-in/Check-out),
        minutengenau, inkl. korrigierter Dienste. Die Beträge sind eine Vorschau für das Lohnbüro und ersetzen keine Lohnabrechnung.</p>`);
  };

  /* ---------- Subunternehmer ---------- */
  const subsTab = async () => {
    const s = await get('/billing/subcontractors', { month });
    actions.innerHTML = String(html`<a class="btn btn-sm" href="${downloadUrl('/billing/subcontractors.csv', { month })}" download>⬇ CSV</a>`);
    const sum = s.rows.reduce((t, x) => t + (x.amount || 0), 0);
    body.innerHTML = String(html`<div class="card table-card"><div class="table-wrap"><table class="table">
      <thead><tr><th>Subunternehmer</th><th class="num">Mitarbeiter</th><th class="num">Dienste</th><th class="num">Stunden</th><th class="num">Nacht</th>
        <th class="num">Sonn-/Feiertag</th><th class="num">Satz/Std.</th><th class="num">Erwarteter Betrag (netto)</th></tr></thead>
      <tbody>${s.rows.map((x) => html`<tr><td><strong>${x.name}</strong></td><td class="num">${x.staff}</td><td class="num">${x.shifts}</td>
        <td class="num">${fmtHours(x.total)}</td><td class="num">${fmtHours(x.night)}</td><td class="num">${fmtHours(x.sunday + x.holiday)}</td>
        <td class="num">${x.hourly_rate == null ? html`<span class="txt-red">fehlt</span>` : fmtMoney(x.hourly_rate)}</td>
        <td class="num"><strong>${fmtMoney(x.amount)}</strong></td></tr>`)}</tbody>
      <tfoot><tr><th colspan="7">Summe</th><th class="num">${fmtMoney(sum)}</th></tr></tfoot></table></div></div>
      <p class="muted small">Zum Abgleich mit den Rechnungen der Subunternehmer: Stunden laut Check-in/Check-out × vereinbarter Verrechnungssatz (unter „Subunternehmer“ hinterlegen).</p>`);
  };

  /* ---------- Kundenrechnungen ---------- */
  const invoicesTab = async () => {
    const [c, list] = await Promise.all([get('/billing/customers', { month }), get('/billing/invoices', { month })]);
    const all = await get('/billing/invoices');
    body.innerHTML = String(html`
      <div class="stats">
        <div class="stat ${all.totals.open ? 'stat-warn' : ''}"><span>Offen (alle Monate)</span><strong>${fmtMoney(all.totals.open)}</strong></div>
        <div class="stat ${all.totals.overdue ? 'stat-alert' : ''}"><span>davon überfällig</span><strong>${fmtMoney(all.totals.overdue)}</strong></div>
        <div class="stat"><span>Bezahlt</span><strong>${fmtMoney(all.totals.paid)}</strong></div>
        <div class="stat"><span>Rechnungen im Monat</span><strong>${list.rows.filter((r) => r.status !== 'cancelled').length}</strong></div>
      </div>
      <h3>Abrechnung ${monthLabel(month)} je Kunde</h3>
      ${!c.finished ? html`<div class="notice">Der Monat läuft noch. Rechnungen erst nach Monatsende erstellen (Vorschau ist jederzeit möglich).</div>` : ''}
      <div class="card table-card"><div class="table-wrap"><table class="table">
        <thead><tr><th>Kunde</th><th class="num">Stunden</th><th class="num">Netto</th><th class="num">Brutto</th><th>Leistungsnachweise</th><th>Rechnung</th><th></th></tr></thead>
        <tbody>${c.rows.map((x) => html`<tr>
          <td><strong>${x.name}</strong>${x.unpriced ? html`<br><small class="txt-red">${x.unpriced} Dienst(e) ohne Stundensatz</small>` : ''}${x.running ? html`<br><small class="muted">${x.running} Dienst(e) laufen noch</small>` : ''}</td>
          <td class="num">${fmtHours(x.hours)}</td><td class="num">${fmtMoney(x.net)}</td><td class="num">${fmtMoney(x.gross)}</td>
          <td>${x.confirmation ? html`${badge('vom Kunden bestätigt', 'green')}<br><small class="muted">${x.confirmation.confirmed_name}, ${fmtDate(x.confirmation.created_at)}</small>` : badge('nicht bestätigt', 'gray')}</td>
          <td>${x.invoice ? html`<a href="${downloadUrl(`/billing/invoices/${x.invoice.id}.pdf`)}" target="_blank" rel="noopener">${x.invoice.number}</a> ${badge(INV_STATUS[x.invoice.status][0], INV_STATUS[x.invoice.status][1])}` : html`<span class="muted">–</span>`}</td>
          <td class="actions">${x.lines ? html`<a class="btn btn-sm" href="${downloadUrl('/billing/invoice-preview.pdf', { customer_id: x.customer_id, month })}" target="_blank" rel="noopener">Vorschau</a>
            ${!x.invoice ? html`<button class="btn btn-sm btn-primary" data-create="${x.customer_id}">Rechnung erstellen</button>` : ''}` : html`<span class="muted small">keine Leistungen</span>`}</td></tr>`)}</tbody></table></div></div>

      <h3>Rechnungen ${monthLabel(month)}</h3>
      <div class="card table-card">${list.rows.length ? html`<div class="table-wrap"><table class="table">
        <thead><tr><th>Nummer</th><th>Kunde</th><th>Datum</th><th>Fällig</th><th class="num">Brutto</th><th>Status</th><th></th></tr></thead>
        <tbody>${list.rows.map((i) => html`<tr class="${i.status === 'cancelled' ? 'inactive' : ''}">
          <td><a href="${downloadUrl(`/billing/invoices/${i.id}.pdf`)}" target="_blank" rel="noopener"><strong>${i.number}</strong></a></td>
          <td>${i.customer_name}</td><td>${fmtDate(i.created_at)}</td>
          <td>${fmtDate(i.due_date)}${i.overdue ? html` ${badge('überfällig', 'red')}` : ''}</td>
          <td class="num">${fmtMoney(i.gross)}</td>
          <td>${badge(INV_STATUS[i.status][0], INV_STATUS[i.status][1])}${i.cancel_reason ? html`<br><small class="muted">${i.cancel_reason}</small>` : ''}</td>
          <td class="actions">${i.status !== 'cancelled' ? html`
            <button class="btn btn-sm" data-send="${i.id}">✉ Senden</button>
            ${i.status === 'open' ? html`<button class="btn btn-sm" data-paid="${i.id}">✓ bezahlt</button>` : html`<button class="btn btn-sm" data-open="${i.id}">wieder offen</button>`}
            <button class="btn btn-sm btn-danger-outline" data-cancel="${i.id}">Storno</button>` : ''}</td></tr>`)}</tbody></table></div>`
        : emptyState('Noch keine Rechnungen für diesen Monat.')}</div>
      <p class="muted small">Positionen je Auftrag: Stunden laut Dienstzeiten × Stundensatz des Auftrags, auf Wunsch zzgl. Sonn-/Feiertagszuschlag (Einstellungen).
        Nummernkreis fortlaufend, eine Rechnung je Kunde und Monat. Korrekturen über Storno und neue Rechnung.</p>`);
  };

  const createInvoice = async (customerId, btn, force = false) => {
    try {
      const inv = await submitting(btn, () => post('/billing/invoices', { customer_id: customerId, month, force }));
      toast(`Rechnung ${inv.number} erstellt.`, 'success');
      load();
    } catch (e) {
      if (e.code !== 'warnings') return;
      if (await confirmDialog(`Hinweise:\n\n• ${e.body.warnings.join('\n• ')}\n\nRechnung trotzdem erstellen?`, { ok: 'Trotzdem erstellen' })) createInvoice(customerId, btn, true);
    }
  };
  on(main, 'click', '[data-create]', (e, b) => createInvoice(Number(b.dataset.create), b));
  const act = (sel, fn) => on(main, 'click', sel, async (e, b) => { await fn(b).then(load).catch((x) => x && toast(x.message, 'error', 6000)); });
  act('[data-paid]', (b) => post(`/billing/invoices/${b.dataset.paid}/status`, { status: 'paid' }).then(() => toast('Als bezahlt markiert.', 'success')));
  act('[data-open]', (b) => post(`/billing/invoices/${b.dataset.open}/status`, { status: 'open' }));
  act('[data-send]', async (b) => {
    if (!(await confirmDialog('Rechnung per E-Mail an den Kunden senden?', { ok: 'Senden' }))) return;
    const r = await post(`/billing/invoices/${b.dataset.send}/send`);
    toast(`Gesendet an ${r.to}.`, 'success');
  });
  on(main, 'click', '[data-cancel]', (e, b) => {
    const m = modal('Rechnung stornieren', html`<form id="cf" class="form-grid"><label class="span2">Grund der Stornierung<input name="reason" required maxlength="300"></label>
      <p class="span2 muted small">Die Rechnung bleibt mit Vermerk „storniert“ erhalten. Danach kann für den Monat eine neue Rechnung erstellt werden.</p>
      <div class="form-actions span2"><button type="button" class="btn" data-close>Abbrechen</button><button class="btn btn-danger" type="submit">Stornieren</button></div></form>`);
    const f = m.el.querySelector('#cf');
    f.addEventListener('submit', async (ev) => {
      ev.preventDefault();
      await submitting(f.querySelector('[type=submit]'), () => post(`/billing/invoices/${b.dataset.cancel}/cancel`, { reason: f.reason.value }))
        .then(() => { m.close(); toast('Storniert.', 'success'); load(); }).catch(() => {});
    });
  });

  main.querySelectorAll('[data-tab]').forEach((b) => b.addEventListener('click', () => { tab = b.dataset.tab; sessionStorage.setItem('sg_btab', tab); load(); }));
  const go = (n) => { month = addMonth(month, n); sessionStorage.setItem('sg_bmonth', month); load(); };
  main.querySelector('#prev').addEventListener('click', () => go(-1));
  main.querySelector('#next').addEventListener('click', () => go(1));
  await load();
}
