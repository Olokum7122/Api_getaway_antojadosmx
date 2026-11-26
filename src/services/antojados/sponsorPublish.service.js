'use strict';

const { randomUUID } = require('node:crypto');
const { getPool, sql } = require('../../db');
const engineClient = require('./engineClient');
const { mapDetails } = require('./postHipercamposFeed');
const { mapWardrobe } = require('./sponsorVestuarioFeed');

async function execute(name, inputs, outputs = []) {
  const request = getPool('antojados').request();
  for (const [key, type, value] of inputs) request.input(key, type, value);
  for (const [key, type] of outputs) request.output(key, type);
  try {
    return await request.execute(`antojados_core.${name}`);
  } catch (error) {
    const status = { 52203: 400, 52204: 403, 52205: 409, 52206: 400, 52207: 400, 52208: 409, 52209: 403, 52210: 400 }[error.number];
    if (status) throw Object.assign(new Error(error.message), { status });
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
    if (url.protocol === 'https:' || (url.protocol === 'http:' &&
      ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname))) return value;
  } catch {
    return null;
  }
  return null;
}

function validateIdentity(sponsor, publishId) {
  if (typeof sponsor !== 'string' || !sponsor.trim() || sponsor.length > 64 ||
    typeof publishId !== 'string' || !uuid.test(publishId)) {
    throw invalid('Los datos de publicación son inválidos.');
  }
}

