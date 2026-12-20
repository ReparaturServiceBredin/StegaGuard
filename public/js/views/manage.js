// Stammdaten: Filialen, Subunternehmer, Benutzer; Einstellungen, Audit-Log, QR-Druckansicht
import { get, post, put, del, downloadUrl } from '../api.js';
import { html, raw, on, toast, modal, formData, submitting, confirmDialog, fmtDateTime, ROLES, badge, emptyState } from '../ui.js';

const opt = (v, l, cur) => html`<option value="${v}" ${String(cur ?? '') === String(v) ? 'selected' : ''}>${l}</option>`;

/** Standard-Formularmodal: speichert per fn(data) und ruft done() */
function formModal(title, body, fn, done, { wide = false } = {}) {
  const m = modal(title, html`<form id="mf" class="form-grid">${body}
    <div class="form-actions span2"><button type="button" class="btn" data-close>Abbrechen</button><button class="btn btn-primary" type="submit">Speichern</button></div></form>`, { wide });
  const f = m.el.querySelector('#mf');
  f.addEventListener('submit', async (e) => {
    e.preventDefault();
    await submitting(f.querySelector('[type=submit]'), () => fn(formData(f), f)).then(() => { m.close(); toast('Gespeichert.', 'success'); done(); }).catch(() => {});
  });
  return m;
}

/* ===================== Filialen ===================== */

export async function branchesView(main) {
  const rows = await get('/branches');
  main.innerHTML = String(html`
    <div class="toolbar"><span class="spacer"></span><button class="btn btn-primary" id="add">+ Neue Filiale</button></div>
    <div class="card table-card">${rows.length ? html`<div class="table-wrap"><table class="table"><thead><tr><th>Filiale</th><th>Adresse</th><th>Telefon</th><th class="num">Objekte</th><th>Status</th><th></th></tr></thead>
    <tbody>${rows.map((b) => html`<tr><td><strong>${b.name}</strong></td><td>${b.address || ''}</td><td>${b.phone || ''}</td><td class="num">${b.object_count}</td>
      <td>${b.active ? badge('aktiv', 'green') : badge('inaktiv', 'gray')}</td>
      <td class="actions"><button class="btn btn-sm" data-edit="${b.id}">Bearbeiten</button><button class="btn btn-sm btn-danger-outline" data-del="${b.id}">✕</button></td></tr>`)}</tbody></table></div>`
    : emptyState('Noch keine Filialen.')}</div>`);
  const reload = () => branchesView(main);
  const form = (b = { active: true }) => formModal(b.id ? 'Filiale bearbeiten' : 'Neue Filiale', html`
    <label class="span2">Name<input name="name" value="${b.name || ''}" required></label>
    <label class="span2">Adresse<input name="address" value="${b.address || ''}"></label>
    <label>Telefon<input name="phone" value="${b.phone || ''}"></label>
    <label class="check"><input type="checkbox" name="active" ${b.active ? 'checked' : ''}> aktiv</label>`,
  (d) => (b.id ? put(`/branches/${b.id}`, d) : post('/branches', d)), reload);
  main.querySelector('#add').onclick = () => form();
  on(main, 'click', '[data-edit]', (e, el) => form(rows.find((r) => r.id === Number(el.dataset.edit))));
  on(main, 'click', '[data-del]', async (e, el) => {
    if (!(await confirmDialog('Filiale löschen?', { ok: 'Löschen', danger: true }))) return;
    await del(`/branches/${el.dataset.del}`).then(reload).catch((er) => toast(er.message, 'error', 7000));
  });
}

const STATES = {
  BW: 'Baden-Württemberg', BY: 'Bayern', BE: 'Berlin', BB: 'Brandenburg', HB: 'Bremen', HH: 'Hamburg', HE: 'Hessen', MV: 'Mecklenburg-Vorpommern',
  NI: 'Niedersachsen', NW: 'Nordrhein-Westfalen', RP: 'Rheinland-Pfalz', SL: 'Saarland', SN: 'Sachsen', ST: 'Sachsen-Anhalt', SH: 'Schleswig-Holstein', TH: 'Thüringen',
};

/* ===================== Subunternehmer ===================== */

