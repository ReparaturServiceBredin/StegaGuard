// Wachbuch (Leitstelle): alle Einträge mit Filtern, Fotos und Sprung zum Dienst
import { get } from '../api.js';
import { html, on, fmtDateTime, badge, emptyState, SEVERITY, photoThumbs } from '../ui.js';
import { filterBar, openShift } from './protocol.js';

const CATS = ['Rundgang', 'Sicherheit', 'Schaden', 'Technik', 'Besucher', 'Brand/Notfall', 'Übergabe', 'Sonstiges'];

export async function logbookView(main, me) {
  main.innerHTML = String(html`
    <div id="fb"></div>
    <div class="toolbar">
      <select id="sev"><option value="">Alle Dringlichkeiten</option>${Object.entries(SEVERITY).map(([k, [l]]) => html`<option value="${k}">${l}</option>`)}</select>
      <select id="cat"><option value="">Alle Kategorien</option>${CATS.map((c) => html`<option>${c}</option>`)}</select>
      <span class="spacer"></span><span class="muted small" id="count"></span>
    </div>
    <div class="card" id="list"><div class="loading"><div class="spinner"></div></div></div>`);
  let q = await filterBar(main.querySelector('#fb'), me, (v) => { q = v; load(); });
  const load = async () => {
    const rows = await get('/incidents', { ...q, severity: main.querySelector('#sev').value, category: main.querySelector('#cat').value });
    main.querySelector('#count').textContent = `${rows.length} Einträge`;
    main.querySelector('#list').innerHTML = String(rows.length ? html`<ul class="inc-list wide">${rows.map((i) => html`
      <li class="sev-${i.severity}">
        <div class="inc-head"><b>${fmtDateTime(i.created_at)}</b> ${badge(i.category, 'blue')} ${badge(SEVERITY[i.severity][0], SEVERITY[i.severity][1])}
          <span class="muted">${i.object_name} · ${i.display_name || '–'}${i.subcontractor_name ? ` (${i.subcontractor_name})` : ''}</span>
          <span class="spacer"></span><button class="btn btn-sm" data-shift="${i.shift_id}">Dienst ansehen</button></div>
        <p>${i.text}</p>${photoThumbs(i.photo_ids)}
      </li>`)}</ul>` : emptyState('Keine Wachbuch-Einträge im gewählten Zeitraum.'));
  };
  main.querySelector('#sev').onchange = load;
  main.querySelector('#cat').onchange = load;
  on(main, 'click', '[data-shift]', (e, b) => openShift(b.dataset.shift, me, load));
  await load();
}
