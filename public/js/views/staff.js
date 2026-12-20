// Personal & §34a: Qualifikationen mit Ablaufdatum, Bewacher-ID, Stundenlohn; Qualifikationsarten verwalten
import { get, post, put, del } from '../api.js';
import { html, on, toast, modal, formData, submitting, confirmDialog, badge, emptyState, fmtDate, fmtMoney, QUAL_STATUS, ABSENCE_KINDS, ABSENCE_STATUS, isoDate } from '../ui.js';

const d = (s) => (s ? fmtDate(`${s}T12:00:00Z`) : '–');

export async function staffView(main, me) {
  const sup = me.role === 'superadmin';
  let tab = sessionStorage.getItem('sg_stab') || 'staff';
  let filter = '';
  let data;
  let types;
  let absences;
  main.innerHTML = String(html`
    <div class="tabs"><button data-tab="staff">Personal</button><button data-tab="absences">Abwesenheiten <span class="tab-count" id="abs-count"></span></button>
      ${sup ? html`<button data-tab="types">Qualifikationsarten</button>` : ''}
      <span class="spacer"></span><button class="btn btn-primary" id="add" hidden>+ Qualifikationsart</button><button class="btn btn-primary" id="add-abs" hidden>+ Abwesenheit eintragen</button></div>
    <div id="body"><div class="loading"><div class="spinner"></div></div></div>`);

  const load = async () => {
    [data, types, absences] = await Promise.all([get('/staff'), get('/qualification-types'), get('/absences')]);
    main.querySelector('#abs-count').textContent = absences.pending ? String(absences.pending) : '';
    render();
  };

  const statusBadge = (st) => badge(QUAL_STATUS[st][0], QUAL_STATUS[st][1]);

  const render = () => {
    main.querySelectorAll('[data-tab]').forEach((b) => b.classList.toggle('active', b.dataset.tab === tab));
    main.querySelector('#add').hidden = tab !== 'types';
    main.querySelector('#add-abs').hidden = tab !== 'absences';
    const body = main.querySelector('#body');
    if (tab === 'absences') {
      const dd = (x) => x.split('-').reverse().join('.');
      body.innerHTML = String(html`<div class="card table-card">${absences.rows.length ? html`<div class="table-wrap"><table class="table">
        <thead><tr><th>Mitarbeiter</th><th>Art</th><th>Zeitraum</th><th class="num">Tage</th><th>Geplante Schichten</th><th>Status</th><th></th></tr></thead>
        <tbody>${absences.rows.map((a) => html`<tr class="${a.status === 'cancelled' || a.status === 'rejected' ? 'inactive' : ''}">
          <td><strong>${a.display_name}</strong><br><small class="muted">${a.subcontractor_name || 'Hauptfirma'}</small></td>
          <td>${badge(ABSENCE_KINDS[a.kind][0], ABSENCE_KINDS[a.kind][1])}${a.note ? html`<br><small class="muted">${a.note}</small>` : ''}</td>
          <td>${dd(a.from_date)}${a.to_date !== a.from_date ? ` – ${dd(a.to_date)}` : ''}</td><td class="num">${a.days}</td>
          <td>${a.status === 'requested' ? (a.planned_in_range ? html`<span class="txt-orange">${a.planned_in_range} betroffen</span>` : html`<span class="muted">keine</span>`)
            : a.released_shifts ? html`<small>${a.released_shifts} freigegeben</small>` : ''}</td>
          <td>${badge(ABSENCE_STATUS[a.status][0], ABSENCE_STATUS[a.status][1])}${a.decided_by_name ? html`<br><small class="muted">${a.decided_by_name}</small>` : ''}</td>
          <td class="actions">${a.status === 'requested' ? html`<button class="btn btn-sm btn-primary" data-approve="${a.id}">Genehmigen</button><button class="btn btn-sm btn-danger-outline" data-reject="${a.id}">Ablehnen</button>` : ''}</td></tr>`)}</tbody></table></div>`
        : emptyState('Keine Abwesenheiten.')}</div>
        <p class="muted small">Beim Genehmigen werden geplante Schichten im Zeitraum automatisch wieder freigegeben (erscheinen im Dienstplan als „offen“ und in der Schichtbörse).
          Krankmeldungen aus der App gelten sofort.</p>`);
      return;
    }
    if (tab === 'types') {
      body.innerHTML = String(html`<div class="card table-card"><div class="table-wrap"><table class="table">
        <thead><tr><th>Bezeichnung</th><th>Gültigkeit</th><th>§34a-Grundnachweis</th><th class="num">Mitarbeiter</th><th class="num">Pflicht an Objekten</th><th>Status</th><th></th></tr></thead>
        <tbody>${types.map((t) => html`<tr><td><strong>${t.name}</strong></td><td>${t.validity_months ? `${t.validity_months} Monate` : 'unbefristet'}</td>
          <td>${t.is_basic ? badge('ja', 'blue') : ''}</td><td class="num">${t.holders}</td><td class="num">${t.objects}</td>
          <td>${t.active ? badge('aktiv', 'green') : badge('inaktiv', 'gray')}</td>
          <td class="actions"><button class="btn btn-sm" data-tedit="${t.id}">Bearbeiten</button><button class="btn btn-sm btn-danger-outline" data-tdel="${t.id}">✕</button></td></tr>`)}</tbody></table></div></div>
        <p class="muted small">„§34a-Grundnachweis“: Mindestens einer dieser Nachweise (z. B. Unterrichtung oder Sachkundeprüfung) muss gültig sein, damit jemand eingeplant werden kann.
          Welche Nachweise an einem Objekt Pflicht sind, legen Sie im Objekt fest.</p>`);
      return;
    }
    const s = data.summary;
    const rows = data.rows.filter((r) => !filter || r.status === filter);
    body.innerHTML = String(html`
      <div class="stats">
        <a class="stat" href="javascript:void 0" data-f=""><span>Mitarbeiter</span><strong>${s.total}</strong></a>
        <a class="stat ${s.soon ? 'stat-warn' : ''}" href="javascript:void 0" data-f="soon"><span>Nachweis läuft in 30 Tagen ab</span><strong>${s.soon}</strong></a>
        <a class="stat ${s.expired ? 'stat-alert' : ''}" href="javascript:void 0" data-f="expired"><span>Nachweis abgelaufen</span><strong>${s.expired}</strong></a>
        <a class="stat ${s.missing ? 'stat-alert' : ''}" href="javascript:void 0" data-f="missing"><span>ohne gültigen §34a-Nachweis</span><strong>${s.missing}</strong></a>
      </div>
      ${filter ? html`<p class="small">Filter: ${statusBadge(filter)} <a href="javascript:void 0" data-f="">alle anzeigen</a></p>` : ''}
      <div class="card table-card">${rows.length ? html`<div class="table-wrap"><table class="table staff-table">
        <thead><tr><th>Mitarbeiter</th><th>Bewacher-ID</th><th>Nachweise</th>${sup ? html`<th class="num">Stundenlohn</th>` : ''}<th>Status</th><th></th></tr></thead>
        <tbody>${rows.map((r) => html`<tr class="${r.active ? '' : 'inactive'}">
          <td><strong>${r.display_name}</strong>${r.active ? '' : html` ${badge('gesperrt', 'gray')}`}<br><small class="muted">${r.personnel_no || ''} · ${r.subcontractor_name || 'Hauptfirma'}</small></td>
          <td>${r.bewacher_id || html`<span class="muted">–</span>`}</td>
          <td><div class="qual-chips">${r.qualifications.length ? r.qualifications.map((q) => html`<span class="qchip q-${q.status}" title="${q.valid_until ? `gültig bis ${d(q.valid_until)}` : 'unbefristet'}">${q.is_basic ? '§ ' : ''}${q.name}${q.valid_until ? html` <small>bis ${d(q.valid_until)}</small>` : ''}</span>`) : html`<span class="muted small">keine</span>`}</div></td>
          ${sup ? html`<td class="num">${r.subcontractor_id ? html`<span class="muted small">über Sub</span>` : r.hourly_wage == null ? html`<span class="txt-red small">fehlt</span>` : fmtMoney(r.hourly_wage)}</td>` : ''}
          <td>${statusBadge(r.status)}</td>
          <td class="actions"><button class="btn btn-sm" data-edit="${r.id}">Bearbeiten</button></td></tr>`)}</tbody></table></div>` : emptyState('Keine Mitarbeiter in dieser Auswahl.')}</div>
      <p class="muted small">Ohne gültigen §34a-Nachweis oder ohne die Pflicht-Qualifikation eines Objekts lässt der Dienstplan keine Einplanung zu.
        30 Tage vor Ablauf erscheint eine Warnung im Dashboard.</p>`);
  };

  main.querySelectorAll('[data-tab]').forEach((b) => b.addEventListener('click', () => { tab = b.dataset.tab; sessionStorage.setItem('sg_stab', tab); render(); }));
  on(main, 'click', '[data-f]', (e, a) => { e.preventDefault(); filter = a.dataset.f; render(); });

  /* ---------- Mitarbeiter bearbeiten ---------- */
  on(main, 'click', '[data-edit]', (e, b) => {
    const r = data.rows.find((x) => String(x.id) === b.dataset.edit);
    let list = r.qualifications.map((q) => ({ type_id: q.type_id, valid_from: q.valid_from, valid_until: q.valid_until, document_no: q.document_no }));
    const m = modal(`Personal: ${r.display_name}`, html`<form id="sf" class="form-grid">
      <label>Bewacher-ID (Bewacherregister)<input name="bewacher_id" value="${r.bewacher_id || ''}" maxlength="30" inputmode="numeric"></label>
      ${sup && !r.subcontractor_id ? html`<label>Stundenlohn brutto (€)<input name="hourly_wage" type="number" step="0.01" min="0" value="${r.hourly_wage ?? ''}"></label>` : html`<span></span>`}
      <div class="span2"><h4 class="mt0">Qualifikationen &amp; Nachweise</h4><div id="ql"></div>
        <button type="button" class="btn btn-sm" id="qadd">+ Nachweis hinzufügen</button></div>
      <div class="form-actions span2"><button type="button" class="btn" data-close>Abbrechen</button><button class="btn btn-primary" type="submit">Speichern</button></div>
    </form>`, { wide: true });
    const ql = m.el.querySelector('#ql');
    const addMonths = (s, n) => {
      const x = new Date(`${s}T12:00:00Z`);
      x.setUTCMonth(x.getUTCMonth() + n);
      return x.toISOString().slice(0, 10);
    };
    const drawList = () => {
      ql.innerHTML = String(list.length ? html`<table class="table qual-edit"><thead><tr><th>Nachweis</th><th>ausgestellt am</th><th>gültig bis</th><th>Nachweis-Nr.</th><th></th></tr></thead>
        <tbody>${list.map((q, i) => html`<tr data-i="${i}">
          <td><select data-k="type_id">${types.filter((t) => t.active || t.id === q.type_id).map((t) => html`<option value="${t.id}" ${t.id === q.type_id ? 'selected' : ''}>${t.name}</option>`)}</select></td>
          <td><input type="date" data-k="valid_from" value="${q.valid_from || ''}"></td>
          <td><input type="date" data-k="valid_until" value="${q.valid_until || ''}" placeholder="unbefristet"></td>
          <td><input data-k="document_no" value="${q.document_no || ''}" maxlength="60"></td>
          <td><button type="button" class="btn btn-sm btn-danger-outline" data-qdel="${i}" aria-label="Entfernen">✕</button></td></tr>`)}</tbody></table>`
        : html`<p class="muted small">Noch keine Nachweise hinterlegt.</p>`);
    };
    drawList();
    ql.addEventListener('change', (ev) => {
      const tr = ev.target.closest('[data-i]');
      if (!tr) return;
      const q = list[Number(tr.dataset.i)];
      const k = ev.target.dataset.k;
      q[k] = k === 'type_id' ? Number(ev.target.value) : ev.target.value || null;
      // Ablaufdatum aus der Gültigkeitsdauer vorschlagen
      const t = types.find((x) => x.id === q.type_id);
      if ((k === 'valid_from' || k === 'type_id') && q.valid_from && t && t.validity_months && !q.valid_until) {
        q.valid_until = addMonths(q.valid_from, t.validity_months);
        drawList();
      }
    });
    on(ql, 'click', '[data-qdel]', (ev, x) => { list.splice(Number(x.dataset.qdel), 1); drawList(); });
    m.el.querySelector('#qadd').addEventListener('click', () => {
      const free = types.find((t) => t.active && !list.some((q) => q.type_id === t.id));
      if (!free) return toast('Alle Qualifikationsarten sind bereits eingetragen.');
      list.push({ type_id: free.id, valid_from: new Date().toISOString().slice(0, 10), valid_until: free.validity_months ? addMonths(new Date().toISOString().slice(0, 10), free.validity_months) : null, document_no: null });
      drawList();
    });
    const f = m.el.querySelector('#sf');
    f.addEventListener('submit', async (ev) => {
      ev.preventDefault();
      const v = formData(f);
      const body = { bewacher_id: v.bewacher_id, qualifications: list };
      if ('hourly_wage' in v) body.hourly_wage = v.hourly_wage === '' ? null : v.hourly_wage;
      await submitting(f.querySelector('[type=submit]'), () => put(`/staff/${r.id}`, body))
        .then(() => { m.close(); toast('Gespeichert.', 'success'); load(); }).catch(() => {});
    });
  });

  /* ---------- Abwesenheiten ---------- */
  on(main, 'click', '[data-approve]', async (e, b) => {
    const a = absences.rows.find((x) => String(x.id) === b.dataset.approve);
    const msg = a.planned_in_range ? `Genehmigen? ${a.planned_in_range} geplante Schicht(en) werden dabei wieder freigegeben.` : 'Abwesenheit genehmigen?';
    if (!(await confirmDialog(msg, { ok: 'Genehmigen' }))) return;
    await submitting(b, () => post(`/absences/${a.id}/decide`, { status: 'approved' })).then((r) => { toast(`Genehmigt${r.released ? ` – ${r.released} Schicht(en) offen` : ''}.`, 'success'); load(); }).catch(() => {});
  });
  on(main, 'click', '[data-reject]', (e, b) => {
    const m = modal('Antrag ablehnen', html`<form id="rf"><label>Begründung (sieht der Mitarbeiter)<input name="note" maxlength="300" required></label>
      <div class="form-actions"><button type="button" class="btn" data-close>Abbrechen</button><button class="btn btn-danger" type="submit">Ablehnen</button></div></form>`);
    const f = m.el.querySelector('#rf');
    f.addEventListener('submit', async (ev) => {
      ev.preventDefault();
      await submitting(f.querySelector('[type=submit]'), () => post(`/absences/${b.dataset.reject}/decide`, { status: 'rejected', note: f.note.value }))
        .then(() => { m.close(); toast('Abgelehnt.', 'success'); load(); }).catch(() => {});
    });
  });
  main.querySelector('#add-abs').addEventListener('click', () => {
    const t = isoDate();
    const m = modal('Abwesenheit eintragen', html`<form id="nf" class="form-grid">
      <label class="span2">Mitarbeiter<select name="user_id" required>${data.rows.filter((r) => r.active).map((r) => html`<option value="${r.id}">${r.display_name}${r.subcontractor_name ? ` (${r.subcontractor_name})` : ''}</option>`)}</select></label>
      <label class="span2">Art<select name="kind">${Object.entries(ABSENCE_KINDS).map(([k, [l]]) => html`<option value="${k}">${l}</option>`)}</select></label>
      <label>Von<input type="date" name="from_date" value="${t}" required></label><label>Bis<input type="date" name="to_date" value="${t}" required></label>
      <label class="span2">Bemerkung<input name="note" maxlength="500"></label>
      <p class="span2 muted small">Gilt sofort. Geplante Schichten im Zeitraum werden freigegeben.</p>
      <div class="form-actions span2"><button type="button" class="btn" data-close>Abbrechen</button><button class="btn btn-primary" type="submit">Speichern</button></div></form>`);
    const f = m.el.querySelector('#nf');
    f.addEventListener('submit', async (ev) => {
      ev.preventDefault();
      await submitting(f.querySelector('[type=submit]'), () => post('/absences', formData(f))).then((r) => { m.close(); toast(`Gespeichert${r.released ? ` – ${r.released} Schicht(en) offen` : ''}.`, 'success'); load(); }).catch(() => {});
    });
  });

  /* ---------- Qualifikationsarten ---------- */
  const typeForm = (t = {}) => {
    const m = modal(t.id ? 'Qualifikationsart bearbeiten' : 'Neue Qualifikationsart', html`<form id="tf" class="form-grid">
      <label class="span2">Bezeichnung<input name="name" value="${t.name || ''}" required maxlength="120"></label>
      <label>Gültigkeit in Monaten<input name="validity_months" type="number" min="1" max="240" value="${t.validity_months || ''}" placeholder="leer = unbefristet"></label>
      <label>Reihenfolge<input name="sort" type="number" min="0" value="${t.sort ?? 0}"></label>
      <label class="check span2"><input type="checkbox" name="is_basic" ${t.is_basic ? 'checked' : ''}> erfüllt die Grundvoraussetzung nach §34a GewO</label>
      <label class="check span2"><input type="checkbox" name="active" ${t.active !== false ? 'checked' : ''}> aktiv</label>
      <div class="form-actions span2"><button type="button" class="btn" data-close>Abbrechen</button><button class="btn btn-primary" type="submit">Speichern</button></div></form>`);
    const f = m.el.querySelector('#tf');
    f.addEventListener('submit', async (ev) => {
      ev.preventDefault();
      const v = formData(f);
      await submitting(f.querySelector('[type=submit]'), () => (t.id ? put(`/qualification-types/${t.id}`, v) : post('/qualification-types', v)))
        .then(() => { m.close(); toast('Gespeichert.', 'success'); load(); }).catch(() => {});
    });
  };
  main.querySelector('#add').addEventListener('click', () => typeForm());
  on(main, 'click', '[data-tedit]', (e, b) => typeForm(types.find((t) => String(t.id) === b.dataset.tedit)));
  on(main, 'click', '[data-tdel]', async (e, b) => {
    if (!(await confirmDialog('Qualifikationsart löschen?', { ok: 'Löschen', danger: true }))) return;
    await del(`/qualification-types/${b.dataset.tdel}`).then(() => { toast('Gelöscht.', 'success'); load(); }).catch((x) => toast(x.message, 'error', 6000));
  });

  await load();
}
