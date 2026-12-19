// Mitarbeiter: Dienstplan, Wachbuch, Abschluss mit Unterschrift, Notruf
import { get, post } from '../api.js';
import { html, toast, on, formData, submitting, fmtTime, fmtDate, fmtDateTime, emptyState, badge, SEVERITY, photoThumbs } from '../ui.js';
import { signaturePad } from './signature.js';

const loading = (root) => { root.innerHTML = '<div class="loading"><div class="spinner"></div></div>'; };

/* ======================= Mein Dienstplan ======================= */

export async function planView(root) {
  loading(root);
  const rows = await get('/my/plan');
  const byDay = {};
  for (const r of rows) (byDay[fmtDate(r.starts_at)] = byDay[fmtDate(r.starts_at)] || []).push(r);
  root.innerHTML = String(html`
    <section>
      <h2 class="page-title">Mein Dienstplan <small>(3 Wochen)</small></h2>
      ${rows.length ? Object.entries(byDay).map(([day, list]) => html`
        <h3 class="day-head">${day}</h3>
        <ul class="shift-list">${list.map((r) => html`<li class="${r.actual_ended_at ? 'past' : ''}">
          <div class="sl-main"><strong>${r.object_name}</strong>
            <span>${fmtTime(r.starts_at)}–${fmtTime(r.ends_at)} Uhr${r.order_title ? ` · ${r.order_title}` : ''}</span>
            ${r.object_address ? html`<small class="muted">${r.object_address}</small>` : ''}
            ${r.note ? html`<small class="note">📝 ${r.note}</small>` : ''}</div>
          <div class="sl-side">${r.actual_ended_at ? badge('erledigt', 'gray') : r.actual_started_at ? badge('läuft', 'green') : new Date(r.ends_at) < new Date() ? badge('verpasst', 'red') : badge('geplant', 'blue')}</div>
        </li>`)}</ul>`) : emptyState('Für die nächsten drei Wochen sind keine Schichten eingeplant.')}
      <p class="muted small center">Fragen zum Plan? Bitte an die Einsatzleitung wenden.</p>
    </section>`);
}

/* ======================= Wachbuch ======================= */

const CATS = ['Rundgang', 'Sicherheit', 'Schaden', 'Technik', 'Besucher', 'Brand/Notfall', 'Übergabe', 'Sonstiges'];

/** Bild verkleinern (max. 1600 px, JPEG), damit Upload und Speicherplatz klein bleiben. */
function shrink(file) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    const url = URL.createObjectURL(file);
    img.onload = () => {
      const max = 1600;
      const scale = Math.min(1, max / Math.max(img.width, img.height));
      const c = document.createElement('canvas');
      c.width = Math.round(img.width * scale);
      c.height = Math.round(img.height * scale);
      c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
      URL.revokeObjectURL(url);
      let q = 0.8;
      let data = c.toDataURL('image/jpeg', q);
      while (data.length > 1.9e6 && q > 0.4) { q -= 0.1; data = c.toDataURL('image/jpeg', q); }
      resolve(data);
    };
    img.onerror = () => { URL.revokeObjectURL(url); reject(new Error('Bild konnte nicht gelesen werden.')); };
    img.src = url;
  });
}