export async function subcontractorsView(main) {
  const [rows, branches, objects] = await Promise.all([get('/subcontractors'), get('/branches'), get('/objects')]);
  main.innerHTML = String(html`
    <div class="toolbar"><span class="spacer"></span><button class="btn btn-primary" id="add">+ Neuer Subunternehmer</button></div>
    <div class="card table-card">${rows.length ? html`<div class="table-wrap"><table class="table"><thead><tr><th>Subunternehmer</th><th>Kontakt</th><th>Zugewiesen</th><th class="num">Mitarbeiter</th><th>Admin-Zugang</th><th>Status</th><th></th></tr></thead>
    <tbody>${rows.map((s) => html`<tr><td><strong>${s.name}</strong><br><small class="muted">${s.address || ''}</small></td>
      <td>${s.contact_name || ''}<br><small class="muted">${s.email || ''} ${s.phone || ''}</small></td>
      <td><small>${[...s.branch_ids.map((id) => '📍 ' + (branches.find((b) => b.id === id) || {}).name), ...s.object_ids.map((id) => '🏢 ' + (objects.find((o) => o.id === id) || {}).name)].join(', ') || '–'}</small></td>
      <td class="num">${s.employee_count}${s.hourly_rate != null ? html`<br><small class="muted">${Number(s.hourly_rate).toLocaleString('de-DE', { style: 'currency', currency: 'EUR' })}/Std.</small>` : ''}</td><td>${s.admin_usernames || html`<span class="muted">–</span>`}</td>
      <td>${s.active ? badge('aktiv', 'green') : badge('gesperrt', 'red')}</td>
      <td class="actions"><button class="btn btn-sm" data-edit="${s.id}">Bearbeiten</button><button class="btn btn-sm btn-danger-outline" data-del="${s.id}">✕</button></td></tr>`)}</tbody></table></div>`
    : emptyState('Noch keine Subunternehmer.')}</div>
    <p class="muted small">Ein Subunternehmer sieht alle Objekte der zugewiesenen Filialen sowie die einzeln zugewiesenen Objekte. Wird ein Subunternehmer gesperrt, können sich auch seine Admins und Mitarbeiter nicht mehr anmelden.</p>`);
  const reload = () => subcontractorsView(main);
  const form = (s = { active: true, branch_ids: [], object_ids: [] }) => formModal(s.id ? 'Subunternehmer bearbeiten' : 'Neuer Subunternehmer', html`
    <label class="span2">Firmenname<input name="name" value="${s.name || ''}" required></label>
    <label>Ansprechpartner<input name="contact_name" value="${s.contact_name || ''}"></label>
    <label>Telefon<input name="phone" value="${s.phone || ''}"></label>
    <label>E-Mail<input type="email" name="email" value="${s.email || ''}"></label>
    <label>Adresse<input name="address" value="${s.address || ''}"></label>
    <label>Verrechnungssatz € / Std. (netto)<input type="number" step="0.01" min="0" name="hourly_rate" value="${s.hourly_rate ?? ''}" placeholder="für die Abrechnung"></label><span></span>
    <fieldset class="span2"><legend>Zugewiesene Filialen (alle Objekte der Filiale)</legend><div class="check-grid">
      ${branches.map((b) => html`<label class="check"><input type="checkbox" name="branch_ids[]" value="${b.id}" ${s.branch_ids.includes(b.id) ? 'checked' : ''}> ${b.name}</label>`)}</div></fieldset>
    <fieldset class="span2"><legend>Einzeln zugewiesene Objekte</legend><div class="check-grid">
      ${objects.map((o) => html`<label class="check"><input type="checkbox" name="object_ids[]" value="${o.id}" ${s.object_ids.includes(o.id) ? 'checked' : ''}> ${o.name} <small class="muted">(${o.branch_name})</small></label>`)}</div></fieldset>
    ${!s.id ? html`<fieldset class="span2"><legend>Admin-Zugang für den Subunternehmer (optional)</legend><div class="form-grid">
      <label>Benutzername<input name="admin_username" autocomplete="off" autocapitalize="none"></label>
      <label>Startpasswort (mind. 8 Zeichen)<input name="admin_password" autocomplete="new-password"></label></div>
      <p class="muted small">Weitere Admins können unter „Benutzer“ angelegt werden. Beim ersten Login muss das Passwort geändert werden.</p></fieldset>` : ''}
    <label class="check span2"><input type="checkbox" name="active" ${s.active ? 'checked' : ''}> aktiv</label>`,
  (d) => (s.id ? put(`/subcontractors/${s.id}`, d) : post('/subcontractors', d)), reload, { wide: true });
  main.querySelector('#add').onclick = () => form();
  on(main, 'click', '[data-edit]', (e, el) => form(rows.find((r) => r.id === Number(el.dataset.edit))));
  on(main, 'click', '[data-del]', async (e, el) => {
    if (!(await confirmDialog('Subunternehmer löschen?', { ok: 'Löschen', danger: true }))) return;
    await del(`/subcontractors/${el.dataset.del}`).then(reload).catch((er) => toast(er.message, 'error', 7000));
  });
}

