'use strict';

const { getPool, sql } = require('../../db');
const engineClient = require('./engineClient');

async function execute(name, inputs) {
  const request = getPool('antojados').request();
  for (const [key, type, value] of inputs) request.input(key, type, value);
  try {
    return await request.execute(`antojados_core.${name}`);
  } catch (error) {
    const status = { 51740: 403, 51743: 400, 51744: 409, 51745: 403 }[error.number];
    if (status) throw Object.assign(new Error(error.message), { status });
    throw error;
  }
}

function createService({ run = execute, engine = engineClient } = {}) {
  const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  async function get(actor, post) {
    const result = await run('usp_sponsor_logo_admin_get', [
      ['actor_user_id', sql.NVarChar(64), actor], ['post_id', sql.NVarChar(64), post],
    ]);
    const row = result.recordset?.[0];
    if (!row || !Number.isSafeInteger(Number(row.revision))) throw new Error('Respuesta inválida al consultar el logo.');
    return { logoUrl: row.logo_url || null, revision: Number(row.revision) };
  }

  async function createUpload(actor, post, body) {
    if (body?.rightsConfirmed !== true) {
      throw Object.assign(new Error('Confirma que tienes autorización para usar el logo.'), { status: 400 });
    }
    await get(actor, post);
    const request = await engine.createMediaRequest({
      sourceApp: 'antojados', sourceActorType: 'user', sourceActorId: actor,
      targetContext: 'sponsor_logo', mediaType: 'image', externalContextId: post,
    });
    if (typeof request?.mediaId !== 'string' || !uuid.test(request.mediaId)) {
      throw new Error('Media Engine no devolvió un identificador de archivo válido.');
    }
    try {
      await run('usp_sponsor_logo_upload_register', [
        ['actor_user_id', sql.NVarChar(64), actor], ['post_id', sql.NVarChar(64), post],
        ['asset_id', sql.UniqueIdentifier, request.mediaId],
      ]);
    } catch (error) {
      try {
        await engine.cancelMediaRequest(request.mediaId, 'sponsor_logo_registration_failed');
      } catch (cancelError) {
        console.error('[sponsor-logo] No se pudo cancelar la subida:', cancelError.message);
      }
      throw error;
    }
    return { assetId: request.mediaId };
  }

  async function set(actor, post, body) {
    if (!body || !Number.isSafeInteger(body.revision) || body.revision < 0 ||
      typeof body.assetId !== 'string' || !uuid.test(body.assetId)) {
      throw Object.assign(new Error('Los datos del logo son inválidos.'), { status: 400 });
    }
    await get(actor, post);
    const info = await engine.getMediaInfo(body.assetId);
    if (!info || info.source_actor_id !== actor || info.source_actor_type !== 'user' ||
      info.target_context !== 'sponsor_logo' || info.media_type !== 'image') {
      throw Object.assign(new Error('El archivo no corresponde a esta sesión o no es un logo.'), { status: 400 });
    }
    const result = await engine.getReadyPayload(body.assetId);
    const url = result?.ready === true && result.payload?.fullUrl;
    let parsed;
    try { parsed = new URL(url); } catch { parsed = null; }
    if (!parsed || (parsed.protocol !== 'https:' && !(parsed.protocol === 'http:' &&
      ['localhost', '127.0.0.1', '[::1]'].includes(parsed.hostname))) || parsed.username || parsed.password ||
      !parsed.pathname.toLowerCase().endsWith('.png') || url.length > 1000) {
      throw Object.assign(new Error('El logo no está listo o no tiene una variante válida.'), { status: 409 });
    }
    const saved = await run('usp_sponsor_logo_admin_set', [
      ['actor_user_id', sql.NVarChar(64), actor], ['post_id', sql.NVarChar(64), post],
      ['revision', sql.BigInt, body.revision], ['asset_id', sql.UniqueIdentifier, body.assetId],
      ['logo_url', sql.NVarChar(1000), url],
    ]);
    const revision = Number(saved.recordset?.[0]?.revision);
    if (!Number.isSafeInteger(revision) || revision < 1) throw new Error('Respuesta inválida al guardar el logo.');
    return { logoUrl: url, revision };
  }
  async function remove(actor, post, revision) {
    if (!Number.isSafeInteger(revision) || revision < 1) {
      throw Object.assign(new Error('La revisión del logo es inválida.'), { status: 400 });
    }
    const result = await run('usp_sponsor_logo_admin_remove', [
      ['actor_user_id', sql.NVarChar(64), actor], ['post_id', sql.NVarChar(64), post],
      ['revision', sql.BigInt, revision],
    ]);
    const next = Number(result.recordset?.[0]?.revision);
    if (!Number.isSafeInteger(next) || next !== revision + 1) throw new Error('Respuesta inválida al retirar el logo.');
    return { logoUrl: null, revision: next };
  }
  return { get, createUpload, set, remove };
}

module.exports = { ...createService(), createService };
