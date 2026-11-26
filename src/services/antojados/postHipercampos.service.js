'use strict';

const { getPool, sql } = require('../../db');
const catalogo = require('./hipercatalogo.service');

async function execute(name, inputs) {
  const request = getPool('antojados').request();
  for (const [key, type, value] of inputs) request.input(key, type, value);
  try {
    return await request.execute(`antojados_core.${name}`);
  } catch (error) {
    const status = { 51740: 403, 51742: 400, 51743: 400, 51744: 409, 51746: 409,
      51747: 409, 51748: 400, 51749: 400, 51750: 400, 51765: 400, 52382: 400, 52383: 409 }[error.number];
    const messages = { 51748: 'Indica una vigencia futura para el post de Arre.',
      51750: 'Agrega la fecha del evento antes de publicarlo.',
      52382: 'El badge debe tener entre 1 y 30 caracteres.',
      52383: 'Ese badge no está disponible para publicaciones comerciales.' };
    if (status) throw Object.assign(new Error(messages[error.number] || error.message), { status });
    throw error;
  }
}

const invalid = message => Object.assign(new Error(message), { status: 400 });
const valueColumn = {
  texto: 'valor_texto', texto_largo: 'valor_texto', accion: 'valor_texto',
  fecha: 'valor_fecha', fecha_hora: 'valor_fecha', decimal: 'valor_decimal', porcentaje: 'valor_decimal',
  moneda: 'valor_moneda', entero: 'valor_entero', booleano: 'valor_booleano',
};