/* ===================== Benutzer ===================== */

export async function usersView(main, me) {
  const sup = me.role === 'superadmin';
  const [rows, subs, customers, branches] = await Promise.all([get('/users'), sup ? get('/subcontractors') : Promise.resolve([]), sup ? get('/customers') : Promise.resolve([]), sup ? get('/branches') : Promise.resolve([])]);
  const f = JSON.parse(sessionStorage.getItem('sg_ufilter') || '{}');
  main.innerHTML = String(html`
    <div class="toolbar">
      <input type="search" id="q" placeholder="Name oder Benutzername …" value="${f.q || ''}">
      ${sup ? html`<select id="role">${opt('', 'Alle Rollen', f.role)}${Object.entries(ROLES).map(([k, v]) => opt(k, v, f.role))}</select>
        <select id="sub">${opt('', 'Alle Firmen', f.sub)}${opt('none', 'Hauptfirma', f.sub)}${subs.map((s) => opt(s.id, s.name, f.sub))}</select>` : ''}
      <span class="spacer"></span><button class="btn btn-primary" id="add">+ ${sup ? 'Neuer Benutzer' : 'Neuer Mitarbeiter'}</button>
    </div>
    <div class="card table-card"><div class="table-wrap"><table class="table"><thead><tr><th>Name</th><th>Benutzername</th>${sup ? html`<th>Rolle</th>` : ''}<th>Firma</th><th>Status</th><th>Letzter Login</th><th></th></tr></thead>
    <tbody>${rows.map((u) => html`<tr data-row data-role="${u.role}" data-sub="${u.subcontractor_id || 'none'}" data-search="${(u.display_name + ' ' + u.username + ' ' + (u.personnel_no || '')).toLowerCase()}">
      <td><strong>${u.display_name}</strong>${u.personnel_no ? html`<br><small class="muted">${u.personnel_no}</small>` : ''}</td>
      <td>${u.username}</td>${sup ? html`<td>${ROLES[u.role]}</td>` : ''}<td>${u.role === 'customer' ? u.customer_name : u.subcontractor_name || 'Hauptfirma'}${u.branch_name ? html`<br><small class="muted">Filiale ${u.branch_name}</small>` : ''}</td>
      <td>${u.active ? badge('aktiv', 'green') : badge('gesperrt', 'red')}${u.on_duty_at ? badge('im Dienst', 'blue') : ''}${u.role === 'employee' && !u.privacy_accepted_at ? badge('DS-Hinweis offen', 'gray') : ''}</td>
      <td><small>${fmtDateTime(u.last_login_at)}</small></td>
      <td class="actions"><button class="btn btn-sm" data-edit="${u.id}">Bearbeiten</button>
        ${u.role === 'employee' ? html`<button class="btn btn-sm" data-pin="${u.id}" title="Stempel-PIN für Notfall-Stempeln">PIN${u.has_pin ? ' ✓' : ''}</button>` : ''}
        ${u.id !== me.id ? html`<button class="btn btn-sm" data-pw="${u.id}">Passwort</button>
        <button class="btn btn-sm ${u.active ? 'btn-danger-outline' : ''}" data-lock="${u.id}" data-active="${u.active}">${u.active ? 'Sperren' : 'Entsperren'}</button>` : ''}</td></tr>`)}</tbody></table></div></div>`);
  const reload = () => usersView(main, me);
  const applyFilter = () => {
    const q = main.querySelector('#q').value.toLowerCase();
    const role = sup ? main.querySelector('#role').value : '';
    const sub = sup ? main.querySelector('#sub').value : '';
    sessionStorage.setItem('sg_ufilter', JSON.stringify({ q, role, sub }));
    main.querySelectorAll('[data-row]').forEach((tr) => {
      tr.hidden = !(tr.dataset.search.includes(q) && (!role || tr.dataset.role === role) && (!sub || tr.dataset.sub === sub));
    });
  };
  main.querySelector('#q').oninput = applyFilter;
  if (sup) { main.querySelector('#role').onchange = applyFilter; main.querySelector('#sub').onchange = applyFilter; }
  applyFilter();

  const form = (u = { active: true, role: 'employee' }) => {
    const m = formModal(u.id ? 'Benutzer bearbeiten' : (sup ? 'Neuer Benutzer' : 'Neuer Mitarbeiter'), html`
      <label>Name<input name="display_name" value="${u.display_name || ''}" required></label>
      <label>Benutzername<input name="username" value="${u.username || ''}" required autocapitalize="none" autocomplete="off" pattern="[A-Za-z0-9._\\-]{3,50}"></label>
      ${sup ? html`<label>Rolle<select name="role" id="frole">${Object.entries(ROLES).map(([k, v]) => opt(k, v, u.role))}</select></label>
        <label id="lsub">Firma<select name="subcontractor_id" id="fsub">${opt('', 'Hauptfirma (eigenes Personal)', u.subcontractor_id)}${subs.map((s) => opt(s.id, s.name, u.subcontractor_id))}</select></label>
        <label id="lbranch">Filiale<select name="branch_id" id="fbranch">${opt('', '– keine –', u.branch_id)}${branches.map((b) => opt(b.id, b.name, u.branch_id))}</select></label>
        <label id="lcust" hidden>Kunde<select name="customer_id" id="fcust">${opt('', '– bitte wählen –', u.customer_id)}${customers.map((c) => opt(c.id, c.name, u.customer_id))}</select></label>` : ''}
      <label>Personalnummer<input name="personnel_no" value="${u.personnel_no || ''}"></label>
      <label>Telefon<input name="phone" value="${u.phone || ''}"></label>
      ${!u.id ? html`<label>Startpasswort (mind. 8 Zeichen)<input name="password" required minlength="8" autocomplete="new-password"></label>
        <label class="check"><input type="checkbox" name="must_change_password" checked> Passwort beim ersten Login ändern</label>` : ''}
      <label class="check span2"><input type="checkbox" name="active" ${u.active ? 'checked' : ''} ${u.id === me.id ? 'disabled' : ''}> Konto aktiv</label>`,
    (d) => {
      if (u.id === me.id) d.active = true;
      return u.id ? put(`/users/${u.id}`, d) : post('/users', d);
    }, reload);
    const fr = m.el.querySelector('#frole');
    const fs = m.el.querySelector('#fsub');
    if (fr) {
      const sync = () => {
        const cust = fr.value === 'customer';
        const ba = fr.value === 'branch_admin';
        fs.disabled = fr.value === 'superadmin' || cust || ba;
        if (fs.disabled) fs.value = '';
        m.el.querySelector('#lsub').hidden = cust || ba;
        const fb = m.el.querySelector('#fbranch');
        const showBranch = ba || (fr.value === 'employee' && !fs.value);
        m.el.querySelector('#lbranch').hidden = !showBranch;
        fb.disabled = !showBranch;
        fb.required = ba;
        m.el.querySelector('#lcust').hidden = !cust;
        m.el.querySelector('#fcust').disabled = !cust;
      };
      fr.onchange = sync;
      fs.onchange = sync;
      sync();
    }
  };
  main.querySelector('#add').onclick = () => form();
  on(main, 'click', '[data-edit]', (e, el) => form(rows.find((r) => r.id === Number(el.dataset.edit))));
  on(main, 'click', '[data-pw]', (e, el) => {
    const u = rows.find((r) => r.id === Number(el.dataset.pw));
    formModal(`Neues Passwort für ${u.display_name}`, html`<label class="span2">Neues Startpasswort (mind. 8 Zeichen)<input name="password" required minlength="8" autocomplete="new-password"></label>
      <p class="span2 muted small">Der Benutzer wird abgemeldet und muss das Passwort beim nächsten Login ändern.</p>`,
    (d) => post(`/users/${u.id}/password`, d), reload);
  });
  on(main, 'click', '[data-pin]', (e, el) => {
    const u = rows.find((r) => r.id === Number(el.dataset.pin));
    const m = formModal(`Stempel-PIN für ${u.display_name}`, html`<label class="span2">Neue PIN (4–6 Ziffern)<input name="pin" inputmode="numeric" pattern="[0-9]{4,6}" maxlength="6" required autocomplete="off"></label>
      <p class="span2 muted small">Mit Benutzername/Personalnummer + PIN kann der Mitarbeiter über das Handy eines Kollegen oder ein Stempel-Terminal stempeln.
      Teilen Sie die PIN nur persönlich mit. Der Mitarbeiter kann sie unter „Konto“ selbst ändern.</p>
      ${u.has_pin ? html`<p class="span2"><button type="button" class="btn btn-sm btn-danger-outline" id="pinrm">PIN löschen</button></p>` : ''}`,
    (d) => post(`/users/${u.id}/pin`, d), reload);
    const rm = m.el.querySelector('#pinrm');
    if (rm) rm.onclick = () => post(`/users/${u.id}/pin`, { remove: true }).then(() => { toast('PIN gelöscht.', 'success'); m.close(); reload(); }).catch((er) => toast(er.message, 'error'));
  });
  on(main, 'click', '[data-lock]', async (e, el) => {
    const active = el.dataset.active === 'true';
    if (active && !(await confirmDialog('Konto sperren? Der Benutzer wird sofort abgemeldet.', { ok: 'Sperren', danger: true }))) return;
    await post(`/users/${el.dataset.lock}/active`, { active: !active }).then(reload).catch((er) => toast(er.message, 'error'));
  });
}

