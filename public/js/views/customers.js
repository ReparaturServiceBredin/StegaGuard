// Kunden & Aufträge (Leistungsvereinbarung je Objekt mit Schichtmuster)
import { get, post, put, del } from '../api.js';
import { html, on, toast, modal, formData, submitting, confirmDialog, badge, emptyState, isoDate, WEEKDAYS } from '../ui.js';

const opt = (v, l, cur) => html`<option value="${v}" ${String(cur ?? '') === String(v) ? 'selected' : ''}>${l}</option>`;
const eur = (n) => (n == null ? '–' : Number(n).toLocaleString('de-DE', { style: 'currency', currency: 'EUR' }));

function formModal(title, body, fn, done, { wide = false } = {}) {
  const m = modal(title, html`<form id="mf" class="form-grid">${body}
    <div class="form-actions span2"><button type="button" class="btn" data-close>Abbrechen</button><button class="btn btn-primary" type="submit">Speichern</button></div></form>`, { wide });
  const f = m.el.querySelector('#mf');
  f.addEventListener('submit', async (e) => {
    e.preventDefault();
    await submitting(f.querySelector('[type=submit]'), () => fn(formData(f), f)).then((r) => { m.close(); toast('Gespeichert.', 'success'); done(r); }).catch(() => {});
  });
  return m;
}