export async function logbookView(root) {
  loading(root);
  const st = await get('/my/status');
  if (!st.shift) {
    root.innerHTML = String(html`<section><h2 class="page-title">Wachbuch</h2>
      <div class="card">Einträge sind nur während eines laufenden Dienstes möglich.</div>
      <a class="btn btn-block" href="#/">Zurück</a></section>`);
    return;
  }
  const list = await get('/my/incidents');
  const photos = [];
  root.innerHTML = String(html`
    <section>
      <div class="scan-head control"><button class="icon-btn" id="back" aria-label="Zurück">←</button><h2>Wachbuch · ${st.shift.objectName}</h2></div>
      <form class="card form-stack" id="inc">
        <label>Kategorie<select name="category">${CATS.map((c) => html`<option>${c}</option>`)}</select></label>
        <div class="seg" role="radiogroup" aria-label="Dringlichkeit">
          ${Object.entries(SEVERITY).map(([k, [label]], i) => html`<label class="seg-${k}"><input type="radio" name="severity" value="${k}" ${i === 0 ? 'checked' : ''}><span>${label}</span></label>`)}
        </div>
        <label>Was ist passiert?<textarea name="text" rows="4" required minlength="3" placeholder="z. B. Tor Nord offen vorgefunden, verschlossen. Keine Personen angetroffen."></textarea></label>
        <div class="photo-row" id="prev"></div>
        <label class="btn btn-block file-btn">📷 Foto hinzufügen (max. 5)<input type="file" accept="image/*" capture="environment" id="photo" hidden multiple></label>
        <p class="muted small" id="crit-hint" hidden>⚠️ „Kritisch“ alarmiert sofort die Einsatzleitung. Bei Gefahr zusätzlich <b>112 / 110</b> anrufen.</p>
        <button class="btn btn-primary btn-block btn-lg" type="submit">Eintrag speichern</button>
      </form>
      <h3>Einträge in diesem Dienst</h3>
      ${list.length ? html`<ul class="inc-list">${list.map((i) => html`<li class="sev-${i.severity}">
        <div><b>${fmtTime(i.created_at)}</b> ${i.category} ${badge(SEVERITY[i.severity][0], SEVERITY[i.severity][1])}</div>
        <p>${i.text}</p>${photoThumbs(i.photo_ids)}</li>`)}</ul>` : emptyState('Noch keine Einträge.')}
    </section>`);
  root.querySelector('#back').onclick = () => { location.hash = '#/'; };
  const form = root.querySelector('#inc');
  const prev = root.querySelector('#prev');
  const renderPrev = () => {
    prev.innerHTML = String(html`${photos.map((p, i) => html`<div class="ph"><img src="${p}" alt=""><button type="button" data-rm="${i}" aria-label="Entfernen">✕</button></div>`)}`);
  };
  on(prev, 'click', '[data-rm]', (e, b) => { photos.splice(Number(b.dataset.rm), 1); renderPrev(); });
  form.addEventListener('change', () => { root.querySelector('#crit-hint').hidden = formData(form).severity !== 'critical'; });
  root.querySelector('#photo').addEventListener('change', async (e) => {
    for (const f of [...e.target.files]) {
      if (photos.length >= 5) { toast('Höchstens 5 Fotos.', 'warn'); break; }
      try { photos.push(await shrink(f)); } catch (err) { toast(err.message, 'error'); }
    }
    e.target.value = '';
    renderPrev();
  });
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const d = formData(form);
    // Standort ist hier optional (hilft z. B. bei Schäden auf großen Geländen)
    let pos = null;
    if (window.isSecureContext && navigator.geolocation) {
      pos = await new Promise((r) => navigator.geolocation.getCurrentPosition(r, () => r(null), { enableHighAccuracy: true, timeout: 5000, maximumAge: 30000 }));
    }
    await submitting(form.querySelector('[type=submit]'), () => post('/my/incidents', {
      ...d, photos, lat: pos?.coords.latitude, lng: pos?.coords.longitude, accuracy: pos?.coords.accuracy,
    })).then(() => {
      toast(d.severity === 'critical' ? 'Gespeichert – Einsatzleitung wurde alarmiert.' : 'Eintrag gespeichert.', 'success');
      logbookView(root);
    }).catch(() => {});
  });
}

/* ======================= Abschluss mit Unterschrift ======================= */

export async function signoffView(root, id) {
  loading(root);
  let info;
  try { info = await get(`/my/shifts/${id}/signoff`); } catch (e) { toast(e.message, 'error'); location.hash = '#/'; return; }
  const sigd = info.signatures.find((s) => s.signer_role === 'customer');
  const done = sigd || info.skipped || info.reportSentAt;
  root.innerHTML = String(html`
    <section>
      <div class="scan-head stop"><button class="icon-btn" id="back" aria-label="Zurück">←</button><h2>Dienst abschließen</h2></div>
      <div class="card">
        <div class="duty-object">${info.objectName}</div>
        <div class="muted">${fmtDateTime(info.startedAt)} – ${info.endedAt ? fmtTime(info.endedAt) : 'läuft'} Uhr</div>
      </div>
      ${done ? html`<div class="card result result-ok"><div class="result-ico">✔</div>
          <h3>${sigd ? `Unterschrieben von ${sigd.signer_name}` : 'Abgeschlossen ohne Unterschrift'}</h3>
          ${reportText(info)}
          <a class="btn btn-primary btn-block" href="#/">Fertig</a></div>` : html`
      <form class="card form-stack" id="sigf">
        <p><b>Leistungsnachweis gegenzeichnen lassen</b><br><span class="muted small">Ansprechpartner des Kunden vor Ort unterschreibt mit dem Finger im Feld.</span></p>
        <label>Name des Unterzeichners<input name="signer_name" required minlength="2" autocomplete="off" placeholder="z. B. H. Schmid (Hausmeister)"></label>
        <div class="sig-wrap"><canvas id="pad" aria-label="Unterschriftenfeld"></canvas><button type="button" class="btn btn-sm" id="clr">Löschen</button></div>
        <button class="btn btn-primary btn-block btn-lg" type="submit">Unterschrift speichern & Bericht senden</button>
      </form>
      <details class="card"><summary><b>Keine Unterschrift möglich?</b></summary>
        <form id="skip" class="form-stack">
          <label>Grund<input name="reason" required placeholder="z. B. kein Ansprechpartner mehr im Haus"></label>
          <button class="btn btn-block" type="submit">Ohne Unterschrift abschließen</button>
        </form></details>`}
    </section>`);
  root.querySelector('#back').onclick = () => { location.hash = '#/'; };
  if (done) return;
  const pad = signaturePad(root.querySelector('#pad'));
  root.querySelector('#clr').onclick = () => pad.clear();
  const f = root.querySelector('#sigf');
  f.addEventListener('submit', async (e) => {
    e.preventDefault();
    if (pad.isEmpty()) return toast('Bitte im Feld unterschreiben.', 'warn');
    await submitting(f.querySelector('[type=submit]'), () => post(`/my/shifts/${id}/signature`, {
      signer_role: 'customer', signer_name: formData(f).signer_name, strokes: pad.value(),
    })).then(() => { toast('Unterschrift gespeichert.', 'success'); signoffView(root, id); }).catch(() => {});
  });
  const sk = root.querySelector('#skip');
  sk.addEventListener('submit', async (e) => {
    e.preventDefault();
    await submitting(sk.querySelector('button'), () => post(`/my/shifts/${id}/finish`, formData(sk)))
      .then(() => signoffView(root, id)).catch(() => {});
  });
  return () => pad.destroy();
}