/* ===================== Einstellungen ===================== */

export async function settingsView(main, me) {
  const s = await get('/settings');
  main.innerHTML = String(html`
    <div class="card"><h2>Firma &amp; Regeln</h2>
    <form id="sf" class="form-grid">
      <label>Firmenname<input name="name" value="${s.name}" required></label>
      <label>Adresse<input name="address" value="${s.address || ''}"></label>
      <label>Außerhalb des Radius (Standard)<select name="geofence_mode">${opt('flag', 'Scan speichern, aber rot markieren', s.geofence_mode)}${opt('block', 'Scan blockieren', s.geofence_mode)}</select></label>
      <label>Hinweis „Check-out fehlt“ nach … Stunden<input type="number" name="max_shift_hours" min="1" max="72" value="${s.max_shift_hours}" required></label>
      <label>Toleranz für Kontrollgänge (Minuten)<input type="number" name="control_grace_minutes" min="0" max="120" value="${s.control_grace_minutes}" required></label>
      <label>Löschfrist für Protokolldaten (Tage)<input type="number" name="retention_days" min="1" max="3650" value="${s.retention_days}" required></label>
      <label>Notfallnummer Einsatzleitung (für SOS-Knopf)<input name="emergency_phone" value="${s.emergency_phone || ''}" placeholder="z. B. 0171 1234567"></label>
      <label>„Nicht angetreten“ melden nach … Minuten<input type="number" name="noshow_minutes" min="1" max="240" value="${s.noshow_minutes}" required></label>
      <label>Alleinarbeit: Alarm, wenn Lebenszeichen … Min. überfällig<input type="number" name="welfare_grace_min" min="1" max="60" value="${s.welfare_grace_min}" required></label>
      <label class="check"><input type="checkbox" name="allow_shift_claim" ${s.allow_shift_claim ? 'checked' : ''}> Schichtbörse: Mitarbeiter dürfen offene Schichten selbst übernehmen</label>
      <label class="check span2"><input type="checkbox" name="require_basic_qualification" ${s.require_basic_qualification ? 'checked' : ''}> Einplanung nur mit gültigem Nachweis nach §34a GewO (Unterrichtung/Sachkunde)</label>
      <p class="span2 muted small">Dienste, Scans (inkl. GPS) und Warnungen werden nach Ablauf der Löschfrist automatisch gelöscht (stündliche Prüfung). Laufende Dienste bleiben erhalten. Das Audit-Log wird mindestens 2 Jahre aufbewahrt (AUDIT_RETENTION_DAYS).</p>
      <label class="span2">Hinweistext zur Standorterfassung (wird Mitarbeitern beim ersten Login angezeigt, Platzhalter {LOESCHFRIST})
        <textarea name="privacy_text" rows="14">${s.privacy_text}</textarea></label>
      <p class="span2 muted small">Aktuelle Version: ${s.privacy_version}. Bei Textänderungen müssen alle Mitarbeiter den Hinweis erneut bestätigen.</p>
      <h3 class="span2">Zuschläge &amp; Feiertage (Lohn)</h3>
      <label>Nachtzeit von<input type="time" name="night_start" value="${String(s.night_start).slice(0, 5)}" required></label>
      <label>Nachtzeit bis<input type="time" name="night_end" value="${String(s.night_end).slice(0, 5)}" required></label>
      <label>Nachtzuschlag (%)<input type="number" name="night_pct" min="0" max="300" step="0.01" value="${Number(s.night_pct)}" required></label>
      <label>Sonntagszuschlag (%)<input type="number" name="sunday_pct" min="0" max="300" step="0.01" value="${Number(s.sunday_pct)}" required></label>
      <label>Feiertagszuschlag (%)<input type="number" name="holiday_pct" min="0" max="300" step="0.01" value="${Number(s.holiday_pct)}" required></label>
      <label>Feiertage nach Bundesland<select name="holiday_state">${Object.entries(STATES).map(([k, n]) => opt(k, n, s.holiday_state))}</select></label>
      <p class="span2 muted small">Übliche Werte – maßgeblich sind Ihr Tarifvertrag und Ihr Steuerberater. Der Feiertagszuschlag ersetzt am selben Tag den Sonntagszuschlag, der Nachtzuschlag kommt zusätzlich hinzu.</p>
      <h3 class="span2">Rechnungen</h3>
      <label class="check span2"><input type="checkbox" name="bill_sunday_holiday" ${s.bill_sunday_holiday ? 'checked' : ''}> Sonn-/Feiertagszuschlag auch dem Kunden berechnen (gleiche Prozentsätze auf den Stundensatz)</label>
      <label>Umsatzsteuer (%)<input type="number" name="vat_rate" min="0" max="30" step="0.01" value="${Number(s.vat_rate)}" required></label>
      <label>Zahlungsziel (Tage)<input type="number" name="payment_days" min="0" max="120" value="${s.payment_days}" required></label>
      <label>Rechnungsnummer-Präfix<input name="invoice_prefix" value="${s.invoice_prefix}" maxlength="10" required pattern="[A-Za-z0-9-]+"></label>
      <label>Steuernummer<input name="tax_number" value="${s.tax_number || ''}"></label>
      <label>USt-IdNr.<input name="vat_id" value="${s.vat_id || ''}"></label>
      <label>Bank<input name="bank_name" value="${s.bank_name || ''}"></label>
      <label>IBAN<input name="iban" value="${s.iban || ''}"></label>
      <label>BIC<input name="bic" value="${s.bic || ''}"></label>
      <h3 class="span2">Rechnungsautomatik, Zahlungserinnerung &amp; DATEV</h3>
      <label>Monatsrechnungen erstellen am … Tag des Folgemonats<input type="number" name="auto_invoice_day" min="1" max="28" value="${s.auto_invoice_day}" required></label>
      <label class="check"><input type="checkbox" name="reminders_enabled" ${s.reminders_enabled ? 'checked' : ''}> Zahlungserinnerungen automatisch per E-Mail senden</label>
      <label>Erinnerung … Tage nach Fälligkeit (und im selben Abstand erneut)<input type="number" name="reminder_after_days" min="1" max="60" value="${s.reminder_after_days}" required></label>
      <label>Höchstens … Erinnerungen je Rechnung<input type="number" name="reminder_max" min="0" max="5" value="${s.reminder_max}" required></label>
      <label>DATEV-Beraternummer<input name="datev_consultant_no" value="${s.datev_consultant_no || ''}" inputmode="numeric" maxlength="7"></label>
      <label>DATEV-Mandantennummer<input name="datev_client_no" value="${s.datev_client_no || ''}" inputmode="numeric" maxlength="5"></label>
      <label>Erlöskonto (SKR03: 8400 = 19 % USt)<input name="datev_revenue_account" value="${s.datev_revenue_account}" inputmode="numeric" maxlength="8"></label>
      <label>Debitorennummern ab (wenn beim Kunden keine eingetragen)<input type="number" name="datev_debitor_start" min="10000" value="${s.datev_debitor_start}"></label>
      <p class="span2 muted small">Welche Kunden automatisch abgerechnet werden, stellen Sie unter Abrechnung → Kundenrechnungen bzw. beim Kunden ein. Konten und Nummernkreis bitte mit dem Steuerberater abstimmen.</p>
      <h3 class="span2">Notfall-Stempeln &amp; GPS-Tracker</h3>
      <label class="check span2"><input type="checkbox" name="proxy_scan_enabled" ${s.proxy_scan_enabled ? 'checked' : ''}> Mitarbeiter dürfen mit Stempel-PIN am Handy eines Kollegen ein-/ausstempeln (z. B. bei leerem Akku)</label>
      <label class="check"><input type="checkbox" name="tracker_enabled" ${s.tracker_enabled ? 'checked' : ''}> GPS-Tracker-Schnittstelle aktiv</label>
      <label>Tracker-Positionen löschen nach … Tagen<input type="number" name="tracker_retention_days" min="1" max="365" value="${s.tracker_retention_days}" required></label>
      <div class="form-actions span2"><button class="btn btn-primary" type="submit">Speichern</button></div>
    </form></div>
    ${me.demoMode ? html`<div class="card danger-zone"><h2>Demo-Modus</h2>
      <p>Setzt alle Daten auf den Auslieferungszustand zurück (Filialen, Objekte, Benutzer, Protokolle der letzten 14 Tage). <b>Alle Änderungen gehen verloren.</b> Neue QR-Codes werden erzeugt.</p>
      <button class="btn btn-danger" id="reset">Demo-Daten zurücksetzen</button></div>` : ''}`);
  const f = main.querySelector('#sf');
  f.addEventListener('submit', async (e) => {
    e.preventDefault();
    await submitting(f.querySelector('[type=submit]'), () => put('/settings', formData(f))).then(() => { toast('Einstellungen gespeichert.', 'success'); settingsView(main, me); }).catch(() => {});
  });
  const r = main.querySelector('#reset');
  if (r) r.onclick = async () => {
    if (!(await confirmDialog('Wirklich alle Daten löschen und die Demo-Daten neu anlegen?', { ok: 'Zurücksetzen', danger: true }))) return;
    await submitting(r, () => post('/demo/reset')).then(() => { toast('Demo-Daten wurden zurückgesetzt. Bitte neu anmelden.', 'success', 6000); setTimeout(() => location.reload(), 1200); }).catch(() => {});
  };
}