export async function customersView(main, me) {
  let tab = sessionStorage.getItem('sg_ctab') || 'orders';
  const [customers, orders, objects] = await Promise.all([get('/customers'), get('/orders'), get('/objects')]);
  main.innerHTML = String(html`
    <div class="tabs"><button data-tab="orders">Aufträge</button><button data-tab="customers">Kunden</button><span class="spacer"></span>
      <button class="btn btn-primary" id="add"></button></div>
    <div class="card table-card" id="list"></div>
    <p class="muted small" id="hint"></p>`);
  const reload = () => customersView(main, me);

  const render = () => {
    main.querySelectorAll('[data-tab]').forEach((b) => b.classList.toggle('active', b.dataset.tab === tab));
    main.querySelector('#add').textContent = tab === 'orders' ? '+ Neuer Auftrag' : '+ Neuer Kunde';
    const list = main.querySelector('#list');
    if (tab === 'customers') {
      main.querySelector('#hint').textContent = 'Berichts-E-Mail: an diese Adresse(n) gehen die Leistungsnachweise nach jedem Dienst. Für das Kundenportal unter „Benutzer“ einen Zugang mit der Rolle „Kunde“ anlegen.';
      list.innerHTML = String(customers.length ? html`<div class="table-wrap"><table class="table"><thead><tr><th>Kunde</th><th>Ansprechpartner</th><th>Berichte an</th><th>Objekte</th><th>Portal</th><th>Status</th><th></th></tr></thead>
        <tbody>${customers.map((c) => html`<tr><td><strong>${c.name}</strong><br><small class="muted">${c.address || ''}</small></td>
          <td>${c.contact_name || ''}<br><small>${c.phone || ''}</small></td><td><small>${c.report_email || c.email || html`<span class="txt-red">keine E-Mail</span>`}</small></td>
          <td><small>${c.object_names || '–'}</small></td><td class="num">${c.portal_users}</td>
          <td>${c.active ? badge('aktiv', 'green') : badge('inaktiv', 'gray')}${c.invoice_mode === 'monthly' ? badge('Rechnung monatlich', 'blue') : c.invoice_mode === 'per_event' ? badge('Rechnung je Veranstaltung', 'blue') : ''}</td>
          <td class="actions"><button class="btn btn-sm" data-cedit="${c.id}">Bearbeiten</button><button class="btn btn-sm btn-danger-outline" data-cdel="${c.id}">✕</button></td></tr>`)}</tbody></table></div>`
        : emptyState('Noch keine Kunden.'));
    } else {
      main.querySelector('#hint').textContent = 'Ein Auftrag beschreibt, was beim Kunden geleistet wird: Schichtzeiten, Wochentage, Personalstärke, Dienstanweisung und ob der Kunde unterschreiben soll. Daraus werden die Schichten im Dienstplan erzeugt.';
      list.innerHTML = String(orders.length ? html`<div class="table-wrap"><table class="table"><thead><tr><th>Auftrag</th><th>Kunde / Objekt</th><th>Schicht</th><th>Tage</th><th class="num">Satz</th><th>Bericht</th><th>Geplant (künftig)</th><th></th></tr></thead>
        <tbody>${orders.map((o) => html`<tr class="${o.active ? '' : 'muted'}"><td><strong>${o.title}</strong><br><small class="muted">ab ${o.valid_from}${o.valid_to ? ` bis ${o.valid_to}` : ''}</small></td>
          <td>${o.customer_name || html`<span class="muted">ohne Kunde</span>`}<br><small>${o.object_name}</small></td>
          ${o.kind === 'event' ? html`<td colspan="2">${badge('Veranstaltung', 'purple')}<br><small>${o.positions.map((x) => `${x.headcount}× ${x.title} ${x.start_time}–${x.end_time}`).join(' · ')}</small>
            ${Number(o.planned_total) ? html`<br><small>${o.planned_staffed}/${o.planned_total} Schichten besetzt</small>` : ''}</td>`
            : html`<td>${o.start_hm ? `${o.start_hm}–${o.end_hm}` : '–'}${o.headcount > 1 ? html`<br><small>${o.headcount} Personen</small>` : ''}</td>
          <td><small>${o.weekdays.length === 7 ? 'täglich' : o.weekdays.map((d) => WEEKDAYS[d - 1]).join(', ')}</small></td>`}
          <td class="num">${eur(o.hourly_rate)}</td>
          <td>${o.report_mode === 'none' ? badge('kein Versand', 'gray') : badge('je Dienst', 'blue')}${o.require_signature ? badge('Unterschrift', 'purple') : ''}</td>
          <td>${o.upcoming}${Number(o.upcoming_open) ? html` ${badge(`${o.upcoming_open} offen`, 'orange')}` : ''}</td>
          <td class="actions"><button class="btn btn-sm" data-gen="${o.id}">Schichten erzeugen</button>${Number(o.planned_total) ? html`<a class="btn btn-sm" href="/api/orders/${o.id}/roster.pdf" target="_blank" rel="noopener">Einsatzliste</a>` : ''}<button class="btn btn-sm" data-oedit="${o.id}">Bearbeiten</button><button class="btn btn-sm btn-danger-outline" data-odel="${o.id}">✕</button></td></tr>`)}</tbody></table></div>`
        : emptyState('Noch keine Aufträge.'));
    }
  };

  const customerForm = (c = { active: true }) => formModal(c.id ? 'Kunde bearbeiten' : 'Neuer Kunde', html`
    <label class="span2">Name<input name="name" value="${c.name || ''}" required></label>
    <label>Ansprechpartner<input name="contact_name" value="${c.contact_name || ''}"></label>
    <label>Telefon<input name="phone" value="${c.phone || ''}"></label>
    <label>E-Mail<input type="email" name="email" value="${c.email || ''}"></label>
    <label>Berichte an (E-Mail, mehrere mit Komma)<input name="report_email" value="${c.report_email || ''}" placeholder="leer = E-Mail oben"></label>
    <label class="span2">Adresse<input name="address" value="${c.address || ''}"></label>
    <label>Rechnungen<select name="invoice_mode">${opt('manual', 'manuell erstellen', c.invoice_mode || 'manual')}${opt('monthly', 'monatlich automatisch', c.invoice_mode)}${opt('per_event', 'je Veranstaltung automatisch', c.invoice_mode)}</select></label>
    <label>Debitorennummer (DATEV)<input type="number" name="debitor_no" min="1" value="${c.debitor_no ?? ''}" placeholder="automatisch"></label>
    <label class="check span2"><input type="checkbox" name="invoice_auto_send" ${c.invoice_auto_send ? 'checked' : ''}> automatische Rechnungen ohne Freigabe sofort per E-Mail senden (sonst Entwurf zur Prüfung)</label>
    <label class="span2">Notizen (intern)<textarea name="notes" rows="2">${c.notes || ''}</textarea></label>
    <label class="check span2"><input type="checkbox" name="active" ${c.active ? 'checked' : ''}> aktiv</label>`,
  (d) => (c.id ? put(`/customers/${c.id}`, d) : post('/customers', d)), reload);

  const posRow = (x = {}) => html`<tr class="pos-row" data-pid="${x.id || ''}">
      <td><input class="p-title" value="${x.title || ''}" placeholder="z. B. Einlass" maxlength="80"></td>
      <td><input class="p-count" type="number" min="1" max="50" value="${x.headcount || 1}"></td>
      <td><input class="p-start" type="time" value="${x.start_time || ''}"></td>
      <td><input class="p-end" type="time" value="${x.end_time || ''}"></td>
      <td><input class="p-rate" type="number" step="0.01" min="0" value="${x.hourly_rate ?? ''}" placeholder="wie Auftrag"></td>
      <td><button type="button" class="btn btn-sm btn-danger-outline" data-pdel aria-label="Position entfernen">✕</button></td></tr>`;
  const orderForm = (o = { active: true, kind: 'recurring', positions: [], weekdays: [1, 2, 3, 4, 5, 6, 7], report_mode: 'shift', headcount: 1, valid_from: isoDate() }) => {
    const m = formModal(o.id ? 'Auftrag bearbeiten' : 'Neuer Auftrag', html`
    <label class="span2">Art<select name="kind" id="okind">${opt('recurring', 'Dauerauftrag (wiederkehrende Schichten)', o.kind)}${opt('event', 'Veranstaltung (einmalig, mit Positionen)', o.kind)}</select></label>
    <label class="span2">Bezeichnung<input name="title" value="${o.title || ''}" required placeholder="z. B. Nachtbewachung Lagerhalle / Stadtfest 2027"></label>
    <label class="span2">Objekt / Veranstaltungsort<select name="object_id" required>${opt('', '– bitte wählen –', o.object_id)}${objects.map((x) => opt(x.id, `${x.name}${x.customer_name ? ` (${x.customer_name})` : ' – kein Kunde zugeordnet'}`, o.object_id))}</select></label>
    <label><span class="rec-only">Gültig ab</span><span class="ev-only">Erster Tag</span><input type="date" name="valid_from" value="${o.valid_from || ''}" required></label>
    <label><span class="rec-only">Gültig bis</span><span class="ev-only">Letzter Tag</span><input type="date" name="valid_to" value="${o.valid_to || ''}"></label>
    <label class="rec-only">Schichtbeginn<input type="time" name="start_time" value="${o.start_hm || ''}"></label>
    <label class="rec-only">Schichtende<input type="time" name="end_time" value="${o.end_hm || ''}"></label>
    <fieldset class="span2 weekdays rec-only"><legend>Wochentage</legend>${WEEKDAYS.map((w, i) => html`<label class="check"><input type="checkbox" name="weekdays[]" value="${i + 1}" ${o.weekdays.includes(i + 1) ? 'checked' : ''}> ${w}</label>`)}</fieldset>
    <fieldset class="span2 ev-only positions"><legend>Positionen (jeden Veranstaltungstag)</legend>
      <div class="table-wrap"><table class="table compact"><thead><tr><th>Position</th><th>Anzahl</th><th>Beginn</th><th>Ende</th><th>Satz €/Std.</th><th></th></tr></thead>
      <tbody id="posbody">${(o.positions.length ? o.positions : [{ title: 'Einlass', headcount: 2, start_time: '17:00', end_time: '23:00' }, { title: 'Ordner', headcount: 4, start_time: '18:00', end_time: '01:00' }, { title: 'Einsatzleitung', headcount: 1, start_time: '16:30', end_time: '01:30' }]).map(posRow)}</tbody></table></div>
      <button type="button" class="btn btn-sm" id="posadd">+ Position</button>
      <p class="muted small">Für jede Person wird je Tag eine eigene Schicht im Dienstplan erzeugt. Leerer Satz = Stundensatz des Auftrags.</p></fieldset>
    <label class="rec-only">Personen je Schicht<input type="number" name="headcount" min="1" max="20" value="${o.headcount}"></label>
    <label>Stundensatz (€, netto)<input type="number" step="0.01" min="0" name="hourly_rate" value="${o.hourly_rate ?? ''}"></label>
    <label>Leistungsnachweis<select name="report_mode">${opt('shift', 'nach jedem Dienst per E-Mail', o.report_mode)}${opt('none', 'nicht versenden (nur Portal)', o.report_mode)}</select></label>
    <label class="check"><input type="checkbox" name="require_signature" ${o.require_signature ? 'checked' : ''}> Kunde unterschreibt am Dienstende</label>
    <label class="span2">Leistungsumfang (erscheint im Bericht)<textarea name="scope" rows="2">${o.scope || ''}</textarea></label>
    <label class="span2">Dienstanweisung für das Wachpersonal (erscheint in der App)<textarea name="instructions" rows="3">${o.instructions || ''}</textarea></label>
    <label class="check span2"><input type="checkbox" name="active" ${o.active ? 'checked' : ''}> aktiv</label>`,
  (d, f) => {
    if (d.kind === 'event') {
      d.positions = [...f.querySelectorAll('.pos-row')].map((tr) => ({
        id: tr.dataset.pid ? Number(tr.dataset.pid) : null, title: tr.querySelector('.p-title').value.trim(), headcount: tr.querySelector('.p-count').value,
        start_time: tr.querySelector('.p-start').value, end_time: tr.querySelector('.p-end').value, hourly_rate: tr.querySelector('.p-rate').value,
      })).filter((x) => x.title || x.start_time);
    }
    return (o.id ? put(`/orders/${o.id}`, d) : post('/orders', d)).then((r) => ({ ...r, hasTimes: !!d.start_time || d.kind === 'event', kind: d.kind, from: d.valid_from, to: d.valid_to }));
  }, (r) => {
    reload();
    // Neuer Auftrag mit Schichtzeiten: direkt anbieten, die Schichten zu erzeugen
    if (!o.id && r && r.id && r.hasTimes) generate(r.id, r);
  }, { wide: true });
    const f = m.el.querySelector('#mf');
    const sync = () => f.classList.toggle('is-event', f.querySelector('#okind').value === 'event');
    f.querySelector('#okind').addEventListener('change', sync);
    f.querySelector('#posadd').addEventListener('click', () => f.querySelector('#posbody').insertAdjacentHTML('beforeend', String(posRow())));
    f.addEventListener('click', (e) => { if (e.target.closest('[data-pdel]')) e.target.closest('tr').remove(); });
    sync();
  };

  const generate = (id, fresh = null) => {
    const o = orders.find((x) => x.id === id) || fresh || {};
    const isEvent = o.kind === 'event';
    const from = isEvent ? (o.valid_from || o.from) : isoDate();
    const to = isEvent ? (o.valid_to || o.to) : isoDate(new Date(Date.now() + 27 * 86400000));
    formModal('Schichten im Dienstplan erzeugen', html`
      <p class="span2">${o.title ? html`<b>${o.title}</b> – ` : ''}Für jeden passenden Wochentag im Zeitraum wird eine (bzw. je Person eine) offene Schicht angelegt. Bereits vorhandene Schichten werden nicht doppelt erzeugt.</p>
      <label>Von<input type="date" name="from" value="${from}" required></label>
      <label>Bis<input type="date" name="to" value="${to}" required></label>`,
    (d) => post(`/orders/${id}/generate`, d).then((r) => { toast(`${r.created} Schichten angelegt. Jetzt im Dienstplan besetzen.`, 'success', 6000); }),
    () => { location.hash = '#/plan'; });
  };

  main.querySelector('#add').onclick = () => (tab === 'orders' ? orderForm() : customerForm());
  on(main, 'click', '[data-tab]', (e, b) => { tab = b.dataset.tab; sessionStorage.setItem('sg_ctab', tab); render(); });
  on(main, 'click', '[data-cedit]', (e, b) => customerForm(customers.find((c) => c.id === Number(b.dataset.cedit))));
  on(main, 'click', '[data-oedit]', (e, b) => orderForm(orders.find((o) => o.id === Number(b.dataset.oedit))));
  on(main, 'click', '[data-gen]', (e, b) => generate(Number(b.dataset.gen)));
  on(main, 'click', '[data-cdel]', async (e, b) => {
    if (!(await confirmDialog('Kunden löschen?', { ok: 'Löschen', danger: true }))) return;
    await del(`/customers/${b.dataset.cdel}`).then(reload).catch((er) => toast(er.message, 'error', 6000));
  });
  on(main, 'click', '[data-odel]', async (e, b) => {
    if (!(await confirmDialog('Auftrag löschen? Künftige, noch nicht angetretene Schichten dieses Auftrags werden ebenfalls entfernt.', { ok: 'Löschen', danger: true }))) return;
    await del(`/orders/${b.dataset.odel}`).then(reload).catch((er) => toast(er.message, 'error', 6000));
  });
  render();
}
