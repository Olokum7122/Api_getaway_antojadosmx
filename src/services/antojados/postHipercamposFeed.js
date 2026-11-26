'use strict';

const { getPool, sql } = require('./_shared');

const columns = {
  texto: 'valor_texto', texto_largo: 'valor_texto', accion: 'valor_texto',
  fecha: 'valor_fecha', fecha_hora: 'valor_fecha', decimal: 'valor_decimal', porcentaje: 'valor_decimal',
  moneda: 'valor_moneda', entero: 'valor_entero', booleano: 'valor_booleano', legacy_json: 'valor_json',
};

function mapDetails(json) {
  let rows;
  try { rows = JSON.parse(json); }
  catch { throw new Error('El detalle de campos publicado contiene JSON inválido.'); }
  if (!Array.isArray(rows)) throw new Error('El detalle de campos publicado es inválido.');
  const projection = Object.create(null);
  const details = rows.map(row => {
    const column = row && columns[row.tipo];
    if (!column || typeof row.codigo !== 'string' || typeof row.etiqueta !== 'string' || row[column] == null) {
      throw new Error('Un campo publicado es inválido.');
    }
    let value = row[column];
    if (row.tipo === 'fecha' || row.tipo === 'fecha_hora') {
      if (typeof value !== 'string' || value.length < (row.tipo === 'fecha' ? 10 : 16)) {
        throw new Error('Una fecha publicada es inválida.');
      }
      value = value.slice(0, row.tipo === 'fecha' ? 10 : 16);
    }
    if (!Object.hasOwn(projection, row.codigo)) projection[row.codigo] = value;
    return { codigo: row.codigo, label: row.etiqueta, tipo: row.tipo, valor: value };
  });
  return { campos_json: JSON.stringify(projection), campos_detalle: details };
}

async function attachPublishedDetails(rows) {
  if (!rows.length) return rows;
  const result = await getPool('antojados').request()
    .input('post_ids_json', sql.NVarChar(sql.MAX), JSON.stringify(rows.map(row => row.id)))
    .execute('antojados_core.usp_post_hc_feed_detalle');
  const details = new Map(result.recordset.map(row => [row.post_id, mapDetails(row.campos_detalle)]));
  return rows.map(row => details.has(row.id) ? { ...row, ...details.get(row.id) } : row);
}

module.exports = { attachPublishedDetails, mapDetails };