/* ===================== Audit-Log ===================== */

const ACTIONS = {
  login: 'Anmeldung', create: 'Angelegt', update: 'Geändert', delete: 'Gelöscht', password_change: 'Passwort geändert', password_reset: 'Passwort zurückgesetzt',
  privacy_accept: 'Datenschutzhinweis bestätigt', user_lock: 'Konto gesperrt', user_unlock: 'Konto entsperrt', qr_regenerate: 'QR neu erzeugt', qr_lock: 'QR gesperrt',
  qr_unlock: 'QR entsperrt', qr_export: 'QR-PDF exportiert', shift_correct: 'Dienst korrigiert', alert_ack: 'Warnung quittiert', alert_ack_all: 'Alle Warnungen quittiert',
  settings_update: 'Einstellungen geändert', export: 'Export', demo_seed: 'Demo-Daten angelegt',
  plan_create: 'Schicht geplant', plan_update: 'Schicht geändert', plan_delete: 'Schicht gelöscht', plan_generate: 'Schichten erzeugt',
  report_send: 'Bericht versendet', month_confirm: 'Monat bestätigt (Kunde)',
  staff_update: 'Personal/Nachweise geändert', invoice_create: 'Rechnung erstellt', invoice_paid: 'Rechnung bezahlt', invoice_reopen: 'Rechnung wieder offen',
  invoice_cancel: 'Rechnung storniert', invoice_send: 'Rechnung versendet',
  sick_report: 'Krankmeldung', absence_request: 'Abwesenheit beantragt', absence_cancel: 'Antrag zurückgezogen', absence_create: 'Abwesenheit eingetragen',
  absence_approve: 'Abwesenheit genehmigt', absence_reject: 'Abwesenheit abgelehnt', shift_claim: 'Schicht übernommen (Börse)',
};
const ENTITIES = { customer: 'Kunde', order: 'Auftrag', planned_shift: 'Dienstplan', user: 'Benutzer', object: 'Objekt', branch: 'Filiale', subcontractor: 'Subunternehmer', checkpoint: 'Kontrollpunkt', shift: 'Dienst', alert: 'Warnung', company: 'Einstellungen', shifts: 'Dienste', scans: 'Scans', hours: 'Stunden', system: 'System', invoice: 'Rechnung', payroll: 'Lohnliste', qualification_type: 'Qualifikationsart', absence: 'Abwesenheit' };

