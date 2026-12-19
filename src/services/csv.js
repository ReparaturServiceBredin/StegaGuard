'use strict';
/** CSV (Semikolon, UTF-8 mit BOM) für Excel/DATEV-Import. */
function csv(rows, columns) {
  const esc = (val) => {
    if (val == null) return '';
    let s = String(val);
    // Schutz vor CSV-Formel-Injection in Excel
    if (/^[=+\-@\t\r]/.test(s) && !/^-?\d+([.,]\d+)?$/.test(s)) s = "'" + s;
    return /[";\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  const lines = [columns.map((c) => esc(c.header)).join(';')];
  for (const r of rows) lines.push(columns.map((c) => esc(r[c.key])).join(';'));
  return '\uFEFF' + lines.join('\r\n') + '\r\n';
}

module.exports = { csv };
