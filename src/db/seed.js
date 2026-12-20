'use strict';
/**
 * Demo-Daten: 1 Hauptfirma, 2 Filialen, 4 Objekte (Region Heilbronn),
 * 2 Subunternehmer, 8 Mitarbeiter, Protokolle der letzten 14 Tage inkl. Warnungen
 * sowie einige aktuell laufende Dienste für die Live-Ansicht.
 *
 * Aufruf: npm run seed   (ACHTUNG: löscht alle vorhandenen Daten!)
 */
const bcrypt = require('bcryptjs');
const db = require('./index');
const { createToken } = require('../services/qr');
const { distanceMeters } = require('../services/geo');
const { PRIVACY_TEXT } = require('./defaults');
const { DEMO_PASSWORD, DEMO_PIN } = require('./demo-logins');
const config = require('../config');

// Deterministischer Zufall, damit die Demo reproduzierbar ist
function rng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const MIN = 60 * 1000;
const HOUR = 60 * MIN;

const UAS = [
  'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1',
  'Mozilla/5.0 (Linux; Android 15; SM-S921B) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36',
  'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36',
];

async function resetAll(t) {
  await t.query(`TRUNCATE key_handover_items, key_handovers, keys, order_positions, tracker_positions, tracker_devices, absences, invoices, employee_qualifications, object_required_qualifications, qualification_types, audit_log, shift_corrections, report_confirmations, shift_signatures, incident_photos, incidents,
    alerts, scans, shifts, planned_shifts, orders, users,
    subcontractor_objects, subcontractor_branches, subcontractors, checkpoints, objects, customers, branches, company
    RESTART IDENTITY CASCADE`);
}

