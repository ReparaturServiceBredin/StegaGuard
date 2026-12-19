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

function objectScope(user, params, alias = 'o') {
  if (user.role === 'superadmin') return 'TRUE';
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
  params.push(user.id);
  return `${alias}.id = $${params.length}`;
}

module.exports = { objectScope, userScope, SUB_OBJECTS_SQL };
