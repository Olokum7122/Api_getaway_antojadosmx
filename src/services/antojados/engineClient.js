'use strict';

/**
 * engineClient.js — Cliente HTTP para Media Engine V3
 *
 * ══════════════════════════════════════════════════════════════════════════════
 * DOMINIO:      Media Engine — Procesamiento de imágenes y videos
 * RESPONSABLE:  Comunicación HTTP con el servidor del Media Engine
 *
 * NO HACE:
 *   - No escribe en BD (lo hace el Media Engine internamente)
 *   - No procesa archivos (lo hace el Worker del Engine)
 *   - No sabe de posts ni sponsors (solo pasa parámetros)
 *
 * FLUJO:
 *   createMediaRequest()     → POST /api/media/requests
 *                              Crea intake (media_request) con estado 'received'
 *
 *   uploadOriginal()         → POST /api/media/:mediaId/original
 *                              Sube archivo binario → multipart/form-data
 *                              El Engine mueve a /media/{year}/{month}/{mediaId}/
 *
 *   getReadyPayload()        → GET /api/media/:mediaId/ready-payload
 *                              Devuelve { thumb_url, feed_url, full_url, ... }
 *                              null si no existe o no está ready
 *
 *   getMediaInfo()           → GET /api/media/:mediaId
 *                              Devuelve info completa del media request
 *
 * ENDPOINTS DEL ENGINE:
 *   POST   /api/media/requests
 *   POST   /api/media/:mediaId/original
 *   GET    /api/media/:mediaId/ready-payload
 *   GET    /api/media/:mediaId
 *   POST   /api/media/:mediaId/cancel
 *   POST   /api/media/:mediaId/rights-origin
 *
 * ENGINE CONFIG:
 *   ME_MEDIA_BASE_URL (default: https://media.antojadosmx.mx)
 *
 * MODELO DE DATOS: media-engine/docs/ (tablas me.media_request, me.media_original, me.media_variant)
 * ══════════════════════════════════════════════════════════════════════════════
 */

const ENGINE_BASE = process.env.ME_MEDIA_BASE_URL || 'https://media.antojadosmx.mx';

/**
 * Perfil de watermark que se declara en el alta.
 * `antojados_default` es el único perfil que resuelve a un bitmap local
 * (assets/watermark/bitmap.png); `sponsor_light` y `official_antojados` existen
 * en me.watermark_profile pero con logo_storage_path nulo, así que declararlos
 * hoy dejaría el variante sin marca.
 */
const WATERMARK_PROFILE_DEFAULT = process.env.ME_WATERMARK_PROFILE || 'antojados_default';

/**
 * Declaración de derechos de origen para contenido creado en Antojados.
 * Mapea 1:1 contra los CHECK de me.media_rights_origin (03_TABLES.sql:29-36).
 *
 * engineWatermarkPolicy se declara EXPLÍCITAMENTE porque rightsService del motor
 * envía 'skip' cuando no llega el valor, pisando la resolución por origin_type
 * que hace me.sp_media_rights_origin_upsert. Sin este campo, todo el contenido
 * de creadores queda registrado con política 'skip'.
 */
const RIGHTS_DEFAULT = {
  originType: 'created_in_antojados',
  originPlatform: 'antojados',
  ownershipType: 'creator_owned',
  rightsDeclaration: 'i_am_author',
  licenseScope: 'platform_public',
  rightsStatus: 'declared',
  licenseType: 'user_generated',
  allowPublicDisplay: true,
  allowDownload: false,
  allowShare: true,
  allowRemix: false,
  allowEngineWatermark: true,
  isDemoContent: false,
  originalWatermarkDetected: false,
  engineWatermarkPolicy: 'apply',
};

/**
 * Mapea mediaType de la app ('photo'|'video') al vocabulario del motor.
 * El motor solo admite image|video|audio (ck_me_request_media_type).
 */
function toEngineMediaType(appType) {
  if (appType === 'photo' || appType === 'image') return 'image';
  if (appType === 'video') return 'video';
  if (appType === 'audio') return 'audio';
  return 'image';
}

