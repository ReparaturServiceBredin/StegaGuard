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
const { DEMO_PASSWORD } = require('./demo-logins');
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
  await t.query(`TRUNCATE audit_log, shift_corrections, alerts, scans, shifts, users,
    subcontractor_objects, subcontractor_branches, subcontractors, checkpoints, objects, branches, company
    RESTART IDENTITY CASCADE`);
}

async function seed({ log = console.log, now = new Date() } = {}) {
  const rand = rng(20261219);
  const pick = (arr) => arr[Math.floor(rand() * arr.length)];
  const hash = await bcrypt.hash(DEMO_PASSWORD, 10);

  await db.tx(async (t) => {
    await resetAll(t);
    const ins = async (sql, params) => (await t.query(sql, params)).rows[0];

    await t.query(
      `INSERT INTO company(id, name, address, retention_days, geofence_mode, max_shift_hours, control_grace_minutes, privacy_text)
       VALUES (1, $1, 'Musterstraße 1, 74072 Heilbronn', 90, 'flag', 12, 10, $2)`,
      [config.companyName + ' (Demo)', PRIVACY_TEXT]
    );

    // ---- Filialen ----
    const brHN = await ins(`INSERT INTO branches(name, address, phone) VALUES ('Filiale Heilbronn', 'Lise-Meitner-Straße 12, 74074 Heilbronn', '07131 000000') RETURNING id`);
    const brNSU = await ins(`INSERT INTO branches(name, address, phone) VALUES ('Filiale Neckarsulm', 'Binswanger Straße 8, 74172 Neckarsulm', '07132 000000') RETURNING id`);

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
        `INSERT INTO objects(branch_id, name, address, lat, lng, radius_m, control_interval_min, notes, qr_token)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING id`,
        [o.branch, o.name, o.address, o.lat, o.lng, o.radius, o.interval, o.notes, createToken('o')]
      );
      const cps = [];
      for (const cp of o.checkpoints) {
        cps.push((await ins('INSERT INTO checkpoints(object_id, name, qr_token) VALUES ($1,$2,$3) RETURNING id', [row.id, cp, createToken('c')])).id);
      }
      objects[o.key] = { ...o, id: row.id, cps };
    }

    // ---- Subunternehmer ----
    const subNW = await ins(`INSERT INTO subcontractors(name, contact_name, email, phone, address)
      VALUES ('Nordwacht Sicherheit GmbH', 'Peter Krüger', 'info@nordwacht.example', '07131 111111', 'Am Wollhaus 5, 74072 Heilbronn') RETURNING id`);
    const subNS = await ins(`INSERT INTO subcontractors(name, contact_name, email, phone, address)
      VALUES ('Neckar Security Service', 'Sandra Lehmann', 'kontakt@neckar-security.example', '07132 222222', 'Rathausstraße 2, 74172 Neckarsulm') RETURNING id`);
    await t.query('INSERT INTO subcontractor_branches(subcontractor_id, branch_id) VALUES ($1,$2)', [subNW.id, brHN.id]);
    await t.query('INSERT INTO subcontractor_objects(subcontractor_id, object_id) VALUES ($1,$2),($1,$3)', [subNS.id, objects.logistik.id, objects.baustelle.id]);

    // ---- Benutzer ----
    const privacyAt = new Date(now.getTime() - 30 * 24 * HOUR);
    const mkUser = async (username, name, role, sub, pno) =>
      (await ins(
        `INSERT INTO users(username, password_hash, display_name, role, subcontractor_id, personnel_no, privacy_accepted_at, privacy_version)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id`,
        [username, hash, name, role, sub, pno, role === 'employee' && username !== 'l.wagner' ? privacyAt : null, role === 'employee' && username !== 'l.wagner' ? 1 : null]
      )).id;
    const admin = await mkUser('admin', 'Inhaber (Demo)', 'superadmin', null, null);
    await mkUser('nordwacht', 'Peter Krüger', 'sub_admin', subNW.id, null);
    await mkUser('neckarsec', 'Sandra Lehmann', 'sub_admin', subNS.id, null);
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
    const addShift = async (userId, o, start, end, { outsideIn = false, missRate = 0.04, missAt = [], noCheckout = false } = {}) => {
      const sh = await ins(
        `INSERT INTO shifts(user_id, object_id, subcontractor_id, started_at, ended_at, control_interval_min, created_at)
         VALUES ($1,$2,$3,$4,$5,$6,$4) RETURNING id`,
        [userId, o.id, subOf[userId] || null, start, end, o.interval]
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
      { o: objects.lager, h: 18, dur: 12, staff: [U.yilmaz, U.koch, U.yilmaz, U.schneider] },
      { o: objects.buero, h: 17, dur: 6, staff: [U.fischer, U.hoffmann] },
      { o: objects.logistik, h: 20, dur: 10, staff: [U.wagner, U.richter] },
      { o: objects.baustelle, h: 19, dur: 10, staff: [U.becker, U.schneider], weekendDay: true },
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
        const start = new Date(d0.getTime() + h * HOUR + Math.round((rand() - 0.5) * 20) * MIN);
        let end = new Date(start.getTime() + dur * HOUR + Math.round((rand() - 0.3) * 25) * MIN);
        if (end.getTime() > now.getTime() - 30 * MIN) continue;
        if (liveStart[userId] && end.getTime() > liveStart[userId] - 30 * MIN) continue;
        // Ein vergessener Check-out, nachträglich vom Admin korrigiert
        if (!correctedDone && day === 6 && p.o.key === 'buero') {
          correctedDone = true;
          const realEnd = end;
          const sid = await addShift(userId, p.o, start, realEnd, { missRate: 0, noCheckout: true });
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
        await addShift(userId, p.o, start, end, { outsideIn: rand() < 0.06 });
        count++;
      }
    }

    for (const l of live) {
      const sid = await addShift(l.user, l.o, l.start, null, l.opts);
      if (now - l.start > 12 * HOUR) {
        await addAlert('missing_checkout', { shiftId: sid, userId: l.user, o: l.o, at: new Date(l.start.getTime() + 12 * HOUR),
          message: 'Kein Check-out nach 12 Stunden' });
        await t.query('UPDATE shifts SET overdue_notified = TRUE WHERE id = $1', [sid]);
      }
      count++;
    }

    await t.query(`INSERT INTO audit_log(user_id, username, action, entity, details) VALUES ($1, 'admin', 'demo_seed', 'system', $2)`,
      [admin, JSON.stringify({ shifts: count })]);
    log(`Demo-Daten angelegt: ${count} Dienste.`);
  });
}

module.exports = { seed, resetAll };

if (require.main === module) {
  const { migrate } = require('./migrate');
  migrate()
    .then(() => seed())
    .then(() => db.pool.end())
    .catch((e) => { console.error(e); process.exit(1); });
}