export async function auditView(main) {
  let offset = 0;
  main.innerHTML = String(html`<div class="toolbar">
      <input type="search" id="q" placeholder="Suche (Aktion, Benutzer, Details) …">
      <select id="entity"><option value="">Alle Bereiche</option>${Object.entries(ENTITIES).map(([k, v]) => html`<option value="${k}">${v}</option>`)}</select>
    </div><div class="card table-card" id="list"></div>
    <div class="pager"><button class="btn btn-sm" id="prev">← Neuere</button><button class="btn btn-sm" id="next">Ältere →</button></div>`);
  const load = async () => {
    const rows = await get('/audit', { q: main.querySelector('#q').value, entity: main.querySelector('#entity').value, limit: 100, offset });
    main.querySelector('#list').innerHTML = String(rows.length ? html`<div class="table-wrap"><table class="table table-sm"><thead><tr><th>Zeit</th><th>Benutzer</th><th>Aktion</th><th>Bereich</th><th>Details</th></tr></thead>
      <tbody>${rows.map((a) => html`<tr><td class="nowrap">${fmtDateTime(a.created_at)}</td><td>${a.username || '–'}</td><td>${ACTIONS[a.action] || a.action}</td>
        <td>${ENTITIES[a.entity] || a.entity || ''} ${a.entity_id ? html`<small class="muted">#${a.entity_id}</small>` : ''}</td>
        <td><code class="details">${a.details ? JSON.stringify(a.details) : ''}</code></td></tr>`)}</tbody></table></div>` : emptyState('Keine Einträge.'));
    main.querySelector('#prev').disabled = offset === 0;
    main.querySelector('#next').disabled = rows.length < 100;
  };
  let t;
  main.querySelector('#q').oninput = () => { clearTimeout(t); t = setTimeout(() => { offset = 0; load(); }, 300); };
  main.querySelector('#entity').onchange = () => { offset = 0; load(); };
  main.querySelector('#prev').onclick = () => { offset = Math.max(0, offset - 100); load(); };
  main.querySelector('#next').onclick = () => { offset += 100; load(); };
  await load();
}