function createService({ run = execute, engine = engineClient } = {}) {
  async function checkAccess(actor, sponsor) {
    const result = await run('usp_publish_sponsor_access', [
      ['actor_user_id', sql.NVarChar(64), actor], ['sponsor_id', sql.NVarChar(64), sponsor],
    ], [['can', sql.Bit]]);
    if (result.output?.can !== true && result.output?.can !== 1) {
      throw Object.assign(new Error('No tienes permiso para publicar en este negocio.'), { status: 403 });
    }
  }

  async function createUpload(actor, body) {
    const { sponsorId, publishId, mediaType } = body || {};
    validateIdentity(sponsorId, publishId);
    if (!['photo', 'video'].includes(mediaType)) throw invalid('El tipo de medio es inválido.');
    await checkAccess(actor, sponsorId);
    const request = await engine.createMediaRequest({
      sourceApp: 'antojados', sourceActorType: 'user', sourceActorId: actor,
      targetContext: 'post', mediaType, publishGroupId: publishId,
      clientReferenceId: `${publishId}_${randomUUID()}`,
    });
    if (typeof request?.mediaId !== 'string' || !uuid.test(request.mediaId)) {
      throw new Error('Media Engine no devolvió un identificador de archivo válido.');
    }
    try {
      await run('usp_publish_sponsor_upload_register', [
        ['actor_user_id', sql.NVarChar(64), actor], ['sponsor_id', sql.NVarChar(64), sponsorId],
        ['publish_id', sql.UniqueIdentifier, publishId], ['asset_id', sql.UniqueIdentifier, request.mediaId],
        ['media_type', sql.NVarChar(20), mediaType],
      ]);
    } catch (error) {
      try {
        await engine.cancelMediaRequest(request.mediaId, 'sponsor_publish_registration_failed');
      } catch (cancelError) {
        console.error('[sponsor-publish] No se pudo cancelar la subida:', cancelError.message);
      }
      throw error;
    }
    return { assetId: request.mediaId };
  }

  async function createDraft(actor, body) {
    const { sponsorId, publishId, channel, portafolioId, detalleId, formato, parentPostId, assets } = body || {};
    validateIdentity(sponsorId, publishId);
    if (!['vas_ir', 'arre'].includes(channel) || !Array.isArray(assets) || !assets.length ||
      assets.some(item => !item || typeof item.assetId !== 'string' || !uuid.test(item.assetId) ||
        !['photo', 'video'].includes(item.mediaType)) ||
      new Set(assets.map(item => item.assetId.toLowerCase())).size !== assets.length ||
      (portafolioId != null && (!Number.isInteger(portafolioId) || portafolioId <= 0 || portafolioId > 2147483647)) ||
      (detalleId != null && (!Number.isInteger(detalleId) || detalleId <= 0 || detalleId > 2147483647)) ||
      (formato != null && (typeof formato !== 'string' || formato.length > 20)) ||
      (parentPostId != null && (typeof parentPostId !== 'string' || !parentPostId.trim() || parentPostId.length > 64))) {
      throw invalid('Los datos del borrador son inválidos.');
    }
    if ((formato === 'short' && (assets.length !== 1 || assets[0].mediaType !== 'video')) ||
      (formato === 'evento' && assets.some(item => item.mediaType !== 'photo'))) {
      throw invalid('Los medios no corresponden al formato del borrador.');
    }
    await checkAccess(actor, sponsorId);
    const previous = await run('usp_publish_sponsor_recuperar', [
      ['actor_user_id', sql.NVarChar(64), actor], ['sponsor_id', sql.NVarChar(64), sponsorId],
      ['publish_id', sql.UniqueIdentifier, publishId], ['channel', sql.NVarChar(30), channel],
      ['portafolio_id', sql.Int, portafolioId ?? null], ['detalle_id', sql.Int, detalleId ?? null],
      ['formato', sql.NVarChar(20), formato ?? (channel === 'arre' ? 'evento' : 'portafolio')],
      ['parent_post_id', sql.NVarChar(64), parentPostId ?? null],
      ['assets_json', sql.NVarChar(sql.MAX), JSON.stringify(assets)],
    ]);
    const existing = previous.recordset?.[0]?.biz_post_id;
    if (typeof existing === 'string' && existing) return { bizPostId: existing };
    if (!previous.recordset?.[0] || existing !== null) throw new Error('Respuesta inválida al recuperar el borrador.');
    const media = [];
    for (const item of assets) {
      const info = await engine.getMediaInfo(item.assetId);
      if (!info || info.source_actor_id !== actor || info.source_actor_type !== 'user' ||
        info.target_context !== 'post' || info.media_type !== (item.mediaType === 'photo' ? 'image' : 'video')) {
        throw Object.assign(new Error('El archivo no corresponde a esta sesión.'), { status: 403 });
      }
      const result = await engine.getReadyPayload(item.assetId);
      const payload = result?.ready === true && result.payload;
      const primary = item.mediaType === 'video' ? payload?.video720Url || payload?.videoUrl : payload?.feedUrl || payload?.fullUrl;
      const mediaUrl = safeUrl(primary);
      if (!mediaUrl || (media.length === 0 && mediaUrl.length > 500)) {
        throw Object.assign(new Error('El archivo no está listo o no tiene una variante válida.'), { status: 409 });
      }
      const thumbUrl = safeUrl(payload.thumbUrl || payload.videoPreviewUrl);
      const fullUrl = safeUrl(item.mediaType === 'video' ? payload.video1080Url || primary : payload.fullUrl || primary);
      media.push({ asset_id: item.assetId, media_type: item.mediaType, media_url: mediaUrl,
        thumb_url: thumbUrl, feed_url: mediaUrl, full_url: fullUrl || mediaUrl });
    }
    const result = await run('usp_publish_sponsor_borrador', [
      ['actor_user_id', sql.NVarChar(64), actor], ['sponsor_id', sql.NVarChar(64), sponsorId],
      ['publish_id', sql.UniqueIdentifier, publishId], ['channel', sql.NVarChar(30), channel],
      ['portafolio_id', sql.Int, portafolioId ?? null], ['detalle_id', sql.Int, detalleId ?? null],
      ['media_json', sql.NVarChar(sql.MAX), JSON.stringify(media)],
      ['formato', sql.NVarChar(20), formato ?? null], ['parent_post_id', sql.NVarChar(64), parentPostId ?? null],
    ]);
    const postId = result.recordset?.[0]?.biz_post_id;
    if (typeof postId !== 'string' || !postId) throw new Error('No se pudo confirmar el borrador.');
    return { bizPostId: postId };
  }

  async function listDrafts(actor, query) {
    const { sponsorId, channel } = query || {};
    const offset = query?.offset === undefined ? 0 : Number(query.offset);
    const limit = query?.limit === undefined ? 30 : Number(query.limit);
    if (typeof sponsorId !== 'string' || !sponsorId.trim() || sponsorId.length > 64 ||
      !['vas_ir', 'arre'].includes(channel) || !Number.isInteger(offset) || offset < 0 ||
      !Number.isInteger(limit) || limit < 1 || limit > 50) {
      throw invalid('La consulta de borradores es inválida.');
    }
    const result = await run('usp_publish_sponsor_borradores', [
      ['actor_user_id', sql.NVarChar(64), actor], ['sponsor_id', sql.NVarChar(64), sponsorId],
      ['channel', sql.NVarChar(30), channel], ['offset', sql.Int, offset], ['limit', sql.Int, limit],
    ]);
    const data = result.recordset.map(row => {
      let media;
      try { media = JSON.parse(row.media_json); }
      catch { throw new Error('La media del borrador es inválida.'); }
      if (!Array.isArray(media)) throw new Error('La media del borrador es inválida.');
      const { media_json, campos_detalle, brand_nombre, brand_giro, brand_descripcion, brand_logo_url, brand_whatsapp,
        wardrobe_revision, wardrobe_whatsapp, wardrobe_maps, wardrobe_lat, wardrobe_lng, ...post } = row;
      return {
        ...post, type: 'biz', media,
        brand: { nombre: brand_nombre, giro: brand_giro, descripcion: brand_descripcion,
          logoUrl: brand_logo_url || null,
          contacto: brand_whatsapp ? { whatsapp: brand_whatsapp, servicios: [] } : null,
          ...(process.env.AMX_SPONSOR_VESTUARIO_ENABLED === 'true' && wardrobe_revision != null
            ? { vestuario: mapWardrobe({ whatsapp: wardrobe_whatsapp, maps: wardrobe_maps, lat: wardrobe_lat, lng: wardrobe_lng }, row.id) } : {}) },
        ...(campos_detalle == null ? {} : mapDetails(campos_detalle)),
      };
    });
    return { data, offset, limit };
  }

  return { createUpload, createDraft, listDrafts };
}

module.exports = { ...createService(), createService };