function reportText(info) {
  if (info.reportMode === 'none') return html`<p class="muted">Für diesen Auftrag wird kein Bericht versendet.</p>`;
  if (info.reportSentAt) return html`<p>📧 Leistungsnachweis wurde an <b>${info.reportSentTo}</b> gesendet.</p>`;
  if (info.reportError) return html`<p class="muted">📄 Der Leistungsnachweis ist im Kundenportal abrufbar. (${info.reportError})</p>`;
  return html`<p class="muted">📄 Der Leistungsnachweis wird erstellt.</p>`;
}

/* ======================= Notruf ======================= */

export async function sosView(root, me) {
  let timer = null;
  root.innerHTML = String(html`
    <section class="sos-view">
      <h2>🆘 Notruf</h2>
      <p>Bei akuter Gefahr zuerst die <b>112</b> (Feuerwehr/Rettung) oder <b>110</b> (Polizei) anrufen.</p>
      <div class="sos-calls">
        <a class="big-btn sos-call" href="tel:112">📞 112</a>
        <a class="big-btn sos-call" href="tel:110">📞 110</a>
      </div>
      <button class="big-btn sos-alarm" id="alarm"><span class="big-ico">🚨</span>Einsatzleitung alarmieren</button>
      <p class="muted small center">Sendet sofort einen Alarm mit Ihrem Standort an die Leitstelle.</p>
      <div id="sos-state"></div>
      <a class="btn btn-block" href="#/">Abbrechen</a>
    </section>`);
  const out = root.querySelector('#sos-state');
  root.querySelector('#alarm').onclick = async (e) => {
    const btn = e.currentTarget;
    btn.disabled = true;
    out.innerHTML = '<div class="card center"><div class="spinner"></div><p>Alarm wird gesendet …</p></div>';
    let pos = null;
    if (window.isSecureContext && navigator.geolocation) {
      pos = await new Promise((r) => navigator.geolocation.getCurrentPosition(r, () => r(null), { enableHighAccuracy: true, timeout: 6000, maximumAge: 20000 }));
    }
    try {
      const r = await post('/sos', { lat: pos?.coords.latitude, lng: pos?.coords.longitude, accuracy: pos?.coords.accuracy });
      if (navigator.vibrate) navigator.vibrate([500, 200, 500]);
      const tel = r.emergencyPhone ? r.emergencyPhone.replace(/[^\d+]/g, '') : null;
      const show = (ack) => {
        out.innerHTML = String(html`<div class="card result ${ack ? 'result-ok' : 'result-outside'}">
          <div class="result-ico">${ack ? '✔' : '!'}</div>
          <h3>${ack ? `Leitstelle hat reagiert (${ack.acknowledged_by_name || 'Einsatzleitung'})` : 'Alarm gesendet – Leitstelle ist informiert'}</h3>
          <p>${r.withLocation ? 'Ihr Standort wurde übermittelt.' : 'Standort konnte nicht ermittelt werden.'}</p>
          ${tel ? html`<a class="big-btn sos-call" href="tel:${tel}">📞 Einsatzleitung ${r.emergencyPhone}</a>` : ''}
        </div>`);
      };
      show(null);
      out.scrollIntoView({ behavior: 'smooth', block: 'start' });
      timer = setInterval(async () => {
        const a = await get(`/sos/${r.alertId}`).catch(() => null);
        if (a && a.acknowledged_at) { clearInterval(timer); show(a); }
      }, 5000);
    } catch (err) {
      btn.disabled = false;
      out.innerHTML = String(html`<div class="card error-card"><p>Alarm konnte nicht gesendet werden: ${err.message}</p><p><b>Bitte sofort telefonisch melden!</b></p></div>`);
    }
  };
  return () => clearInterval(timer);
}
