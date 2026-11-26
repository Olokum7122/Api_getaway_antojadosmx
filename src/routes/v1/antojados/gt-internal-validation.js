'use strict';

function requireRows(res, name, rows, fields, optional = false) {
  if (optional && (rows === undefined || rows === null)) return true;
  if (!Array.isArray(rows) || (!optional && rows.length === 0)) {
    res.status(400).json({ error: {
      code: 'VALIDATION_ERROR',
      message: optional ? `${name} debe ser un arreglo.` : `${name} debe incluir al menos un concepto.`,
    } });
    return false;
  }
  for (const [index, row] of rows.entries()) {
    if (!row || typeof row !== 'object' || Array.isArray(row)) {
      res.status(400).json({ error: { code: 'VALIDATION_ERROR', message: `${name}[${index}] debe ser un objeto.` } });
      return false;
    }
    for (const field of fields) {
      const value = row[field];
      if (value === undefined || value === null || typeof value === 'object' || typeof value === 'boolean' || String(value).trim() === '') {
        res.status(400).json({ error: { code: 'VALIDATION_ERROR', message: `${name}[${index}].${field} es requerido.` } });
        return false;
      }
    }
  }
  return true;
}

module.exports = { requireRows };