async function createMediaRequest({ sourceApp, sourceActorType, sourceActorId, targetContext, mediaType, externalContextId, clientReferenceId, publishGroupId, processingProfileCode, watermarkProfileCode }) {
  const url = `${ENGINE_BASE}/api/media/requests`;
  const body = {
    sourceApp: sourceApp || 'antojados',
    sourceActorType: sourceActorType || 'user',
    sourceActorId,
    targetContext: targetContext || 'post',
    mediaType: toEngineMediaType(mediaType),
    externalContextId: externalContextId || null,
    clientReferenceId: clientReferenceId || null,
    publishGroupId: publishGroupId || null,
    processingProfileCode: processingProfileCode || null,
    watermarkProfileCode: watermarkProfileCode || WATERMARK_PROFILE_DEFAULT,
  };

  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });

  if (!res.ok) {
    const errText = await res.text();
    throw new Error(`[engineClient] createMediaRequest failed (${res.status}): ${errText}`);
  }

  return res.json(); // { mediaId, status, mediaType, createdAt }
}

async function registerRightsOrigin(mediaId, rights = {}) {
  const url = `${ENGINE_BASE}/api/media/${mediaId}/rights-origin`;

  // Los undefined del llamador no deben borrar el default declarado.
  const incoming = Object.fromEntries(
    Object.entries(rights || {}).filter(([, value]) => value !== undefined),
  );
  const merged = { ...RIGHTS_DEFAULT, ...incoming };

  const body = {
    originType: merged.originType || 'unknown',
    originPlatform: merged.originPlatform || 'antojados',
    originUrl: merged.originUrl || null,
    originalAuthorName: merged.originalAuthorName || null,
    originalAuthorHandle: merged.originalAuthorHandle || null,
    originalWatermarkDetected: merged.originalWatermarkDetected === true,
    engineWatermarkPolicy: merged.engineWatermarkPolicy || 'apply',
    ownershipType: merged.ownershipType || 'unknown',
    employmentGenerated: merged.employmentGenerated === true,
    licenseScope: merged.licenseScope || 'platform_public',
    rightsDeclaration: merged.rightsDeclaration || 'i_am_author',
    rightsStatus: merged.rightsStatus || 'declared',
    licenseType: merged.licenseType || 'user_generated',
    isDemoContent: merged.isDemoContent === true,
    demoDisclaimer: merged.demoDisclaimer || null,
    allowPublicDisplay: merged.allowPublicDisplay !== false,
    allowDownload: merged.allowDownload === true,
    allowShare: merged.allowShare !== false,
    allowRemix: merged.allowRemix === true,
    allowEngineWatermark: merged.allowEngineWatermark !== false,
  };

  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });

  if (!res.ok) {
    const errText = await res.text();
    throw new Error(`[engineClient] registerRightsOrigin failed (${res.status}): ${errText}`);
  }

  return res.json(); // { mediaId, originType, rightsStatus, updatedAt }
}

async function uploadOriginal(mediaId, fileBuffer, fileName, mimeType) {
  const url = `${ENGINE_BASE}/api/media/${mediaId}/original`;

  // Node 24 tiene FormData nativo (sin import)
  const form = new FormData();
  const blob = new Blob([fileBuffer], { type: mimeType });
  form.append('file', blob, fileName);

  const res = await fetch(url, {
    method: 'POST',
    body: form,
  });

  if (!res.ok) {
    const errText = await res.text();
    throw new Error(`[engineClient] uploadOriginal failed (${res.status}): ${errText}`);
  }

  return res.json(); // { mediaId, status, originalUrl, sizeBytes, mimeType, sha256Hash }
}

async function getReadyPayload(mediaId) {
  const url = `${ENGINE_BASE}/api/media/${mediaId}/ready-payload`;

  const res = await fetch(url);
  if (!res.ok) {
    if (res.status === 404) return null;
    throw new Error(`[engineClient] getReadyPayload failed (${res.status})`);
  }

  return res.json();
}

async function getMediaInfo(mediaId) {
  const url = `${ENGINE_BASE}/api/media/${mediaId}`;

  const res = await fetch(url);
  if (!res.ok) {
    if (res.status === 404) return null;
    throw new Error(`[engineClient] getMediaInfo failed (${res.status})`);
  }

  return res.json();
}

async function cancelMediaRequest(mediaId, reason) {
  const res = await fetch(`${ENGINE_BASE}/api/media/${mediaId}/cancel`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ reason }),
  });
  if (!res.ok) throw new Error(`[engineClient] cancelMediaRequest failed (${res.status})`);
  return res.json();
}

module.exports = {
  createMediaRequest,
  registerRightsOrigin,
  uploadOriginal,
  getReadyPayload,
  getMediaInfo,
  cancelMediaRequest,
  toEngineMediaType,
  RIGHTS_DEFAULT,
  WATERMARK_PROFILE_DEFAULT,
};
