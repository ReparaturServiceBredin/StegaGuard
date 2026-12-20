// Dienstplan: Wochenraster (Objekte × Tage) mit Soll/Ist-Status, Besetzen, Prüfungen (Ruhezeit, Überschneidung)
import { get, post, put, del } from '../api.js';
import { html, on, toast, modal, formData, submitting, confirmDialog, fmtTime, fmtDate, fmtDateTime, isoDate, toLocalInput, fromLocalInput, badge, PLAN_STATUS, WEEKDAYS } from '../ui.js';
import { openShift } from './protocol.js';

/** Montag der Woche (Berliner Datum) als YYYY-MM-DD */
function monday(d) {
  const x = new Date(`${isoDate(d)}T12:00:00Z`);
  const wd = (x.getUTCDay() + 6) % 7;
  x.setUTCDate(x.getUTCDate() - wd);
  return x.toISOString().slice(0, 10);
}
const addDays = (s, n) => { const x = new Date(`${s}T12:00:00Z`); x.setUTCDate(x.getUTCDate() + n); return x.toISOString().slice(0, 10); };

export async function planView(main, me) {
  const sup = me.role === 'superadmin';
  let week = sessionStorage.getItem('sg_week') || monday(new Date());
  let objectFilter = sessionStorage.getItem('sg_plan_obj') || '';
  let data = null;

  main.innerHTML = String(html`
    <div class="toolbar">
      <button class="btn" id="prev" aria-label="Vorige Woche">‹</button>
      <button class="btn" id="today">Heute</button>
      <button class="btn" id="next" aria-label="Nächste Woche">›</button>
      <strong id="range"></strong>
      <select id="obj"><option value="">Alle Objekte</option></select>
      <span class="spacer"></span>
      ${sup ? html`<a class="btn" href="#/customers">Aufträge & Schichtmuster</a>` : ''}
    </div>
    <div class="plan-legend" id="sum"></div>
    <div class="card table-card"><div class="table-wrap" id="grid"><div class="loading"><div class="spinner"></div></div></div></div>
    <p class="muted small">Klick auf eine Schicht: besetzen, ändern, Details. ${sup ? '„+“ legt eine zusätzliche Schicht an.' : 'Sie können freie Schichten mit eigenem Personal besetzen.'}
      Status wird automatisch mit den tatsächlichen Check-ins abgeglichen (Soll/Ist).</p>`);

  const load = async () => {
    data = await get('/plan', { from: week, to: addDays(week, 6), object_id: objectFilter });
    render();
  };

  const render = () => {
    const days = [...Array(7)].map((_, i) => addDays(week, i));
    main.querySelector('#range').textContent = `${fmtDate(`${days[0]}T12:00:00Z`)} – ${fmtDate(`${days[6]}T12:00:00Z`)}`;
    const sel = main.querySelector('#obj');
    if (sel.options.length === 1) data.objects.forEach((o) => sel.add(new Option(o.name, o.id, false, String(o.id) === objectFilter)));
    const objs = data.objects.filter((o) => !objectFilter || String(o.id) === objectFilter);
    const cell = (o, d) => data.shifts.filter((s) => s.object_id === o.id && isoDate(new Date(s.starts_at)) === d);
    const today = isoDate();
    main.querySelector('#sum').innerHTML = String(html`${Object.entries(PLAN_STATUS).map(([k, [label, kind]]) => (data.summary[k] ? html`<span class="badge ${kind}">${data.summary[k]} ${label}</span>` : ''))}
      ${data.shifts.some((s) => s.absence) ? html`<span class="badge red">${data.shifts.filter((s) => s.absence).length} Wachperson abwesend</span>` : ''}
      ${data.shifts.some((s) => s.qual_issues && s.qual_issues.length) ? html`<span class="badge red">⚠ ${data.shifts.filter((s) => s.qual_issues && s.qual_issues.length).length} ohne gültigen Nachweis</span>` : ''}
      ${data.shifts.some((s) => s.flags.length) ? html`<span class="badge orange">${data.shifts.filter((s) => s.flags.length).length} mit Abweichung</span>` : ''}`);
    main.querySelector('#grid').innerHTML = String(html`<table class="table plan-grid">
      <thead><tr><th class="obj-name">Objekt</th>${days.map((d, i) => html`<th class="${d === today ? 'today' : ''} ${data.holidays && data.holidays[d] ? 'holiday' : ''}" title="${(data.holidays && data.holidays[d]) || ''}">${WEEKDAYS[i]}<br><small>${d.slice(8, 10)}.${d.slice(5, 7)}.</small>${data.holidays && data.holidays[d] ? html`<span class="hol">${data.holidays[d]}</span>` : ''}</th>`)}</tr></thead>
      <tbody>${objs.map((o) => html`<tr><th class="obj-name">${o.name}<small>${o.customer_name || o.branch_name}</small></th>
        ${days.map((d) => html`<td class="${d === today ? 'today' : ''}">
          ${cell(o, d).map((s) => {
            const [label, kind] = PLAN_STATUS[s.status];
            const dev = s.flags.map((f) => (f.type === 'late' ? `+${f.minutes}′` : `−${f.minutes}′ früher`)).join(' ');
            const q = s.qual_issues && s.qual_issues.length;
            return html`<button class="chip st-${kind} ${q ? 'qual-warn' : ''}" data-ps="${s.id}" title="${label}${dev ? ` · ${dev}` : ''}${q ? ` · ${s.qual_issues.join(' ')}` : ''}">
              <b>${fmtTime(s.starts_at)}–${fmtTime(s.ends_at)}</b>${s.position_title ? html`<i class="pos">${s.position_title}</i>` : ''}<span>${q ? '⚠ ' : ''}${s.display_name || 'offen'}</span>${s.absence ? html`<em class="abs-flag">abwesend: ${s.absence}</em>` : ''}
              <small>${label}${dev ? html` · <em>${dev}</em>` : ''}</small></button>`;
          })}
          ${sup ? html`<button class="chip-add" data-add="${o.id}|${d}" aria-label="Schicht hinzufügen">+</button>` : ''}
        </td>`)}</tr>`)}</tbody></table>`);
  };

  const userOptions = (cur) => html`<option value="">– offen (nicht besetzt) –</option>${data.users.map((u) => html`<option value="${u.id}" ${u.id === cur ? 'selected' : ''}>${u.display_name}${u.subcontractor_name ? ` (${u.subcontractor_name})` : ''}</option>`)}`;

  /** Speichern mit Rückfrage bei Warnungen (409 + warnings) */
  const saveWithWarnings = async (fn, body, btn) => {
    try {
      return await submitting(btn, () => fn(body));
    } catch (e) {
      if (e.code !== 'warnings') throw e;
      const ok = await confirmDialog(`Hinweise zur Einplanung:\n\n• ${e.body.warnings.join('\n• ')}\n\nTrotzdem speichern?`, { ok: 'Trotzdem speichern' });
      if (!ok) throw e;
      return submitting(btn, () => fn({ ...body, force: true }));
    }
  };

  on(main, 'click', '[data-ps]', (e, b) => {
    const s = data.shifts.find((x) => String(x.id) === b.dataset.ps);
    const [label, kind] = PLAN_STATUS[s.status];
    const started = !!s.shift_id;
    const m = modal(`${s.object_name} · ${fmtDate(s.starts_at)}`, html`
      <dl class="kv">
        <dt>Soll</dt><dd>${fmtTime(s.starts_at)}–${fmtTime(s.ends_at)} Uhr ${badge(label, kind)}</dd>
        ${s.order_title ? html`<dt>Auftrag</dt><dd>${s.order_title}</dd>` : ''}
        ${s.position_title ? html`<dt>Position</dt><dd>${s.position_title}</dd>` : ''}
        ${started ? html`<dt>Ist</dt><dd>${fmtDateTime(s.actual_started_at)} – ${s.actual_ended_at ? fmtTime(s.actual_ended_at) : 'läuft'}
          ${s.flags.map((f) => badge(f.type === 'late' ? `${f.minutes} Min. zu spät` : `${f.minutes} Min. zu früh beendet`, 'orange'))}</dd>` : ''}
      </dl>
      ${s.qual_issues && s.qual_issues.length ? html`<div class="notice warn">⚠ <strong>${s.display_name}</strong> darf hier aktuell nicht eingesetzt werden:<br>${s.qual_issues.join(' ')}<br><small>Nachweis unter „Personal &amp; §34a“ erneuern oder andere Wachperson einplanen.</small></div>` : ''}
      ${s.can_assign || sup ? html`<form id="pf" class="form-grid">
        <label class="span2">Wachperson<select name="user_id" ${started || !s.can_assign ? 'disabled' : ''}>${userOptions(s.user_id)}</select></label>
        ${sup && !started ? html`<label>Beginn<input type="datetime-local" name="starts_at" value="${toLocalInput(s.starts_at)}" required></label>
          <label>Ende<input type="datetime-local" name="ends_at" value="${toLocalInput(s.ends_at)}" required></label>` : ''}
        ${sup ? html`<label class="span2">Notiz für die Wachperson<input name="note" value="${s.note || ''}" maxlength="500"></label>` : ''}
        <div class="form-actions span2">
          ${started ? html`<button type="button" class="btn" id="open-shift">Dienst-Details</button>` : ''}
          ${sup && !started ? html`<button type="button" class="btn btn-danger-outline" id="pdel">Löschen</button>` : ''}
          <span class="spacer"></span><button type="button" class="btn" data-close>Schließen</button>
          ${!started || sup ? html`<button class="btn btn-primary" type="submit">Speichern</button>` : ''}
        </div></form>` : html`<p class="muted">Diese Schicht ist anderem Personal zugeordnet.</p>`}`);
    const f = m.el.querySelector('#pf');
    if (f) f.addEventListener('submit', async (ev) => {
      ev.preventDefault();
      const d = formData(f);
      const body = { user_id: started ? s.user_id : (d.user_id || null), note: d.note };
      if (d.starts_at) { body.starts_at = fromLocalInput(d.starts_at); body.ends_at = fromLocalInput(d.ends_at); }
      await saveWithWarnings((x) => put(`/plan/${s.id}`, x), body, f.querySelector('[type=submit]'))
        .then(() => { m.close(); toast('Gespeichert.', 'success'); load(); }).catch(() => {});
    });
    const pd = m.el.querySelector('#pdel');
    if (pd) pd.onclick = async () => {
      if (!(await confirmDialog('Diese geplante Schicht löschen?', { ok: 'Löschen', danger: true }))) return;
      await del(`/plan/${s.id}`).then(() => { m.close(); load(); }).catch((er) => toast(er.message, 'error'));
    };
    const os = m.el.querySelector('#open-shift');
    if (os) os.onclick = () => { m.close(); openShift(s.shift_id, me, load); };
  });

  on(main, 'click', '[data-add]', (e, b) => {
    const [oid, d] = b.dataset.add.split('|');
    const o = data.objects.find((x) => String(x.id) === oid);
    const m = modal(`Neue Schicht · ${o.name}`, html`<form id="nf" class="form-grid">
      <label>Beginn<input type="datetime-local" name="starts_at" value="${d}T18:00" required></label>
      <label>Ende<input type="datetime-local" name="ends_at" value="${addDays(d, 1)}T06:00" required></label>
      <label>Wachperson<select name="user_id">${userOptions(null)}</select></label>
      <label>Anzahl Schichten (Personen)<input type="number" name="count" min="1" max="20" value="1"></label>
      <label class="span2">Notiz<input name="note" maxlength="500"></label>
      <div class="form-actions span2"><button type="button" class="btn" data-close>Abbrechen</button><button class="btn btn-primary" type="submit">Anlegen</button></div></form>`);
    const f = m.el.querySelector('#nf');
    f.addEventListener('submit', async (ev) => {
      ev.preventDefault();
      const x = formData(f);
      await saveWithWarnings((body) => post('/plan', body), {
        object_id: Number(oid), starts_at: fromLocalInput(x.starts_at), ends_at: fromLocalInput(x.ends_at), user_id: x.user_id || null, count: x.count, note: x.note,
      }, f.querySelector('[type=submit]')).then(() => { m.close(); toast('Schicht angelegt.', 'success'); load(); }).catch(() => {});
    });
  });

  const go = (w) => { week = w; sessionStorage.setItem('sg_week', week); load(); };
  main.querySelector('#prev').onclick = () => go(addDays(week, -7));
  main.querySelector('#next').onclick = () => go(addDays(week, 7));
  main.querySelector('#today').onclick = () => go(monday(new Date()));
  main.querySelector('#obj').onchange = (e) => { objectFilter = e.target.value; sessionStorage.setItem('sg_plan_obj', objectFilter); load(); };
  await load();
  const t = setInterval(() => { if (!document.querySelector('.modal-backdrop')) load().catch(() => {}); }, 60000);
  return () => clearInterval(t);
}