/* ===================== QR-Druckansicht (Demo) ===================== */

export async function qrPrintView(main, me) {
  const objs = await get('/demo/qr-sheet');
  main.innerHTML = String(html`
    <div class="toolbar no-print">
      <p class="muted">Test-QR-Codes zum Vorführen am Bildschirm oder zum Ausdrucken. Mit dem Handy (Mitarbeiter-Login) direkt vom Monitor scannen.</p>
      <span class="spacer"></span>
      <button class="btn" id="print">🖨️ Drucken</button>
      <a class="btn btn-primary" href="${downloadUrl('/qr.pdf')}" download>PDF-Aushänge</a>
    </div>
    ${me.demoMode ? html`<div class="notice no-print">Demo-Tipp: Die Objekte liegen in Heilbronn/Neckarsulm. Wenn Sie nicht vor Ort sind, wird der Scan als <b>„Außerhalb des Radius“</b> gespeichert und markiert – genau so, wie es im Echtbetrieb passieren würde.</div>` : ''}
    <div class="qr-sheet">${objs.map((o) => html`
      <section class="qr-object">
        <h2>${o.name} <small>${o.branch_name}</small></h2>
        <div class="qr-cards">
          <figure class="qr-card main ${o.qr_active ? '' : 'qr-off'}"><img src="/api/objects/${o.id}/qr.png" alt="QR ${o.name}"><figcaption><b>Dienstbeginn / Dienstende</b><br>${o.name}${!o.qr_active ? html`<br><span class="txt-red">GESPERRT</span>` : ''}</figcaption></figure>
          ${o.checkpoints.map((c) => html`<figure class="qr-card"><img src="/api/checkpoints/${c.id}/qr.png" alt="QR ${c.name}" loading="lazy"><figcaption><b>Kontrollpunkt</b><br>${c.name}</figcaption></figure>`)}
        </div>
      </section>`)}</div>`);
  main.querySelector('#print').onclick = () => window.print();
}
