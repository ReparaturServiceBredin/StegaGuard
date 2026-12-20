// Abrechnung: Lohnliste (eigenes Personal), Subunternehmer, Kundenrechnungen
import { get, post, put, downloadUrl } from '../api.js';
import { html, on, toast, modal, submitting, confirmDialog, badge, emptyState, fmtDate, fmtHours, fmtMoney, monthLabel, currentMonth } from '../ui.js';

const addMonth = (m, n) => {
  const d = new Date(`${m}-15T12:00:00Z`);
  d.setUTCMonth(d.getUTCMonth() + n);
  return d.toISOString().slice(0, 7);
};
const INV_STATUS = { draft: ['Entwurf', 'purple'], open: ['offen', 'orange'], paid: ['bezahlt', 'green'], cancelled: ['storniert', 'gray'] };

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
  const MODES = [['manual', 'manuell'], ['monthly', 'monatlich automatisch'], ['per_event', 'je Veranstaltung automatisch']];
  const invRow = (i) => html`<tr class="${i.status === 'cancelled' ? 'inactive' : ''}">
    <td><a href="${downloadUrl(`/billing/invoices/${i.id}.pdf`)}" target="_blank" rel="noopener"><strong>${i.number || 'Entwurf'}</strong></a>
      ${i.auto_created ? html`<br>${badge('automatisch', 'blue')}` : ''}</td>
    <td>${i.customer_name}${i.period_label ? html`<br><small class="muted">${i.period_label}</small>` : ''}</td>
    <td>${i.status === 'draft' ? html`<span class="muted">–</span>` : fmtDate(i.issued_at || i.created_at)}</td>
    <td>${i.status === 'draft' ? html`<span class="muted">bei Freigabe</span>` : fmtDate(i.due_date)}${i.overdue ? html` ${badge('überfällig', 'red')}` : ''}
      ${i.reminder_count ? html`<br><small class="muted">${i.reminder_count}× erinnert</small>` : ''}</td>
    <td class="num">${fmtMoney(i.gross)}</td>
    <td>${badge(INV_STATUS[i.status][0], INV_STATUS[i.status][1])}${i.sent_at ? html`<br><small class="muted">✉ ${fmtDate(i.sent_at)}</small>` : ''}${i.cancel_reason ? html`<br><small class="muted">${i.cancel_reason}</small>` : ''}</td>
    <td class="actions">${i.status === 'draft' ? html`
        <button class="btn btn-sm btn-primary" data-issue="${i.id}" data-send-too="1">Freigeben &amp; senden</button>
        <button class="btn btn-sm" data-issue="${i.id}">Nur freigeben</button>
        <button class="btn btn-sm btn-danger-outline" data-discard="${i.id}">Verwerfen</button>`
      : i.status !== 'cancelled' ? html`
        <button class="btn btn-sm" data-send="${i.id}">✉ Senden</button>
        ${i.overdue ? html`<button class="btn btn-sm" data-remind="${i.id}">Erinnern</button>` : ''}
        ${i.status === 'open' ? html`<button class="btn btn-sm" data-paid="${i.id}">✓ bezahlt</button>` : html`<button class="btn btn-sm" data-open="${i.id}">wieder offen</button>`}
        <button class="btn btn-sm btn-danger-outline" data-cancel="${i.id}">Storno</button>` : ''}</td></tr>`;
  const invTable = (rows) => html`<div class="table-wrap"><table class="table">
    <thead><tr><th>Nummer</th><th>Kunde / Zeitraum</th><th>Datum</th><th>Fällig</th><th class="num">Brutto</th><th>Status</th><th></th></tr></thead>
    <tbody>${rows.map(invRow)}</tbody></table></div>`;

  const invoicesTab = async () => {
    const [c, list, drafts, all] = await Promise.all([get('/billing/customers', { month }), get('/billing/invoices', { month }),
      get('/billing/invoices', { status: 'draft' }), get('/billing/invoices')]);
    actions.innerHTML = String(html`<a class="btn btn-sm" href="${downloadUrl('/billing/datev.csv', { month })}">DATEV-Export ${monthLabel(month)}</a>
      <button class="btn btn-sm" id="autorun">Automatik jetzt ausführen</button>`);
    body.innerHTML = String(html`
      <div class="stats">
        <div class="stat ${drafts.rows.length ? 'stat-warn' : ''}"><span>Entwürfe zur Freigabe</span><strong>${drafts.rows.length}</strong></div>
        <div class="stat ${all.totals.open ? 'stat-warn' : ''}"><span>Offen (alle Monate)</span><strong>${fmtMoney(all.totals.open)}</strong></div>
        <div class="stat ${all.totals.overdue ? 'stat-alert' : ''}"><span>davon überfällig</span><strong>${fmtMoney(all.totals.overdue)}</strong></div>
        <div class="stat"><span>Bezahlt</span><strong>${fmtMoney(all.totals.paid)}</strong></div>
      </div>
      ${!c.mail ? html`<div class="notice">E-Mail-Versand ist nicht eingerichtet: Rechnungen und Erinnerungen werden erstellt, aber nicht verschickt (PDF herunterladen und selbst senden). Einrichtung siehe README (SMTP).</div>` : ''}
      ${drafts.rows.length ? html`<h3>Zur Freigabe (${drafts.rows.length})</h3>
        <div class="card table-card">${invTable(drafts.rows)}
          <div class="card-foot"><button class="btn btn-primary" id="issueall" data-send-too="1">Alle freigeben &amp; senden</button> <button class="btn" id="issueall2">Alle nur freigeben</button>
          <span class="muted small">Erst mit der Freigabe bekommt die Rechnung ihre Nummer.</span></div></div>` : ''}

      <h3>Abrechnung ${monthLabel(month)} je Kunde</h3>
      ${!c.finished ? html`<div class="notice">Der Monat läuft noch. Rechnungen erst nach Monatsende erstellen (Vorschau ist jederzeit möglich).</div>` : ''}
      <div class="card table-card"><div class="table-wrap"><table class="table">
        <thead><tr><th>Kunde</th><th class="num">Stunden</th><th class="num">Brutto</th><th>Leistungsnachweise</th><th>Automatik</th><th>Rechnung</th><th></th></tr></thead>
        <tbody>${c.rows.map((x) => html`<tr>
          <td><strong>${x.name}</strong>${x.unpriced ? html`<br><small class="txt-red">${x.unpriced} Dienst(e) ohne Stundensatz</small>` : ''}${x.running ? html`<br><small class="muted">${x.running} Dienst(e) laufen noch</small>` : ''}</td>
          <td class="num">${fmtHours(x.hours)}</td><td class="num">${fmtMoney(x.gross)}</td>
          <td>${x.confirmation ? html`${badge('vom Kunden bestätigt', 'green')}<br><small class="muted">${x.confirmation.confirmed_name}, ${fmtDate(x.confirmation.created_at)}</small>` : badge('nicht bestätigt', 'gray')}</td>
          <td><select class="mode-sel" data-mode="${x.customer_id}" aria-label="Abrechnungsautomatik">${MODES.map(([v, l]) => html`<option value="${v}" ${x.invoice_mode === v ? 'selected' : ''}>${l}</option>`)}</select>
            ${x.invoice_mode !== 'manual' ? html`<label class="check small"><input type="checkbox" data-autosend="${x.customer_id}" ${x.invoice_auto_send ? 'checked' : ''}> ohne Freigabe sofort senden</label>` : ''}</td>
          <td>${x.invoice ? html`<a href="${downloadUrl(`/billing/invoices/${x.invoice.id}.pdf`)}" target="_blank" rel="noopener">${x.invoice.number || 'Entwurf'}</a> ${badge(INV_STATUS[x.invoice.status][0], INV_STATUS[x.invoice.status][1])}` : html`<span class="muted">–</span>`}</td>
          <td class="actions">${x.lines ? html`<a class="btn btn-sm" href="${downloadUrl('/billing/invoice-preview.pdf', { customer_id: x.customer_id, month })}" target="_blank" rel="noopener">Vorschau</a>
            ${!x.invoice ? html`<button class="btn btn-sm btn-primary" data-create="${x.customer_id}">Rechnung erstellen</button>` : ''}` : html`<span class="muted small">keine Leistungen</span>`}</td></tr>`)}</tbody></table></div></div>

      ${c.events.length ? html`<h3>Veranstaltungen (Einzelabrechnung)</h3>
        <div class="card table-card"><div class="table-wrap"><table class="table">
          <thead><tr><th>Veranstaltung</th><th>Kunde</th><th>Zeitraum</th><th>Dienste</th><th>Rechnung</th><th></th></tr></thead>
          <tbody>${c.events.map((ev) => html`<tr>
            <td><strong>${ev.title}</strong></td><td>${ev.customer_name || html`<span class="txt-red">kein Kunde</span>`}</td>
            <td>${fmtDate(ev.valid_from)}${ev.valid_to && ev.valid_to !== ev.valid_from ? ` – ${fmtDate(ev.valid_to)}` : ''}<br>
              ${ev.finished ? (ev.running ? badge(`${ev.running} laufen noch`, 'orange') : badge('beendet', 'green')) : badge('geplant/läuft', 'blue')}</td>
            <td>${ev.done}/${ev.planned} ausgestempelt</td>
            <td>${ev.invoice ? html`<a href="${downloadUrl(`/billing/invoices/${ev.invoice.id}.pdf`)}" target="_blank" rel="noopener">${ev.invoice.number || 'Entwurf'}</a> ${badge(INV_STATUS[ev.invoice.status][0], INV_STATUS[ev.invoice.status][1])}`
              : ev.invoice_mode === 'per_event' ? html`<small class="muted">wird nach Ende automatisch erstellt</small>` : html`<span class="muted">–</span>`}</td>
            <td class="actions"><a class="btn btn-sm" href="${downloadUrl(`/orders/${ev.id}/roster.pdf`)}" target="_blank" rel="noopener">Einsatzliste</a>
              ${!ev.invoice && ev.customer_id && ev.done ? html`<button class="btn btn-sm btn-primary" data-evinv="${ev.id}">Rechnung erstellen</button>` : ''}</td></tr>`)}</tbody></table></div></div>` : ''}

      <h3>Rechnungen ${monthLabel(month)}</h3>
      <div class="card table-card">${list.rows.filter((r) => r.status !== 'draft').length ? invTable(list.rows.filter((r) => r.status !== 'draft'))
        : emptyState('Noch keine Rechnungen für diesen Monat.')}</div>
      <p class="muted small">Positionen je Auftrag bzw. Veranstaltungs-Position: Stunden laut Dienstzeiten × Stundensatz, auf Wunsch zzgl. Sonn-/Feiertagszuschlag (Einstellungen).
        Automatik: „monatlich“ erstellt am Rechnungstag die Rechnung für den Vormonat, „je Veranstaltung“ sobald alle Dienste ausgestempelt sind. Ohne Haken „sofort senden“ landen sie hier zur Freigabe.
        Zahlungserinnerungen gehen automatisch raus (Einstellungen → Abrechnung). Der DATEV-Export enthält den Rechnungsausgang des Monats für den Steuerberater.</p>`);
    actions.querySelector('#autorun').addEventListener('click', async (e) => {
      const r = await submitting(e.currentTarget, () => post('/billing/auto-run', {})).catch(() => null);
      if (!r) return;
      toast(`Automatik: ${r.monthly} Monats-, ${r.events} Veranstaltungsrechnung(en), ${r.reminders} Erinnerung(en).`, 'success', 6000);
      load();
    });
    const issueAll = async (btn, send) => {
      if (!(await confirmDialog(`Alle ${drafts.rows.length} Entwürfe freigeben${send ? ' und per E-Mail senden' : ''}?`, { ok: 'Freigeben' }))) return;
      const r = await submitting(btn, () => post('/billing/invoices/issue-all', { send })).catch(() => null);
      if (!r) return;
      toast(`${r.issued} freigegeben${send ? `, ${r.sent} gesendet` : ''}.${r.errors.length ? ` Nicht gesendet: ${r.errors.join('; ')}` : ''}`, r.errors.length ? 'error' : 'success', 8000);
      load();
    };
    const ia = body.querySelector('#issueall');
    if (ia) { ia.addEventListener('click', () => issueAll(ia, true)); body.querySelector('#issueall2').addEventListener('click', (e) => issueAll(e.currentTarget, false)); }
  };

  const createEventInvoice = async (orderId, btn, force = false) => {
    try {
      const inv = await submitting(btn, () => post('/billing/invoices', { order_id: orderId, draft: true, force }));
      toast(`Rechnungsentwurf über ${fmtMoney(inv.gross)} erstellt – bitte prüfen und freigeben.`, 'success', 6000);
      load();
    } catch (e) {
      if (e.code !== 'warnings') return;
      if (await confirmDialog(`Hinweise:\n\n• ${e.body.warnings.join('\n• ')}\n\nTrotzdem abrechnen?`, { ok: 'Trotzdem' })) createEventInvoice(orderId, btn, true);
    }
  };
  on(main, 'click', '[data-evinv]', (e, b) => createEventInvoice(Number(b.dataset.evinv), b));
  on(main, 'change', '[data-mode]', async (e, sel) => {
    await put(`/billing/customers/${sel.dataset.mode}/mode`, { invoice_mode: sel.value, invoice_auto_send: false }).then(() => { toast('Automatik gespeichert.', 'success'); load(); })
      .catch((x) => toast(x.message, 'error'));
  });
  on(main, 'change', '[data-autosend]', async (e, cb) => {
    const sel = main.querySelector(`[data-mode="${cb.dataset.autosend}"]`);
    if (cb.checked && !(await confirmDialog('Rechnungen dieses Kunden künftig ohne Prüfung sofort mit Nummer erstellen und per E-Mail senden?', { ok: 'Ja, sofort senden' }))) { cb.checked = false; return; }
    await put(`/billing/customers/${cb.dataset.autosend}/mode`, { invoice_mode: sel.value, invoice_auto_send: cb.checked }).then(() => toast('Gespeichert.', 'success')).catch((x) => toast(x.message, 'error'));
  });
  on(main, 'click', '[data-issue]', async (e, b) => {
    const send = !!b.dataset.sendToo;
    const r = await submitting(b, () => post(`/billing/invoices/${b.dataset.issue}/issue`, { send })).catch(() => null);
    if (!r) return;
    toast(`Rechnung ${r.number} freigegeben${r.sent_to ? ` und an ${r.sent_to} gesendet` : ''}.${r.send_error ? ` Nicht gesendet: ${r.send_error}` : ''}`, r.send_error ? 'error' : 'success', 7000);
    load();
  });
  on(main, 'click', '[data-discard]', async (e, b) => {
    if (!(await confirmDialog('Entwurf verwerfen? Er hat noch keine Nummer und wird gelöscht.', { ok: 'Verwerfen', danger: true }))) return;
    await post(`/billing/invoices/${b.dataset.discard}/cancel`, {}).then(() => { toast('Entwurf verworfen.', 'success'); load(); }).catch((x) => toast(x.message, 'error'));
  });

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
  act('[data-remind]', async (b) => {
    if (!(await confirmDialog('Zahlungserinnerung per E-Mail senden?', { ok: 'Senden' }))) return;
    const r = await post(`/billing/invoices/${b.dataset.remind}/remind`);
    toast(`Erinnerung an ${r.to} gesendet.`, 'success');
  });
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