function createService({ run = execute, engine = catalogo } = {}) {
  async function badges(actor, post) {
    const result = await run('usp_sponsor_badges_editor', [
      ['actor_user_id', sql.NVarChar(64), actor], ['post_id', sql.NVarChar(64), post],
    ]);
    if (!Array.isArray(result.recordset) || result.recordset.some(row => typeof row.badge !== 'string' || !row.badge.trim())) {
      throw new Error('Respuesta inválida al consultar badges.');
    }
    return { badges: result.recordset.map(row => row.badge) };
  }
  async function get(actor, post) {
    const result = await run('usp_post_hc_admin_get', [
      ['actor_user_id', sql.NVarChar(64), actor], ['post_id', sql.NVarChar(64), post],
    ]);
    if (!result.recordsets?.[0]?.[0] || !Array.isArray(result.recordsets[1])) {
      throw new Error('Respuesta inválida al consultar campos del post.');
    }
    return { post: result.recordsets[0][0], instancias: result.recordsets[1] };
  }

  async function save(actor, post, body) {
    if (!body || !Number.isSafeInteger(body.revision) || body.revision < 0 ||
        !Number.isInteger(body.version) || body.version < 1 || body.version > 2147483647 ||
        !Array.isArray(body.instancias) ||
        body.instancias.some(item => !item || typeof item !== 'object' || Array.isArray(item) ||
          typeof item.codigo !== 'string' || typeof item.label !== 'string' ||
          !item.label.trim() || item.label.length > 160 || !Object.hasOwn(item, 'valor'))) {
      throw invalid('El borrador de campos es inválido.');
    }
    await get(actor, post);
    const badgeCatalogEnabled = process.env.AMX_SPONSOR_BADGE_CATALOG_ENABLED === 'true';
    const instances = badgeCatalogEnabled ? body.instancias.map(item => item.codigo === 'badge' && typeof item.valor === 'string'
      ? { ...item, valor: item.valor.trim() || null } : item) : body.instancias;
    const definition = await engine.consultarVersion('post_sponsor', body.version);
    const validation = await engine.validarInstancias(body.version, instances, undefined, 'post_sponsor', { borrador: true });
    if (!validation.valido) throw Object.assign(invalid('Los campos del borrador son inválidos.'), { detalles: validation.errores });
    const byCode = new Map(definition.campos.map(field => [field.codigo, field]));
    const rows = instances.map(item => {
      const field = byCode.get(item.codigo);
      if (!field || !valueColumn[field.tipo]) throw invalid('El campo no pertenece al formato publicado.');
      if (field.tipo === 'accion' && item.valor !== null && item.valor !== 'whatsapp') {
        throw invalid('La acción no está disponible para este post.');
      }
      return {
        codigo: field.codigo, etiqueta: item.label, tipo: field.tipo,
        campo_id_uso: field.campo_id_uso, campo_id_version: field.campo_id_version,
        [valueColumn[field.tipo]]: item.valor,
      };
    });
    const result = await run(badgeCatalogEnabled
      ? 'usp_post_hc_admin_guardar_badges' : 'usp_post_hc_admin_guardar', [
      ['actor_user_id', sql.NVarChar(64), actor], ['post_id', sql.NVarChar(64), post],
      ['revision', sql.BigInt, body.revision], ['formato_id', sql.UniqueIdentifier, definition.formato.id],
      ['formato_version', sql.Int, body.version], ['instancias_json', sql.NVarChar(sql.MAX), JSON.stringify(rows)],
    ]);
    const revision = result.recordset?.[0]?.revision;
    if (revision == null || !Number.isSafeInteger(Number(revision))) throw new Error('Respuesta inválida al guardar el borrador.');
    return { revision: Number(revision) };
  }

  async function publish(actor, post, revision, validUntil) {
    if (!Number.isSafeInteger(revision) || revision < 0) throw invalid('La revisión del borrador es inválida.');
    const current = await get(actor, post);
    if (Number(current.post.revision) !== revision) {
      throw Object.assign(new Error('El borrador fue modificado por otra sesión.'), { status: 409 });
    }
    const version = current.post.hc_borrador_version;
    if (!Number.isInteger(version) || version < 1) {
      throw Object.assign(new Error('No hay un borrador de campos para publicar.'), { status: 409 });
    }
    const definition = await engine.consultarVersion('post_sponsor', version);
    if (String(current.post.hc_borrador_formato_id).toLowerCase() !== definition.formato.id.toLowerCase()) {
      throw Object.assign(new Error('La versión del borrador no coincide con el catálogo.'), { status: 409 });
    }
    const byCode = new Map(definition.campos.map(field => [field.codigo, field]));
    const instances = current.instancias.map(row => {
      const field = byCode.get(row.codigo);
      if (!field || field.tipo !== row.tipo ||
          String(field.campo_id_uso).toLowerCase() !== String(row.campo_id_uso).toLowerCase() ||
          String(field.campo_id_version).toLowerCase() !== String(row.campo_id_version).toLowerCase()) {
        throw Object.assign(new Error('Un campo del borrador no coincide con el catálogo.'), { status: 409 });
      }
      let value = row[valueColumn[field.tipo]];
      if (value != null && ['fecha', 'fecha_hora'].includes(field.tipo)) {
        if (!(value instanceof Date) || !Number.isFinite(value.getTime())) {
          throw new Error('La fecha almacenada en el borrador es inválida.');
        }
        value = value.toISOString().slice(0, field.tipo === 'fecha' ? 10 : 16);
      }
      if (field.tipo === 'entero' && value != null) value = Number(value);
      return { codigo: row.codigo, label: row.etiqueta, valor: value ?? null };
    });
    const validation = await engine.validarInstancias(version, instances);
    if (!validation.valido) throw Object.assign(invalid('Los campos no están listos para publicar.'), { detalles: validation.errores });
    const isDraft = current.post.status === 'draft';
    let expires = null;
    if (isDraft && current.post.channel === 'arre') {
      if (typeof validUntil !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(validUntil)) {
        throw invalid('Indica una fecha de vencimiento válida.');
      }
      expires = new Date(validUntil);
      if (!Number.isFinite(expires.getTime()) || expires.toISOString() !== validUntil || expires <= new Date()) {
        throw invalid('La fecha de vencimiento debe ser futura.');
      }
    }
    const inputs = [
      ['actor_user_id', sql.NVarChar(64), actor], ['post_id', sql.NVarChar(64), post],
      ['revision', sql.BigInt, revision],
    ];
    if (isDraft) inputs.push(['valid_until', sql.DateTime2(3), expires]);
    const result = await run(isDraft ? 'usp_sponsor_borrador_publicar' : 'usp_post_hc_admin_publicar', inputs);
    const next = result.recordset?.[0]?.revision;
    if (next == null || !Number.isSafeInteger(Number(next))) throw new Error('Respuesta inválida al publicar el post.');
    return { revision: Number(next) };
  }
  return { badges, get, save, publish };
}

module.exports = { ...createService(), createService };