async function seed({ log = console.log, now = new Date() } = {}) {
  // Tageszeiten der Demo (z. B. Schichtbeginn 18 Uhr) beziehen sich auf die Anzeige-Zeitzone,
  // auch wenn der Server in UTC läuft. Anzeige und Formatierung nutzen ohnehin feste Zeitzonen.
  process.env.TZ = config.timezone;
  const rand = rng(20261219);
  const pick = (arr) => arr[Math.floor(rand() * arr.length)];
  const hash = await bcrypt.hash(DEMO_PASSWORD, 10);

  await db.tx(async (t) => {
    await resetAll(t);
    const ins = async (sql, params) => (await t.query(sql, params)).rows[0];

    await t.query(
      `INSERT INTO company(id, name, address, retention_days, geofence_mode, max_shift_hours, control_grace_minutes, privacy_text, emergency_phone, noshow_minutes)
       VALUES (1, $1, 'Musterstraße 1, 74072 Heilbronn', 90, 'flag', 12, 10, $2, '07131 999999', 15)`,
      [config.companyName + ' (Demo)', PRIVACY_TEXT]
    );

    // ---- Filialen ----
    const brHN = await ins(`INSERT INTO branches(name, address, phone) VALUES ('Filiale Heilbronn', 'Lise-Meitner-Straße 12, 74074 Heilbronn', '07131 000000') RETURNING id`);
    const brNSU = await ins(`INSERT INTO branches(name, address, phone) VALUES ('Filiale Neckarsulm', 'Binswanger Straße 8, 74172 Neckarsulm', '07132 000000') RETURNING id`);

    // ---- Kunden ----
    const custDefs = {
      lager: ['Müller Logistik GmbH', 'Herr Thomas Müller', 'disposition@mueller-logistik.example', '07131 555100', 'Wannenäckerstraße 50, 74078 Heilbronn'],
      buero: ['Neckarbogen Immobilien KG', 'Frau Claudia Brandt', 'verwaltung@neckarbogen-immo.example', '07131 555200', 'Bleichinselstraße 3, 74076 Heilbronn'],
      logistik: ['LogiPark Neckarsulm GmbH', 'Herr Stefan Weber', 'standort@logipark.example', '07132 555300', 'Felix-Wankel-Straße 4, 74172 Neckarsulm'],
      baustelle: ['Bau AG Unterland', 'Herr Jürgen Maier', 'bauleitung@bau-unterland.example', '07136 555400', 'Industriestraße 20, 74177 Bad Friedrichshall'],
    };
    const customers = {};
    for (const [key, c] of Object.entries(custDefs)) {
      customers[key] = { id: (await ins(`INSERT INTO customers(name, contact_name, email, phone, address, report_email)
        VALUES ($1,$2,$3,$4,$5,$3) RETURNING id`, c)).id, email: c[2], name: c[0], contact: c[1] };
    }

    // ---- Objekte (Koordinaten Region Heilbronn) ----
    const objDefs = [
      { key: 'lager', branch: brHN.id, name: 'Lagerhalle Müller', address: 'Wannenäckerstraße 50, 74078 Heilbronn', lat: 49.17352, lng: 9.15561, radius: 150, interval: 60,
        checkpoints: ['Tor Nord', 'Halle 2', 'Rampe Süd'], notes: 'Schlüssel im Tresor Pforte. Alarmanlage Code bei Einsatzleitung.' },
      { key: 'buero', branch: brHN.id, name: 'Bürogebäude Neckarbogen', address: 'Bleichinselstraße 3, 74076 Heilbronn', lat: 49.15012, lng: 9.20934, radius: 100, interval: 120,
        checkpoints: ['Tiefgarage', 'Empfang'], notes: null },
      { key: 'logistik', branch: brNSU.id, name: 'Logistikzentrum Neckarsulm', address: 'Felix-Wankel-Straße 4, 74172 Neckarsulm', lat: 49.20484, lng: 9.22918, radius: 200, interval: 60,
        checkpoints: ['Haupteinfahrt', 'Hochregallager'], notes: 'LKW-Einfahrt nachts geschlossen halten.' },
      { key: 'baustelle', branch: brNSU.id, name: 'Baustelle Bad Friedrichshall', address: 'Industriestraße 20, 74177 Bad Friedrichshall', lat: 49.22741, lng: 9.20853, radius: 150, interval: null,
        checkpoints: [], notes: 'Bauzaun-Kontrolle bei jeder Runde.' },
    ];
    const objects = {};
    for (const o of objDefs) {
      const row = await ins(
        `INSERT INTO objects(branch_id, name, address, lat, lng, radius_m, control_interval_min, notes, qr_token, customer_id)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING id`,
        [o.branch, o.name, o.address, o.lat, o.lng, o.radius, o.interval, o.notes, createToken('o'), customers[o.key].id]
      );
      const cps = [];
      for (const cp of o.checkpoints) {
        cps.push((await ins('INSERT INTO checkpoints(object_id, name, qr_token) VALUES ($1,$2,$3) RETURNING id', [row.id, cp, createToken('c')])).id);
      }
      objects[o.key] = { ...o, id: row.id, cps };
    }

    // ---- Aufträge (Schichtmuster entspricht dem Demo-Tagesplan unten) ----
    const validFrom = new Date(now.getTime() - 60 * 24 * HOUR).toISOString().slice(0, 10);
    const mkOrder = async (key, title, o) => (await ins(
      `INSERT INTO orders(object_id, title, valid_from, scope, instructions, hourly_rate, report_mode, require_signature, weekdays, start_time, end_time)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) RETURNING id`,
      [objects[key].id, title, validFrom, o.scope, o.instructions, o.rate, o.report || 'shift', !!o.sign, o.days || [1, 2, 3, 4, 5, 6, 7], o.from, o.to]
    )).id;
    const orders = {
      lager: await mkOrder('lager', 'Nachtbewachung Lagerhalle', { from: '18:00', to: '06:00', rate: 27.5,
        scope: 'Objektschutz 18–6 Uhr, stündliche Kontrollrunde mit Scan an allen Kontrollpunkten, Schließdienst Tor Nord.',
        instructions: 'Bei Dienstbeginn Tor Nord und Rampe Süd auf Verschluss prüfen. Fremdfahrzeuge auf dem Hof sofort der Einsatzleitung melden. Kein Zutritt für Fremdfirmen ohne Auftrag.' }),
      buero: await mkOrder('buero', 'Empfangs- und Schließdienst', { from: '17:00', to: '23:00', rate: 29.9, sign: true,
        scope: 'Empfangsdienst bis Gebäudeschluss, anschließend Schließrunde inkl. Tiefgarage.',
        instructions: 'Besucher nur nach Anmeldung einlassen. Schließrunde ab 22:30 Uhr, Tiefgarage zuletzt. Leistungsnachweis vom Hausmeister/Empfang gegenzeichnen lassen.' }),
      logistik: await mkOrder('logistik', 'Werkschutz Nacht', { from: '20:00', to: '06:00', rate: 26.9,
        scope: 'Werkschutz mit Torkontrolle und stündlicher Runde Hochregallager.',
        instructions: 'LKW-Einfahrt nachts geschlossen halten. Anlieferungen nur nach Freigabe durch Schichtleitung LogiPark (Tel. siehe Aushang Pforte).' }),
      baustelle: await mkOrder('baustelle', 'Baustellenbewachung werktags', { from: '19:00', to: '05:00', rate: 24.5, days: [1, 2, 3, 4, 5],
        scope: 'Bewachung Baustelle, Kontrolle Bauzaun, Container und Maschinen.',
        instructions: 'Bauzaun bei jeder Runde vollständig ablaufen. Beschädigungen fotografieren und ins Wachbuch eintragen.' }),
      baustelleWE: await mkOrder('baustelle', 'Baustellenbewachung Wochenende (Tag)', { from: '08:00', to: '18:00', rate: 26.0, days: [6, 7],
        scope: 'Tagbewachung am Wochenende.', instructions: 'Bauzaun bei jeder Runde vollständig ablaufen. Keine Personen auf das Gelände lassen.' }),
    };
    const orderFor = (key, weekend) => (key === 'baustelle' && weekend ? orders.baustelleWE : orders[key]);

    // ---- Subunternehmer ----
    const subNW = await ins(`INSERT INTO subcontractors(name, contact_name, email, phone, address)
      VALUES ('Nordwacht Sicherheit GmbH', 'Peter Krüger', 'info@nordwacht.example', '07131 111111', 'Am Wollhaus 5, 74072 Heilbronn') RETURNING id`);
    const subNS = await ins(`INSERT INTO subcontractors(name, contact_name, email, phone, address)
      VALUES ('Neckar Security Service', 'Sandra Lehmann', 'kontakt@neckar-security.example', '07132 222222', 'Rathausstraße 2, 74172 Neckarsulm') RETURNING id`);
    await t.query('INSERT INTO subcontractor_branches(subcontractor_id, branch_id) VALUES ($1,$2)', [subNW.id, brHN.id]);
    await t.query('INSERT INTO subcontractor_objects(subcontractor_id, object_id) VALUES ($1,$2),($1,$3)', [subNS.id, objects.logistik.id, objects.baustelle.id]);

    // ---- Benutzer ----
    const privacyAt = new Date(now.getTime() - 30 * 24 * HOUR);
    const mkUser = async (username, name, role, sub, pno, customerId = null) =>
      (await ins(
        `INSERT INTO users(username, password_hash, display_name, role, subcontractor_id, personnel_no, privacy_accepted_at, privacy_version, customer_id)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING id`,
        [username, hash, name, role, sub, pno, role === 'employee' && username !== 'l.wagner' ? privacyAt : null, role === 'employee' && username !== 'l.wagner' ? 1 : null, customerId]
      )).id;
    const admin = await mkUser('admin', 'Inhaber (Demo)', 'superadmin', null, null);
    await mkUser('nordwacht', 'Peter Krüger', 'sub_admin', subNW.id, null);
    await mkUser('neckarsec', 'Sandra Lehmann', 'sub_admin', subNS.id, null);
    await mkUser('kunde.mueller', 'Thomas Müller', 'customer', null, null, customers.lager.id);
    const branchLead = await mkUser('filiale.hn', 'Claudia Weber', 'employee', null, null);
    await t.query(`UPDATE users SET role = 'branch_admin', branch_id = $2, privacy_accepted_at = NULL, privacy_version = NULL WHERE id = $1`, [branchLead, brHN.id]);
    const U = {
      schneider: await mkUser('m.schneider', 'Markus Schneider', 'employee', null, 'HF-001'),
      fischer: await mkUser('a.fischer', 'Anna Fischer', 'employee', null, 'HF-002'),
      becker: await mkUser('t.becker', 'Tobias Becker', 'employee', null, 'HF-003'),
      hoffmann: await mkUser('s.hoffmann', 'Sabine Hoffmann', 'employee', null, 'HF-004'),
      yilmaz: await mkUser('k.yilmaz', 'Kemal Yilmaz', 'employee', subNW.id, 'NW-101'),
      koch: await mkUser('j.koch', 'Julia Koch', 'employee', subNW.id, 'NW-102'),
      wagner: await mkUser('l.wagner', 'Lukas Wagner', 'employee', subNS.id, 'NS-201'),
      richter: await mkUser('d.richter', 'Daniel Richter', 'employee', subNS.id, 'NS-202'),
    };
    // Stammfilialen des eigenen Personals und Demo-Stempel-PIN (für Notfall-Stempeln)
    await t.query('UPDATE users SET branch_id = $1 WHERE id = ANY($2::int[])', [brHN.id, [U.schneider, U.fischer]]);
    await t.query('UPDATE users SET branch_id = $1 WHERE id = ANY($2::int[])', [brNSU.id, [U.becker, U.hoffmann]]);
    await t.query(`UPDATE users SET pin_hash = $1 WHERE role = 'employee' AND id <> $2`, [await bcrypt.hash(DEMO_PIN, 10), U.wagner]);
    const subOf = { [U.yilmaz]: subNW.id, [U.koch]: subNW.id, [U.wagner]: subNS.id, [U.richter]: subNS.id };
    const uaOf = {};
    Object.values(U).forEach((id, i) => { uaOf[id] = UAS[i % UAS.length]; });

    // ---- Hilfsfunktionen für Positionen ----
    const offset = (o, meters) => {
      const ang = rand() * 2 * Math.PI;
      const dLat = (meters * Math.cos(ang)) / 111320;
      const dLng = (meters * Math.sin(ang)) / (111320 * Math.cos((o.lat * Math.PI) / 180));
      return { lat: o.lat + dLat, lng: o.lng + dLng };
    };
    const position = (o, outside) => {
      const p = offset(o, outside ? o.radius + 120 + rand() * 500 : rand() * o.radius * 0.6);
      const d = distanceMeters(p.lat, p.lng, o.lat, o.lng);
      return { ...p, accuracy: Math.round(5 + rand() * 25), distance: d, inside: d <= o.radius };
    };

    const addScan = async (shiftId, userId, o, type, at, { outside = false, cp = null } = {}) => {
      const p = position(o, outside);
      const s = await ins(
        `INSERT INTO scans(shift_id, user_id, object_id, checkpoint_id, type, created_at, lat, lng, accuracy_m, distance_m, inside_geofence, user_agent)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) RETURNING id`,
        [shiftId, userId, o.id, cp, type, at, p.lat, p.lng, p.accuracy, Math.round(p.distance), p.inside, uaOf[userId]]
      );
      if (!p.inside) {
        await addAlert('outside_radius', { shiftId, scanId: s.id, userId, o, at,
          message: `${type === 'check_in' ? 'Check-in' : type === 'check_out' ? 'Check-out' : 'Kontrollscan'} außerhalb des Radius (${Math.round(p.distance)} m, erlaubt ${o.radius} m)` });
      }
      return s.id;
    };

    const addAlert = async (type, { shiftId, scanId = null, userId, o, at, message, dueAt = null }) => {
      const ack = now.getTime() - at.getTime() > 3 * 24 * HOUR;
      await t.query(
        `INSERT INTO alerts(type, shift_id, scan_id, user_id, object_id, message, due_at, created_at, acknowledged_at, acknowledged_by)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
        [type, shiftId, scanId, userId, o.id, message, dueAt, at, ack ? new Date(at.getTime() + 8 * HOUR) : null, ack ? admin : null]
      );
    };

    /** Erzeugt einen vollständigen Dienst inkl. Kontrollscans. end = null -> offen. */
    const addShift = async (userId, o, start, end, { outsideIn = false, missRate = 0.04, missAt = [], noCheckout = false, plannedId = null } = {}) => {
      const sh = await ins(
        `INSERT INTO shifts(user_id, object_id, subcontractor_id, started_at, ended_at, control_interval_min, created_at, planned_shift_id)
         VALUES ($1,$2,$3,$4,$5,$6,$4,$7) RETURNING id`,
        [userId, o.id, subOf[userId] || null, start, end, o.interval, plannedId]
      );
      await addScan(sh.id, userId, o, 'check_in', start, { outside: outsideIn });
      let nextDue = null;
      if (o.interval) {
        const limit = end ? end.getTime() : now.getTime();
        let due = start.getTime() + o.interval * MIN;
        let i = 1;
        while (due < limit - 5 * MIN) {
          const missed = missAt.includes(i) || (end && rand() < missRate);
          if (missed) {
            const alertAt = new Date(due + 10 * MIN);
            if (alertAt.getTime() < limit) {
              await addAlert('missed_control', { shiftId: sh.id, userId, o, at: alertAt, dueAt: new Date(due),
                message: `Kontrollgang fällig um ${fmtTime(new Date(due))} Uhr wurde nicht durchgeführt` });
            }
            due += o.interval * MIN;
          } else {
            const at = new Date(due - (2 + rand() * 6) * MIN);
            const outside = rand() < 0.02;
            await addScan(sh.id, userId, o, 'control', at, { outside, cp: o.cps.length ? pick(o.cps) : null });
            due = at.getTime() + o.interval * MIN;
          }
          i++;
        }
        nextDue = new Date(due);
      }
      if (end) {
        if (!noCheckout) await addScan(sh.id, userId, o, 'check_out', end);
        await t.query('UPDATE shifts SET next_control_due_at = NULL WHERE id = $1', [sh.id]);
      } else {
        await t.query('UPDATE shifts SET next_control_due_at = $2 WHERE id = $1', [sh.id, nextDue]);
      }
      return sh.id;
    };

    const addPlanned = async (key, weekend, userId, starts, ends) => (await ins(
      `INSERT INTO planned_shifts(order_id, object_id, user_id, starts_at, ends_at, created_at) VALUES ($1,$2,$3,$4,$5,$6) RETURNING id`,
      [orderFor(key, weekend), objects[key].id, userId, starts, ends, new Date(starts.getTime() - 10 * 24 * HOUR)]
    )).id;

    // Unterschrift als Vektor-Striche (wie vom Unterschriftenfeld am Handy)
    const signature = () => {
      const w = 600; const h = 200; const strokes = [];
      let x = 40 + rand() * 30;
      const parts = 2 + Math.floor(rand() * 2);
      for (let p = 0; p < parts; p++) {
        const pts = []; const len = 30 + Math.floor(rand() * 25); const amp = 25 + rand() * 35; const freq = 0.25 + rand() * 0.2;
        for (let i = 0; i < len; i++) {
          x += 3 + rand() * 4;
          pts.push([Math.round(x), Math.round(h / 2 + Math.sin(i * freq + p) * amp * (0.6 + rand() * 0.4) - (i < 4 ? 20 : 0))]);
        }
        strokes.push(pts); x += 20;
      }
      strokes.push([[60, 165], [Math.round(Math.min(x, 560)), 158]]);
      return { w, h, strokes };
    };

    const INCIDENTS = [
      ['Rundgang', 'info', 'Kontrollrunde ohne besondere Vorkommnisse.'],
      ['Technik', 'important', 'Beleuchtung an der Rampe Süd defekt. Hausmeister per E-Mail informiert.'],
      ['Sicherheit', 'important', 'Tor offen vorgefunden, verschlossen und Umfeld kontrolliert – keine Auffälligkeiten.'],
      ['Sicherheit', 'critical', 'Zwei Personen am Bauzaun beobachtet, nach Ansprache geflüchtet. Polizei (110) verständigt, Streife vor Ort 23:40 Uhr.'],
      ['Schaden', 'important', 'Bauzaun-Element an der Nordseite umgedrückt, provisorisch wieder aufgestellt.'],
      ['Besucher', 'info', 'Spätanlieferung Fa. Kühne 21:15 Uhr, Freigabe durch Schichtleitung erteilt.'],
    ];
    const addIncident = async (shiftId, userId, o, at, [category, severity, text]) => {
      const p = position(o, false);
      const inc = await ins(`INSERT INTO incidents(shift_id, user_id, object_id, category, severity, text, lat, lng, accuracy_m, created_at)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING id`, [shiftId, userId, o.id, category, severity, text, p.lat, p.lng, p.accuracy, at]);
      if (severity === 'critical') {
        const ack = now.getTime() - at.getTime() > 3 * 24 * HOUR;
        await t.query(`INSERT INTO alerts(type, shift_id, user_id, object_id, incident_id, message, created_at, lat, lng, acknowledged_at, acknowledged_by)
          VALUES ('incident',$1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
          [shiftId, userId, o.id, inc.id, `Kritisches Ereignis im Wachbuch: ${text.slice(0, 80)}`, at, p.lat, p.lng, ack ? new Date(at.getTime() + HOUR) : null, ack ? admin : null]);
      }
      return inc.id;
    };

    /** Nach Dienstende: Unterschrift(en) und Berichtsversand wie im echten Ablauf. */
    const finishShift = async (shiftId, key, userId, end) => {
      const order = key === 'buero';
      if (order) {
        await t.query(`INSERT INTO shift_signatures(shift_id, signer_name, signer_role, strokes, created_by, created_at) VALUES ($1,$2,'customer',$3,$4,$5)`,
          [shiftId, pick(['C. Brandt', 'R. Yildiz (Empfang)', 'H. Schmid (Hausmeister)']), JSON.stringify(signature()), userId, new Date(end.getTime() + 2 * MIN)]);
      }
      await t.query('UPDATE shifts SET report_sent_at = $2, report_sent_to = $3 WHERE id = $1',
        [shiftId, new Date(end.getTime() + 3 * MIN), customers[key].email]);
    };

    const fmtTime = (d) => d.toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit', timeZone: config.timezone });

    // ---- Laufende Dienste (relativ zu "jetzt") ----
    const live = [
      { user: U.yilmaz, o: objects.lager, start: new Date(now - 2 * HOUR - 20 * MIN), opts: { missRate: 0 } },
      { user: U.wagner, o: objects.logistik, start: new Date(now - 2 * HOUR - 40 * MIN), opts: { missRate: 0, missAt: [2] } },
      { user: U.becker, o: objects.baustelle, start: new Date(now - 14 * HOUR - 5 * MIN), opts: {} },
      { user: U.fischer, o: objects.buero, start: new Date(now - 65 * MIN), opts: { outsideIn: true } },
    ];
    const liveStart = {};
    live.forEach((l) => { liveStart[l.user] = l.start.getTime(); });

    // ---- Historie: letzte 14 Tage ----
    const startOfDay = (d) => {
      const x = new Date(d);
      x.setHours(0, 0, 0, 0);
      return x;
    };
    const today0 = startOfDay(now);
    // Tagesplan: [Objekt, Startstunde, Dauer h, Mitarbeiter-Rotation]
    const plan = [
      // Feste Teams je Objekt, damit niemand doppelt eingeplant ist (Ruhezeit >= 11 Std.)
      { o: objects.lager, h: 18, dur: 12, staff: [U.yilmaz, U.koch] },
      { o: objects.buero, h: 17, dur: 6, staff: [U.fischer, U.schneider] },
      { o: objects.logistik, h: 20, dur: 10, staff: [U.wagner, U.richter] },
      { o: objects.baustelle, h: 19, dur: 10, staff: [U.becker, U.hoffmann], weekendDay: true },
    ];
    let count = 0;
    let correctedDone = false;
    for (let day = 14; day >= 1; day--) {
      const d0 = new Date(today0.getTime() - day * 24 * HOUR);
      const weekend = [0, 6].includes(d0.getDay());
      for (const p of plan) {
        const userId = p.staff[(14 - day) % p.staff.length];
        let h = p.h;
        let dur = p.dur;
        if (p.weekendDay && weekend) { h = 8; dur = 10; }
        const pStart = new Date(d0.getTime() + h * HOUR);
        const pEnd = new Date(pStart.getTime() + dur * HOUR);
        const start = new Date(pStart.getTime() + Math.round((rand() - 0.5) * 20) * MIN);
        let end = new Date(start.getTime() + dur * HOUR + Math.round((rand() - 0.3) * 25) * MIN);
        if (end.getTime() > now.getTime() - 30 * MIN) continue;
        if (liveStart[userId] && end.getTime() > liveStart[userId] - 30 * MIN) continue;
        // Ein Nichtantritt (No-Show): geplant, aber kein Dienst
        if (day === 3 && p.o.key === 'buero') {
          const pid = await addPlanned(p.o.key, weekend, userId, pStart, pEnd);
          await t.query('UPDATE planned_shifts SET noshow_notified = TRUE WHERE id = $1', [pid]);
          const at = new Date(pStart.getTime() + 15 * MIN);
          await t.query(`INSERT INTO alerts(type, planned_shift_id, user_id, object_id, message, due_at, created_at, acknowledged_at, acknowledged_by)
            VALUES ('no_show',$1,$2,$3,$4,$5,$6,$7,$8)`,
            [pid, userId, p.o.id, `Dienst ${fmtTime(pStart)} Uhr nicht angetreten`, pStart, at, new Date(at.getTime() + 20 * MIN), admin]);
          continue;
        }
        // Verspätung als Beispiel
        let late = 0;
        if (day === 5 && p.o.key === 'logistik') late = 35 * MIN;
        const plannedId = await addPlanned(p.o.key, weekend, userId, pStart, pEnd);
        // Ein vergessener Check-out, nachträglich vom Admin korrigiert
        if (!correctedDone && day === 6 && p.o.key === 'buero') {
          correctedDone = true;
          const realEnd = end;
          const sid = await addShift(userId, p.o, start, realEnd, { missRate: 0, noCheckout: true, plannedId });
          await t.query('UPDATE shifts SET ended_at = NULL WHERE id = $1', [sid]);
          const forgottenUntil = new Date(start.getTime() + 13 * HOUR);
          await addAlert('missing_checkout', { shiftId: sid, userId, o: p.o, at: forgottenUntil,
            message: `Kein Check-out nach ${12} Stunden` });
          await t.query(`UPDATE shifts SET ended_at = $2, corrected = TRUE, closed_by_admin = TRUE, next_control_due_at = NULL,
            note = 'Check-out vergessen – laut Dienstbuch korrigiert' WHERE id = $1`, [sid, realEnd]);
          await t.query(`INSERT INTO shift_corrections(shift_id, admin_id, old_started_at, old_ended_at, new_started_at, new_ended_at, reason, created_at)
            VALUES ($1,$2,$3,NULL,$3,$4,'Check-out vergessen – laut Dienstbuch korrigiert',$5)`, [sid, admin, start, realEnd, new Date(forgottenUntil.getTime() + HOUR)]);
          await t.query(`INSERT INTO audit_log(user_id, username, action, entity, entity_id, details, created_at)
            VALUES ($1,'admin','shift_correct','shift',$2,$3,$4)`,
            [admin, String(sid), JSON.stringify({ old_ended_at: null, new_ended_at: realEnd, reason: 'Check-out vergessen – laut Dienstbuch korrigiert' }), new Date(forgottenUntil.getTime() + HOUR)]);
          count++;
          continue;
        }
        const sid = await addShift(userId, p.o, new Date(start.getTime() + late), end, { outsideIn: rand() < 0.06, plannedId });
        // Letzter Bürodienst: Kundenunterschrift steht noch aus (zeigt den Abschluss-Ablauf in der App)
        if (!(day === 1 && p.o.key === 'buero')) await finishShift(sid, p.o.key, userId, end);
        // Wachbuch-Einträge
        const mid = new Date(start.getTime() + (1 + rand() * (dur - 2)) * HOUR);
        if (day === 9 && p.o.key === 'baustelle') await addIncident(sid, userId, p.o, mid, INCIDENTS[3]);
        else if (day === 4 && p.o.key === 'baustelle') await addIncident(sid, userId, p.o, mid, INCIDENTS[4]);
        else if (day === 2 && p.o.key === 'lager') await addIncident(sid, userId, p.o, mid, INCIDENTS[2]);
        else if (day === 1 && p.o.key === 'lager') await addIncident(sid, userId, p.o, mid, INCIDENTS[1]);
        else if (p.o.key === 'logistik' && day % 4 === 0) await addIncident(sid, userId, p.o, mid, INCIDENTS[5]);
        else if (rand() < 0.25) await addIncident(sid, userId, p.o, mid, INCIDENTS[0]);
        if (rand() < 0.3 || (day === 1 && p.o.key === 'lager')) {
          await addIncident(sid, userId, p.o, new Date(end.getTime() - 5 * MIN), ['Übergabe', 'info',
            day === 1 && p.o.key === 'lager' ? 'Übergabe: Rampe Süd unbeleuchtet – bitte bei jeder Runde mit Taschenlampe prüfen. Schlüssel vollständig im Tresor.' : 'Übergabe: Schlüssel vollständig, keine offenen Punkte.']);
        }
        count++;
      }
    }

    for (const l of live) {
      const ps = new Date(Math.round(l.start.getTime() / (15 * MIN)) * 15 * MIN);
      const durH = { lager: 12, buero: 6, logistik: 10, baustelle: 10 }[l.o.key];
      const pid = await addPlanned(l.o.key, false, l.user, ps, new Date(ps.getTime() + durH * HOUR));
      const sid = await addShift(l.user, l.o, l.start, null, { ...l.opts, plannedId: pid });
      if (l.o.key === 'lager') await addIncident(sid, l.user, l.o, new Date(l.start.getTime() + 40 * MIN), ['Rundgang', 'info', 'Erste Runde: Tor Nord verschlossen, Halle 2 ruhig.']);
      if (now - l.start > 12 * HOUR) {
        await addAlert('missing_checkout', { shiftId: sid, userId: l.user, o: l.o, at: new Date(l.start.getTime() + 12 * HOUR),
          message: 'Kein Check-out nach 12 Stunden' });
        await t.query('UPDATE shifts SET overdue_notified = TRUE WHERE id = $1', [sid]);
      }
      count++;
    }

    // ---- Dienstplan der nächsten 7 Tage (aus den Aufträgen erzeugt) ----
    const { generateForOrder } = require('../services/plan');
    const fromD = new Date(now.getTime() + 24 * HOUR).toISOString().slice(0, 10);
    const toD = new Date(now.getTime() + 7 * 24 * HOUR).toISOString().slice(0, 10);
    for (const id of Object.values(orders)) await generateForOrder(t, id, fromD, toD);
    const rot = { [objects.lager.id]: [U.yilmaz, U.koch], [objects.buero.id]: [U.fischer, U.schneider],
      [objects.logistik.id]: [U.wagner, U.richter], [objects.baustelle.id]: [U.becker, U.hoffmann] };
    const fut = (await t.query(`SELECT id, object_id, starts_at, ends_at FROM planned_shifts
      WHERE starts_at > $1 AND user_id IS NULL ORDER BY starts_at, object_id`, [now])).rows;
    // Belegung inkl. laufender Dienste, damit Ruhezeiten (11 Std.) eingehalten werden
    const taken = (await t.query('SELECT user_id, starts_at, ends_at FROM planned_shifts WHERE user_id IS NOT NULL')).rows
      .map((r) => ({ u: r.user_id, s: +new Date(r.starts_at), e: +new Date(r.ends_at) }));
    const free = (u, s, e) => !taken.some((x) => x.u === u && x.s < e + 11 * HOUR && x.e > s - 11 * HOUR);
    const allStaff = Object.values(U);
    let leftOpen = false;
    for (const f of fut) {
      const s = +new Date(f.starts_at); const e = +new Date(f.ends_at);
      const dayIdx = Math.floor((s - now) / (24 * HOUR));
      if (!leftOpen && f.object_id === objects.buero.id && dayIdx === 2) { leftOpen = true; continue; } // offene Schicht
      const r = rot[f.object_id];
      const order = [...r.slice(dayIdx % r.length), ...r.slice(0, dayIdx % r.length), ...allStaff];
      const u = order.find((x) => free(x, s, e));
      if (!u) continue;
      taken.push({ u, s, e });
      await t.query('UPDATE planned_shifts SET user_id = $2 WHERE id = $1', [f.id, u]);
    }

    // ---- Stufe 2: Qualifikationen (§34a GewO), Löhne, Sätze, Rechnungsdaten ----
    {
      await t.query(`UPDATE company SET tax_number = '65001/12345', vat_id = 'DE123456789', iban = 'DE02 6205 0000 0000 0000 00',
        bic = 'HEISDE66XXX', bank_name = 'Kreissparkasse Heilbronn (Demo)' WHERE id = 1`);
      const qt = {};
      const types = [
        ['unterrichtung', 'Unterrichtung §34a GewO', null, true],
        ['sachkunde', 'Sachkundeprüfung §34a GewO', null, true],
        ['zuverl', 'Zuverlässigkeitsprüfung (Bewacherregister)', 60, false],
        ['ersthelfer', 'Ersthelfer', 24, false],
        ['brandschutz', 'Brandschutzhelfer', 36, false],
        ['fs', 'Führerschein Klasse B', null, false],
      ];
      for (const [i, [k, name, months, basic]] of types.entries()) {
        qt[k] = (await ins('INSERT INTO qualification_types(name, validity_months, is_basic, sort) VALUES ($1,$2,$3,$4) RETURNING id', [name, months, basic, i])).id;
      }
      const day = (n) => new Date(now.getTime() + n * 24 * HOUR).toISOString().slice(0, 10);
      // [Typ, ausgestellt vor X Tagen, gültig bis (Tage ab heute) oder null = aus Typ berechnen]
      const quals = {
        schneider: [['sachkunde', 2900], ['zuverl', 400], ['ersthelfer', 300], ['brandschutz', 500], ['fs', 6000]],
        fischer: [['unterrichtung', 1200], ['zuverl', 700], ['ersthelfer', 712, 18]],
        becker: [['sachkunde', 1600], ['zuverl', 900], ['ersthelfer', 200], ['fs', 4000]],
        hoffmann: [['unterrichtung', 800], ['zuverl', 800]],
        yilmaz: [['sachkunde', 2000], ['zuverl', 1000], ['ersthelfer', 150], ['brandschutz', 300]],
        koch: [['unterrichtung', 500], ['zuverl', 500], ['ersthelfer', 420]],
        wagner: [['unterrichtung', 900], ['zuverl', 900], ['ersthelfer', 740, -10]],
        richter: [['sachkunde', 1300], ['zuverl', 1100], ['ersthelfer', 90]],
      };
      const months = Object.fromEntries(types.map(([k, , m]) => [k, m]));
      let docNo = 4711;
      for (const [who, list] of Object.entries(quals)) {
        for (const [k, ago, until] of list) {
          const from = day(-ago);
          let to = until === undefined ? null : day(until);
          if (to === null && months[k]) {
            const d = new Date(`${from}T12:00:00Z`);
            d.setUTCMonth(d.getUTCMonth() + months[k]);
            to = d.toISOString().slice(0, 10);
          }
          const notified = until === undefined ? null : until < 0 ? 'expired' : 'soon';
          await t.query('INSERT INTO employee_qualifications(user_id, type_id, valid_from, valid_until, document_no, notified) VALUES ($1,$2,$3,$4,$5,$6)',
            [U[who], qt[k], from, to, k === 'fs' || k === 'ersthelfer' || k === 'brandschutz' ? null : `IHK-${docNo++}`, notified]);
        }
      }
      // Bewacher-ID (Bewacherregister) und Stundenlöhne
      const wages = { schneider: 16.2, fischer: 15.4, becker: 16.2, hoffmann: 15.4 };
      for (const [i, [who, id]] of Object.entries(U).entries()) {
        await t.query('UPDATE users SET bewacher_id = $2, hourly_wage = $3 WHERE id = $1', [id, String(31840000 + i * 7177 + 1203), wages[who] ?? null]);
      }
      await t.query('UPDATE subcontractors SET hourly_rate = 23.50 WHERE id = $1', [subNW.id]);
      await t.query('UPDATE subcontractors SET hourly_rate = 22.90 WHERE id = $1', [subNS.id]);
      // Pflicht-Qualifikationen je Objekt
      await t.query('INSERT INTO object_required_qualifications(object_id, type_id) VALUES ($1,$2)', [objects.logistik.id, qt.ersthelfer]);
      await t.query('INSERT INTO object_required_qualifications(object_id, type_id) VALUES ($1,$2)', [objects.buero.id, qt.zuverl]);
      // Warnungen zu ablaufenden / abgelaufenen Nachweisen
      await t.query(`INSERT INTO alerts(type, user_id, message, created_at) VALUES ('qualification',$1,$2,$3)`,
        [U.fischer, `Nachweis „Ersthelfer“ läuft in 18 Tagen ab (${day(18).split('-').reverse().join('.')})`, new Date(now.getTime() - 12 * HOUR)]);
      await t.query(`INSERT INTO alerts(type, user_id, message, created_at) VALUES ('qualification',$1,$2,$3)`,
        [U.wagner, `Nachweis „Ersthelfer“ ist abgelaufen (seit ${day(-10).split('-').reverse().join('.')}) – Pflicht für Logistikzentrum Neckarsulm`, new Date(now.getTime() - 10 * 24 * HOUR)]);
    }

    // ---- Stufe 3: Alleinarbeit (Lebenszeichen), Abwesenheiten ----
    {
      await t.query('UPDATE objects SET welfare_interval_min = 30 WHERE id = $1', [objects.lager.id]);
      await t.query('UPDATE objects SET welfare_interval_min = 45 WHERE id = $1', [objects.logistik.id]);
      await t.query(`UPDATE shifts s SET welfare_interval_min = o.welfare_interval_min,
          last_welfare_at = $1::timestamptz - interval '12 minutes', welfare_due_at = $1::timestamptz - interval '12 minutes' + make_interval(mins => o.welfare_interval_min)
        FROM objects o WHERE o.id = s.object_id AND s.ended_at IS NULL AND o.welfare_interval_min IS NOT NULL`, [now]);
      // Beispiel aus der Vergangenheit: ausgebliebene Rückmeldung, telefonisch geklärt
      const past = (await t.query(`SELECT id, user_id, started_at FROM shifts WHERE object_id = $1 AND ended_at IS NOT NULL ORDER BY started_at DESC OFFSET 3 LIMIT 1`, [objects.lager.id])).rows[0];
      if (past) {
        const at = new Date(new Date(past.started_at).getTime() + 5 * HOUR);
        await t.query(`INSERT INTO alerts(type, shift_id, user_id, object_id, message, created_at, acknowledged_at, acknowledged_by)
          VALUES ('welfare',$1,$2,$3,$4,$5,$6,$7)`, [past.id, past.user_id, objects.lager.id,
          'KEINE RÜCKMELDUNG (Alleinarbeit): kein Lebenszeichen seit 35 Min. – telefonisch erreicht, Handy-Akku leer, alles in Ordnung.', at, new Date(at.getTime() + 4 * MIN), admin]);
      }
      const d = (n) => new Date(now.getTime() + n * 24 * HOUR).toISOString().slice(0, 10);
      await t.query(`INSERT INTO absences(user_id, kind, from_date, to_date, note, created_by, status) VALUES ($1,'vacation',$2,$3,'Familienurlaub',$1,'requested')`, [U.fischer, d(16), d(23)]);
      await t.query(`INSERT INTO absences(user_id, kind, from_date, to_date, note, created_by, status) VALUES ($1,'off',$2,$2,'Arzttermin',$1,'requested')`, [U.koch, d(12)]);
      await t.query(`INSERT INTO absences(user_id, kind, from_date, to_date, created_by, status, decided_by, decided_at) VALUES ($1,'vacation',$2,$3,$1,'approved',$4,$5)`, [U.becker, d(25), d(30), admin, now]);
      await t.query(`INSERT INTO absences(user_id, kind, from_date, to_date, note, created_by, status, decided_at) VALUES ($1,'sick',$2,$3,'Krankmeldung über die App',$1,'approved',$4)`, [U.richter, d(-11), d(-10), new Date(now.getTime() - 11 * 24 * HOUR)]);
    }

    // ---- Schlüssel & Ausrüstung mit Übergabeprotokoll ----
    {
      const sig = (seedN) => ({ w: 600, h: 220, strokes: [Array.from({ length: 40 }, (_, i) => [60 + i * 11, 120 + Math.round(Math.sin((i + seedN) / 3) * 35)]),
        Array.from({ length: 14 }, (_, i) => [380 + i * 8, 150 - i * 4])] });
      const mkKey = async (obj, label, code, kind, home) => (await ins(
        'INSERT INTO keys(object_id, label, code, kind, home) VALUES ($1,$2,$3,$4,$5) RETURNING id', [obj, label, code, kind, home])).id;
      const K = {
        general: await mkKey(objects.lager.id, 'Generalschlüssel Halle', 'S-01', 'key', 'Schlüsseltresor Pforte'),
        tor: await mkKey(objects.lager.id, 'Schlüssel Rolltor Süd', 'S-02', 'key', 'Schlüsseltresor Pforte'),
        funk: await mkKey(objects.lager.id, 'Funkgerät 1', 'FG-1', 'radio', 'Ladestation Pforte'),
        alarm: await mkKey(objects.lager.id, 'Alarmkarte / Codeliste', null, 'document', 'Ordner Pforte'),
        trans: await mkKey(objects.buero.id, 'Transponder Haupteingang', 'T-07', 'card', 'Empfangstresen'),
        technik: await mkKey(objects.buero.id, 'Schlüsselbund Technikräume', 'B-3', 'key', 'Schlüsselkasten Empfang'),
        logi: await mkKey(objects.logistik.id, 'Torschlüssel LKW-Einfahrt', 'L-01', 'key', 'Pforte'),
      };
      const handover = async (obj, at, from, fromLabel, to, toLabel, toKind, keyIds, signer, note) => {
        const h = await ins(`INSERT INTO key_handovers(object_id, from_user_id, from_label, to_user_id, to_label, to_kind, signer_name, strokes, note, created_by, created_at)
          VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) RETURNING id`,
        [obj, from, fromLabel, to, toLabel, toKind, signer, signer ? JSON.stringify(sig(keyIds[0])) : null, note, from || to || admin, at]);
        for (const k of keyIds) {
          const lab = (await t.query('SELECT label, code FROM keys WHERE id = $1', [k])).rows[0];
          await t.query('INSERT INTO key_handover_items(handover_id, key_id, key_label) VALUES ($1,$2,$3)', [h.id, k, lab.code ? `${lab.label} (${lab.code})` : lab.label]);
        }
      };
      const yStart = new Date(liveStart[U.yilmaz] || now.getTime() - 2 * HOUR);
      // Gestern: Koch übernimmt aus dem Tresor und übergibt morgens an Yilmaz (mit Unterschrift)
      await handover(objects.lager.id, new Date(yStart.getTime() - 13 * HOUR), null, 'Aufbewahrung', U.koch, 'Julia Koch', 'employee', [K.general, K.funk], 'Julia Koch', null);
      await handover(objects.lager.id, new Date(yStart.getTime() + 4 * MIN), U.koch, 'Julia Koch', U.yilmaz, 'Kemal Yilmaz', 'employee', [K.general, K.funk], 'Kemal Yilmaz', 'Bund vollständig, Funkgerät geladen');
      await t.query('UPDATE keys SET holder_user_id = $2, held_since = $3 WHERE id = ANY($1::int[])', [[K.general, K.funk], U.yilmaz, new Date(yStart.getTime() + 4 * MIN)]);
      // Büro: Transponder bei Fischer, Technikschlüssel an den Hausmeister ausgegeben
      const fStart = new Date(liveStart[U.fischer] || now.getTime() - HOUR);
      await handover(objects.buero.id, new Date(fStart.getTime() + 3 * MIN), null, 'Aufbewahrung', U.fischer, 'Anna Fischer', 'employee', [K.trans], 'Anna Fischer', null);
      await t.query('UPDATE keys SET holder_user_id = $2, held_since = $3 WHERE id = $1', [K.trans, U.fischer, new Date(fStart.getTime() + 3 * MIN)]);
      const hm = new Date(now.getTime() - 2 * 24 * HOUR - 5 * HOUR);
      await handover(objects.buero.id, hm, U.schneider, 'Markus Schneider', null, 'H. Schmid (Hausmeister)', 'external', [K.technik], 'H. Schmid', 'Für Wartung Heizungsanlage, Rückgabe nach Abschluss');
      await t.query('UPDATE keys SET holder_name = $2, held_since = $3 WHERE id = $1', [K.technik, 'H. Schmid (Hausmeister)', hm]);
    }

    // ---- Veranstaltungen mit Positionen ----
    const dayStr = (offset) => new Intl.DateTimeFormat('sv-SE', { timeZone: config.timezone }).format(new Date(now.getTime() + offset * 24 * HOUR));
    const mkEvent = async (key, title, from, to, rate, positions, extra = {}) => {
      const pos0 = positions[0];
      const id = (await ins(
        `INSERT INTO orders(object_id, title, valid_from, valid_to, scope, instructions, hourly_rate, report_mode, require_signature, weekdays, start_time, end_time, headcount, kind)
         VALUES ($1,$2,$3,$4,$5,$6,$7,'shift',$8,'{1,2,3,4,5,6,7}',$9,$10,$11,'event') RETURNING id`,
        [objects[key].id, title, from, to, extra.scope || null, extra.instructions || null, rate, !!extra.sign, pos0[2], pos0[3], positions.reduce((n, x) => n + x[1], 0)])).id;
      for (const [i, [ptitle, n, st, en, prate]] of positions.entries()) {
        await t.query('INSERT INTO order_positions(order_id, title, headcount, start_time, end_time, hourly_rate, sort) VALUES ($1,$2,$3,$4,$5,$6,$7)', [id, ptitle, n, st, en, prate ?? null, i]);
      }
      await generateForOrder(t, id, from, to);
      return id;
    };
    // Vergangene Veranstaltung: komplett gelaufen und ausgestempelt -> wird automatisch abgerechnet (Entwurf)
    const evPast = await mkEvent('logistik', 'Tag der offenen Tür LogiPark', dayStr(-4), dayStr(-4), 29.5, [
      ['Einlass', 2, '09:30', '17:30', 31], ['Parkplatzeinweisung', 2, '09:00', '16:00'], ['Einsatzleitung', 1, '08:30', '18:00', 36],
    ], { scope: 'Einlasskontrolle, Parkplatzeinweisung und Einsatzleitung beim Tag der offenen Tür.' });
    {
      const crew = [U.richter, U.koch, U.hoffmann, U.schneider, U.becker];
      const ps = (await t.query('SELECT id, starts_at, ends_at FROM planned_shifts WHERE order_id = $1 ORDER BY position_id, starts_at, id', [evPast])).rows;
      for (const [i, p] of ps.entries()) {
        const u = crew[i % crew.length];
        const late = i === 1 ? 7 * MIN : 0;
        const s0 = new Date(new Date(p.starts_at).getTime() - 5 * MIN + late);
        const s1 = new Date(new Date(p.ends_at).getTime() + (i % 2 ? 4 : 11) * MIN);
        const sub = (await t.query('SELECT subcontractor_id FROM users WHERE id = $1', [u])).rows[0].subcontractor_id;
        await t.query('UPDATE planned_shifts SET user_id = $2 WHERE id = $1', [p.id, u]);
        const sid = (await t.query(`INSERT INTO shifts(user_id, subcontractor_id, object_id, started_at, ended_at, planned_shift_id) VALUES ($1,$2,$3,$4,$5,$6) RETURNING id`,
          [u, sub, objects.logistik.id, s0, s1, p.id])).rows[0].id;
        for (const [type, at] of [['check_in', s0], ['check_out', s1]]) {
          const g = position(objects.logistik, false);
          await t.query(`INSERT INTO scans(shift_id, user_id, object_id, type, created_at, lat, lng, accuracy_m, distance_m, inside_geofence, user_agent)
            VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,TRUE,$10)`, [sid, u, objects.logistik.id, type, at, g.lat, g.lng, g.accuracy, Math.round(g.distance), UAS[i % UAS.length]]);
        }
        count++;
      }
    }
    // Kommende Veranstaltung: teilweise besetzt
    const evNext = await mkEvent('buero', 'Firmenjubiläum Neckarbogen (Abendveranstaltung)', dayStr(6), dayStr(6), 32, [
      ['Einlass & Gästeliste', 2, '17:00', '23:00'], ['Ordner Saal', 3, '18:00', '00:30'], ['Garderobe/Parkhaus', 1, '17:30', '23:30', 28], ['Einsatzleitung', 1, '16:30', '01:00', 38],
    ], { scope: 'Einlass mit Gästeliste, Saalordner, Parkhaus und Einsatzleitung beim 25-jährigen Firmenjubiläum.',
      instructions: 'Dresscode: schwarzer Anzug. Treffpunkt Haupteingang 30 Min. vor Beginn. Gästeliste liegt beim Empfang.', sign: true });
    {
      // Nur Personal einplanen, das zu der Zeit frei ist (inkl. 11 Std. Ruhezeit); einige Positionen bleiben offen
      const ps = (await t.query('SELECT id, starts_at, ends_at FROM planned_shifts WHERE order_id = $1 ORDER BY position_id, starts_at, id', [evNext])).rows;
      const pool = [U.schneider, U.hoffmann, U.becker, U.richter, U.koch, U.fischer, U.yilmaz];
      const leaveOpen = new Set([2, 4, 6]);
      for (const [i, p] of ps.entries()) {
        if (leaveOpen.has(i)) continue;
        for (const u of pool) {
          const busy = (await t.query(`SELECT 1 FROM planned_shifts WHERE user_id = $1
              AND starts_at < $3::timestamptz + interval '11 hours' AND ends_at > $2::timestamptz - interval '11 hours' LIMIT 1`, [u, p.starts_at, p.ends_at])).rows[0];
          if (!busy) { await t.query('UPDATE planned_shifts SET user_id = $2 WHERE id = $1', [p.id, u]); break; }
        }
      }
    }
    await t.query(`UPDATE customers SET invoice_mode = 'per_event' WHERE id = (SELECT customer_id FROM objects WHERE id = $1)`, [objects.logistik.id]);
    await t.query(`UPDATE customers SET invoice_mode = 'monthly' WHERE id = (SELECT customer_id FROM objects WHERE id = $1)`, [objects.lager.id]);

    // ---- GPS-Tracker ----
    {
      const mkDev = async (name, ident, user) => (await t.query(
        'INSERT INTO tracker_devices(name, identifier, token, user_id) VALUES ($1,$2,$3,$4) RETURNING id', [name, ident, config.randomToken(24), user])).rows[0].id;
      const d1 = await mkDev('Tracker 1 (GT06)', '864893030512001', U.yilmaz);
      const d2 = await mkDev('Tracker 2 (GT06)', '864893030512002', U.becker);
      await mkDev('Tracker 3 (Reserve, Büro)', '864893030512003', null);
      await t.query('UPDATE company SET tracker_webhook_token = $1 WHERE id = 1', [config.randomToken(32)]);
      // Rundgang um das Objekt (alle 5 Min. eine Position), nur während des laufenden Dienstes
      const track = async (dev, user, o, minutesBack, battery0) => {
        const sh = (await t.query('SELECT id, started_at FROM shifts WHERE user_id = $1 AND ended_at IS NULL', [user])).rows[0];
        if (!sh) return;
        const start = Math.max(new Date(sh.started_at).getTime() + 3 * MIN, now.getTime() - minutesBack * MIN);
        let i = 0;
        let last = null;
        for (let at = start; at <= now.getTime() - MIN; at += 5 * MIN, i++) {
          const ang = (i % 12) / 12 * 2 * Math.PI;
          const r = (o.radius || 150) * 0.55;
          const lat = o.lat + (r * Math.cos(ang)) / 111320 + ((i * 7919) % 11 - 5) * 0.000004;
          const lng = o.lng + (r * Math.sin(ang)) / (111320 * Math.cos(o.lat * Math.PI / 180)) + ((i * 104729) % 11 - 5) * 0.000004;
          const bat = Math.max(5, battery0 - i * 0.4);
          await t.query(`INSERT INTO tracker_positions(device_id, user_id, shift_id, recorded_at, received_at, lat, lng, accuracy_m, speed_kmh, battery)
            VALUES ($1,$2,$3,$4,$4,$5,$6,$7,$8,$9)`, [dev, user, sh.id, new Date(at), lat, lng, 6 + (i % 4), i % 3 ? 4.2 : 0, bat]);
          last = { at, bat };
        }
        if (last) await t.query('UPDATE tracker_devices SET last_seen_at = $2, last_battery = $3, last_in_shift = TRUE WHERE id = $1', [dev, new Date(last.at), last.bat]);
      };
      await track(d1, U.yilmaz, objects.lager, 135, 82);
      await track(d2, U.becker, objects.baustelle, 90, 41);
    }

    // Quittierter Notruf als Beispiel
    {
      const at = new Date(now.getTime() - 5 * 24 * HOUR - 3 * HOUR);
      const p = position(objects.logistik, false);
      await t.query(`INSERT INTO alerts(type, user_id, object_id, message, created_at, lat, lng, accuracy_m, acknowledged_at, acknowledged_by)
        VALUES ('sos',$1,$2,'NOTRUF ausgelöst (Probealarm laut Rückmeldung)',$3,$4,$5,$6,$7,$8)`,
        [U.richter, objects.logistik.id, at, p.lat, p.lng, p.accuracy, new Date(at.getTime() + 2 * MIN), admin]);
    }

    await t.query(`INSERT INTO audit_log(user_id, username, action, entity, details) VALUES ($1, 'admin', 'demo_seed', 'system', $2)`,
      [admin, JSON.stringify({ shifts: count })]);
    log(`Demo-Daten angelegt: ${count} Dienste.`);
  });
  // Rechnungsautomatik einmal laufen lassen: die vergangene Veranstaltung liegt danach als Entwurf zur Freigabe bereit
  await require('../services/invoicing').runPerEvent();
}

module.exports = { seed, resetAll };

if (require.main === module) {
  const { migrate } = require('./migrate');
  migrate()
    .then(() => seed())
    .then(() => db.pool.end())
    .catch((e) => { console.error(e); process.exit(1); });
}
