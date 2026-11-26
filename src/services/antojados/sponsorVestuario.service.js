'use strict';

const { getPool, sql } = require('../../db');
const geo = require('./geo.service');

async function execute(name, inputs) {
  const request = getPool('antojados').request();
  for (const [key, type, value] of inputs) request.input(key, type, value);
  try {
    return await request.execute(`antojados_core.${name}`);
  } catch (error) {
    const messages = {
      51740: [403, 'No tienes permiso para administrar este negocio.'],
      51743: [400, 'La configuración de Vestuario es inválida.'],
      51744: [409, 'La configuración cambió en otra sesión. Vuelve a cargarla.'],
      51765: [400, 'Captura el número de WhatsApp en Mi Chamba > Datos.'],
      52352: [400, 'Configura la ubicación del negocio antes de activar Maps.'],
      52353: [400, 'La ubicación es inválida.'],
      52354: [409, 'La relación entre la instancia y el negocio requiere revisión.'],
      52355: [409, 'La relación del negocio con su Place requiere revisión.'],
      52356: [400, 'Completa el nombre y giro en Mi Chamba > Datos.'],
    };
    const mapped = messages[error.number];
    if (mapped) throw Object.assign(new Error(mapped[1]), { status: mapped[0] });
    throw error;
  }
}

const keys = ['wa_producto', 'wa_servicio', 'wa_oferta', 'maps_producto', 'maps_servicio', 'maps_oferta'];
const invalid = message => Object.assign(new Error(message), { status: 400 });

function createService({ run = execute, resolveGeo = geo.resolveBarContext } = {}) {
  async function getInstanceLocation(actor, instance) {
    const result = await run('usp_sponsor_ubicacion_instancia_get', [
      ['actor_user_id', sql.NVarChar(64), actor], ['instance_id', sql.NVarChar(64), instance],
    ]);
    const row = result.recordset?.[0];
    if (!row) throw new Error('No se pudo consultar la ubicación del negocio.');
    if (row.place_id == null) return { place: null };
    if (typeof row.place_id !== 'string' || !Number.isFinite(row.lat) || !Number.isFinite(row.lng)) {
      throw new Error('La ubicación del negocio es inválida.');
    }
    return { place: { id: row.place_id, lat: row.lat, lng: row.lng } };
  }
  async function get(actor, post) {
    const result = await run('usp_sponsor_vestuario_get', [
      ['actor_user_id', sql.NVarChar(64), actor], ['post_id', sql.NVarChar(64), post],
    ]);
    const row = result.recordset?.[0];
    if (!row || !Number.isSafeInteger(Number(row.revision))) throw new Error('Respuesta inválida al consultar Vestuario.');
    return {
      revision: Number(row.revision), whatsapp: row.whatsapp_e164 || null,
      place: row.place_id && Number.isFinite(row.lat) && Number.isFinite(row.lng)
        ? { id: row.place_id, lat: row.lat, lng: row.lng } : null,
      flags: Object.fromEntries(keys.map(key => [key, Boolean(row[key])])),
    };
  }
  async function set(actor, post, body) {
    if (!body || !Number.isSafeInteger(body.revision) || body.revision < 0 ||
      !body.flags || keys.some(key => typeof body.flags[key] !== 'boolean')) {
      throw invalid('La configuración de Vestuario es inválida.');
    }
    const result = await run('usp_sponsor_vestuario_set', [
      ['actor_user_id', sql.NVarChar(64), actor], ['post_id', sql.NVarChar(64), post],
      ['revision', sql.BigInt, body.revision],
      ...keys.map(key => [key, sql.Bit, body.flags[key]]),
    ]);
    const revision = Number(result.recordset?.[0]?.revision);
    if (!Number.isSafeInteger(revision) || revision !== body.revision + 1) throw new Error('Respuesta inválida al guardar Vestuario.');
    return { revision };
  }
  function validateLocation(body) {
    if (!body || !Number.isFinite(body.lat) || !Number.isFinite(body.lng) ||
      Math.abs(body.lat) > 90 || Math.abs(body.lng) > 180 || (body.lat === 0 && body.lng === 0)) {
      throw invalid('La ubicación es inválida.');
    }
  }
  async function resolveLocation(body) {
    const resolved = await resolveGeo({ lat: body.lat, lng: body.lng });
    const context = resolved?.context;
    if (!context?.deviceResolved || !context.deviceInCoverage || !context.cityCode || !context.zoneCode) {
      throw invalid('No se pudo identificar la ciudad y zona de esta ubicación.');
    }
    return context;
  }
  async function saveLocation(actor, targetKey, target, body) {
    validateLocation(body);
    if (targetKey === 'post_id') await get(actor, target);
    else await getInstanceLocation(actor, target);
    const context = await resolveLocation(body);
    const result = await run(targetKey === 'post_id' ? 'usp_sponsor_ubicacion_guardar' : 'usp_sponsor_ubicacion_instancia_set', [
      ['actor_user_id', sql.NVarChar(64), actor], [targetKey, sql.NVarChar(64), target],
      ['lat', sql.Float, body.lat], ['lng', sql.Float, body.lng],
      ['city_code', sql.NVarChar(30), context.cityCode], ['zone_code', sql.NVarChar(30), context.zoneCode],
    ]);
    const id = result.recordset?.[0]?.place_id;
    if (typeof id !== 'string' || !id) throw new Error('No se pudo confirmar la ubicación.');
    return { id };
  }
  return {
    get, set, getInstanceLocation,
    setLocation: (actor, post, body) => saveLocation(actor, 'post_id', post, body),
    setInstanceLocation: (actor, instance, body) => saveLocation(actor, 'instance_id', instance, body),
  };
}

module.exports = { ...createService(), createService };
