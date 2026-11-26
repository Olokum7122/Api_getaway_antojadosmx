'use strict';

const { randomUUID } = require('node:crypto');
const { getPool, sql } = require('../../db');
const engineClient = require('./engineClient');

async function execute(name, inputs) {
  const request = getPool('antojados').request();
  for (const [key, type, value] of inputs) request.input(key, type, value);
  try {
    return await request.execute(`antojados_core.${name}`);
  } catch (error) {
    const status = { 51740: 403, 52402: 400, 52403: 409, 52404: 409 }[error.number];
    if (status) throw Object.assign(new Error(error.number === 52404
      ? 'La galería cambió en otra sesión. Vuelve a cargarla.' : error.message), { status });
    throw error;
  }
}

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const invalid = message => Object.assign(new Error(message), { status: 400 });
function safeUrl(value) {
  if (typeof value !== 'string' || value.length > 1000) return null;
  try {
    const url = new URL(value);
    if (url.username || url.password) return null;
    return url.protocol === 'https:' || (url.protocol === 'http:' &&
      ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)) ? value : null;
  } catch {
    return null;
  }
}

function createService({ run = execute, engine = engineClient } = {}) {
  async function get(actor, post) {
    const result = await run('usp_sponsor_gallery_get', [
      ['actor_user_id', sql.NVarChar(64), actor], ['post_id', sql.NVarChar(64), post],
    ]);
    const row = result.recordset?.[0];
    if (!row || typeof row.revision !== 'string' || !/^[0-9A-F]{64}$/.test(row.revision)) {
      throw new Error('Respuesta inválida al consultar la galería.');
    }
    let items;
    try { items = JSON.parse(row.items_json); } catch { throw new Error('Galería almacenada inválida.'); }
    if (!Array.isArray(items)) throw new Error('Galería almacenada inválida.');
    return { revision: row.revision, items, formato: row.formato, channel: row.channel, status: row.status };
  }

  async function createUpload(actor, post, body) {
    if (!body || !['photo', 'video'].includes(body.mediaType) || typeof body.groupId !== 'string' || !uuid.test(body.groupId)) {
      throw invalid('Los datos de la subida son inválidos.');
    }
    await get(actor, post);
    const request = await engine.createMediaRequest({
      sourceApp: 'antojados', sourceActorType: 'user', sourceActorId: actor, targetContext: 'post',
      mediaType: body.mediaType, externalContextId: post, publishGroupId: body.groupId,
      clientReferenceId: `${body.groupId}_${randomUUID()}`,
    });
    if (typeof request?.mediaId !== 'string' || !uuid.test(request.mediaId)) {
      throw new Error('Media Engine no devolvió un identificador de archivo válido.');
    }
    try {
      await run('usp_sponsor_gallery_register', [
        ['actor_user_id', sql.NVarChar(64), actor], ['post_id', sql.NVarChar(64), post],
        ['asset_id', sql.UniqueIdentifier, request.mediaId], ['media_type', sql.NVarChar(20), body.mediaType],
      ]);
    } catch (error) {
      try { await engine.cancelMediaRequest(request.mediaId, 'sponsor_gallery_registration_failed'); }
      catch (cancelError) { console.error('[sponsor-gallery] No se pudo cancelar la subida:', cancelError.message); }
      throw error;
    }
    return { assetId: request.mediaId };
  }

  async function set(actor, post, body) {
    if (!body || typeof body.revision !== 'string' || !/^[0-9A-F]{64}$/.test(body.revision) ||
      !Array.isArray(body.items) || !body.items.length ||
      body.items.some(item => !item || typeof item !== 'object' ||
        !((typeof item.mediaId === 'string' && item.mediaId.length > 0 && item.mediaId.length <= 64 && item.assetId === undefined) ||
          (typeof item.assetId === 'string' && uuid.test(item.assetId) &&
            ['photo', 'video'].includes(item.mediaType) && item.mediaId === undefined)))) {
      throw invalid('Selecciona al menos un archivo válido para la galería.');
    }
    await get(actor, post);
    const items = [];
    for (const item of body.items) {
      if (item.mediaId !== undefined) {
        items.push({ media_id: item.mediaId });
        continue;
      }
      const info = await engine.getMediaInfo(item.assetId);
      if (!info || info.source_actor_id !== actor || info.source_actor_type !== 'user' ||
        info.target_context !== 'post' || info.external_context_id !== post ||
        info.media_type !== (item.mediaType === 'photo' ? 'image' : 'video')) {
        throw Object.assign(new Error('El archivo no corresponde a este post o sesión.'), { status: 403 });
      }
      const result = await engine.getReadyPayload(item.assetId);
      const payload = result?.ready === true && result.payload;
      const primary = item.mediaType === 'video' ? payload?.video720Url || payload?.videoUrl : payload?.feedUrl || payload?.fullUrl;
      const mediaUrl = safeUrl(primary);
      if (!mediaUrl) throw Object.assign(new Error('El archivo aún no está listo.'), { status: 409 });
      items.push({
        asset_id: item.assetId, media_type: item.mediaType, media_url: mediaUrl,
        thumb_url: safeUrl(payload.thumbUrl || payload.videoPreviewUrl),
        feed_url: mediaUrl, full_url: safeUrl(item.mediaType === 'video' ? payload.video1080Url || primary : payload.fullUrl || primary) || mediaUrl,
      });
    }
    await run('usp_sponsor_gallery_set', [
      ['actor_user_id', sql.NVarChar(64), actor], ['post_id', sql.NVarChar(64), post],
      ['revision', sql.VarChar(64), body.revision], ['items_json', sql.NVarChar(sql.MAX), JSON.stringify(items)],
    ]);
    return get(actor, post);
  }
  return { get, createUpload, set };
}
module.exports = { ...createService(), createService };
