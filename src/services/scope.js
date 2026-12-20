'use strict';
/**
 * Sichtbarkeit je Rolle. Liefert SQL-Fragmente, die in WHERE-Klauseln
 * eingesetzt werden. Parameter werden an das übergebene Array angehängt.
 */

/** Objekte, die ein Subunternehmer sehen darf (direkt oder über Filiale). */
const SUB_OBJECTS_SQL = (p) => `(
  SELECT so.object_id FROM subcontractor_objects so WHERE so.subcontractor_id = ${p}
  UNION
  SELECT o2.id FROM objects o2 JOIN subcontractor_branches sb ON sb.branch_id = o2.branch_id WHERE sb.subcontractor_id = ${p}
)`;

/** Rollen mit Verwaltungszugang. */
const ADMIN_ROLES = ['superadmin', 'sub_admin', 'branch_admin'];

function objectScope(user, params, alias = 'o') {
  if (user.role === 'superadmin') return 'TRUE';
  if (user.role === 'branch_admin') {
    params.push(user.branch_id);
    return `${alias}.branch_id = $${params.length}`;
  }
  if (user.role === 'customer') {
    params.push(user.customer_id);
    return `${alias}.customer_id = $${params.length}`;
  }
  if (user.role === 'sub_admin' || (user.role === 'employee' && user.subcontractor_id)) {
    params.push(user.subcontractor_id);
    return `${alias}.id IN ${SUB_OBJECTS_SQL('$' + params.length)}`;
  }
  // Mitarbeiter der Hauptfirma: alle aktiven Objekte
  return 'TRUE';
}

/** Mitarbeiter (users), die ein Admin sehen darf. */
function userScope(user, params, alias = 'u') {
  if (user.role === 'superadmin') return 'TRUE';
  if (user.role === 'sub_admin') {
    params.push(user.subcontractor_id);
    return `${alias}.subcontractor_id = $${params.length}`;
  }
  if (user.role === 'branch_admin') {
    params.push(user.branch_id);
    return `(${alias}.branch_id = $${params.length} AND ${alias}.subcontractor_id IS NULL)`;
  }
  params.push(user.id);
  return `${alias}.id = $${params.length}`;
}

/**
 * Sichtbarkeit von Datensätzen mit user_id und object_id (Dienste, Warnungen).
 * Filialleiter sehen alles an Objekten ihrer Filiale und alles zu ihrem eigenen Personal.
 */
function recordScope(user, params, alias) {
  if (user.role === 'superadmin') return 'TRUE';
  if (user.role === 'branch_admin') {
    params.push(user.branch_id);
    const p = `$${params.length}`;
    return `(${alias}.object_id IN (SELECT id FROM objects WHERE branch_id = ${p})
      OR ${alias}.user_id IN (SELECT id FROM users WHERE branch_id = ${p} AND subcontractor_id IS NULL))`;
  }
  if (user.role === 'sub_admin') {
    params.push(user.subcontractor_id);
    return `${alias}.user_id IN (SELECT id FROM users WHERE subcontractor_id = $${params.length})`;
  }
  params.push(user.id);
  return `${alias}.user_id = $${params.length}`;
}

/** Darf der Admin diesen Mitarbeiter verwalten/einplanen (eigenes Personal)? */
function ownsUser(admin, u) {
  if (!u) return false;
  if (admin.role === 'superadmin') return true;
  if (admin.role === 'sub_admin') return u.subcontractor_id === admin.subcontractor_id;
  if (admin.role === 'branch_admin') return !u.subcontractor_id && u.branch_id === admin.branch_id;
  return false;
}

module.exports = { objectScope, userScope, recordScope, ownsUser, SUB_OBJECTS_SQL, ADMIN_ROLES };
