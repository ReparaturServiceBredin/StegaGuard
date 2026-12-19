'use strict';
const { bad } = require('./errors');

function str(v, name, { required = false, max = 200, min = 0 } = {}) {
  if (v === undefined || v === null || String(v).trim() === '') {
    if (required) throw bad(`${name} ist erforderlich.`);
    return null;
  }
  const s = String(v).trim();
  if (s.length > max) throw bad(`${name} ist zu lang (max. ${max} Zeichen).`);
  if (s.length < min) throw bad(`${name} ist zu kurz (min. ${min} Zeichen).`);
  return s;
}

function int(v, name, { required = false, min = -Infinity, max = Infinity } = {}) {
  if (v === undefined || v === null || v === '') {
    if (required) throw bad(`${name} ist erforderlich.`);
    return null;
  }
  const n = Number(v);
  if (!Number.isInteger(n) || n < min || n > max) throw bad(`${name} muss eine ganze Zahl zwischen ${min} und ${max} sein.`);
  return n;
}

function num(v, name, { required = false, min = -Infinity, max = Infinity } = {}) {
  if (v === undefined || v === null || v === '') {
    if (required) throw bad(`${name} ist erforderlich.`);
    return null;
  }
  const n = Number(v);
  if (!Number.isFinite(n) || n < min || n > max) throw bad(`${name} ist ungültig.`);
  return n;
}

function bool(v, def = false) {
  if (v === undefined || v === null || v === '') return def;
  return v === true || v === 'true' || v === 1 || v === '1' || v === 'on';
}

function oneOf(v, name, values, { required = false } = {}) {
  if (v === undefined || v === null || v === '') {
    if (required) throw bad(`${name} ist erforderlich.`);
    return null;
  }
  if (!values.includes(v)) throw bad(`${name} ist ungültig.`);
  return v;
}

function date(v, name, { required = false } = {}) {
  if (v === undefined || v === null || v === '') {
    if (required) throw bad(`${name} ist erforderlich.`);
    return null;
  }
  const d = new Date(v);
  if (Number.isNaN(d.getTime())) throw bad(`${name} ist kein gültiges Datum.`);
  return d;
}

function intArray(v, name) {
  if (v === undefined || v === null) return [];
  if (!Array.isArray(v)) throw bad(`${name} muss eine Liste sein.`);
  return v.map((x) => int(x, name, { required: true, min: 1 }));
}

function password(v) {
  const s = str(v, 'Passwort', { required: true, max: 200 });
  if (s.length < 8) throw bad('Das Passwort muss mindestens 8 Zeichen lang sein.');
  return s;
}

function username(v) {
  const s = str(v, 'Benutzername', { required: true, max: 50, min: 3 });
  if (!/^[A-Za-z0-9._-]+$/.test(s)) throw bad('Benutzername darf nur Buchstaben, Ziffern, Punkt, Binde- und Unterstrich enthalten.');
  return s;
}

module.exports = { str, int, num, bool, oneOf, date, intArray, password, username };
