'use strict';

/**
 * Brand / SubBrand del sponsor (vestuario GEO). Capa delgada: la validación
 * y el upsert viven en antojados_core.usp_sponsor_brand_* (SQL 42/43).
 */
const { getPool, sql } = require('./_shared');
const { resolveSponsorContext } = require('./tiles.service');

// Errores de negocio del SP (THROW 51420-51428) → 400
const BUSINESS_ERRORS = new Set([51420, 51421, 51422, 51423, 51424, 51425, 51426, 51427, 51428]);

function mapBrand(row) {
  if (!row) return { instanceId: null, brand: null, giroId: null, giro: null, descripcion: null };
  return {
    instanceId: row.instance_id,
    brand: row.brand ?? null,
    giroId: row.giro_id ?? null,
    giro: row.giro ?? null,
    clasificacionId: row.clasificacion_id ?? null,
    clasificacion: row.clasificacion ?? null,
    whatsapp: row.whatsapp_e164 ?? null,
    servicios: row.servicios ? String(row.servicios).split(',').filter(Boolean) : [],
    descripcion: row.descripcion ?? null,
    updatedAt: row.updated_at ?? null,
  };
}

async function listGiros() {
  const result = await getPool('antojados').request().execute('antojados_core.usp_giro_list');
  return result.recordset.map(r => ({ id: r.giro_id, etiqueta: r.etiqueta }));
}

// Catálogo de la plataforma. Con soloFiltro (selector del feed) se omiten las internas;
// con contexto de sponsor se incluye la propia si ya la tiene asignada.
async function listClasificaciones(context, { soloFiltro = false } = {}) {
  const req = getPool('antojados').request().input('solo_filtro', sql.Bit, soloFiltro ? 1 : 0);
  if (!soloFiltro && context && (context.actorId || context.instanceId)) {
    const ctx = await resolveSponsorContext(context);
    req.input('instance_id', sql.NVarChar(128), ctx.instance_id);
  }
  const result = await req.execute('antojados_core.usp_clasificacion_list');
  return result.recordset.map(r => ({ id: r.clasificacion_id, etiqueta: r.etiqueta, grupo: r.grupo }));
}

async function getMyBrand(context) {
  const ctx = await resolveSponsorContext(context);
  const result = await getPool('antojados').request()
    .input('instance_id', sql.NVarChar(128), ctx.instance_id)
    .execute('antojados_core.usp_sponsor_brand_get');
  return mapBrand(result.recordset[0]);
}

async function saveMyBrand(context, body = {}) {
  const ctx = await resolveSponsorContext(context);
  const giroId = body.giroId ?? body.giro_id;
  const req = getPool('antojados').request()
    .input('instance_id', sql.NVarChar(128), ctx.instance_id)
    .input('user_id', sql.NVarChar(128), context.actorId || ctx.cuenta_id || null)
    .input('brand', sql.NVarChar(120), body.brand ?? null)
    .input('giro_id', sql.Int, giroId == null || giroId === '' ? null : Number(giroId))
    .input('giro_otro', sql.NVarChar(40), body.giroOtro ?? body.giro_otro ?? null)
    .input('descripcion', sql.NVarChar(500), body.descripcion ?? null)
    .input('clasificacion_id', sql.Int, body.clasificacionId == null || body.clasificacionId === '' ? null : Number(body.clasificacionId));
  if (Object.prototype.hasOwnProperty.call(body, 'whatsapp')) {
    req.input('whatsapp', sql.NVarChar(30), body.whatsapp == null ? '' : String(body.whatsapp)).input('whatsapp_set', sql.Bit, 1);
  }
  if (Array.isArray(body.servicios)) {
    req.input('servicios_json', sql.NVarChar(sql.MAX), JSON.stringify(body.servicios.map(String)));
  }
  try {
    const result = await req.execute('antojados_core.usp_sponsor_brand_save');
    return mapBrand(result.recordset[0]);
  } catch (err) {
    if (BUSINESS_ERRORS.has(err.number)) {
      throw Object.assign(new Error(err.message), { status: 400, code: 'SPONSOR_BRAND_INVALID' });
    }
    throw err;
  }
}

module.exports = { listGiros, listClasificaciones, getMyBrand, saveMyBrand, mapBrand };
