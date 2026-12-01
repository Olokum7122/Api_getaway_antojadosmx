'use strict';

/**
 * feedService.js — Servicio de feed unificado para AntojadosMX
 *
 * ══════════════════════════════════════════════════════════════════════════════
 * DOMINIO:      AntojadosMX — API Gateway (Server-side)
 * RESPONSABLE:  Servir el feed unificado vía SP feed_get_feed.
 *               Reemplazó queries directas por EXEC SP (ver 7.2.6-D).
 *
 * PROHIBICIONES (7.2.6 §I.6):
 *   ❌ Consultar SQL directo — toda consulta de feed debe pasar por
 *      antojados_core.feed_get_feed SP.
 *
 * CAMBIOS v3:
 *   - Migrado a antojados_core.feed_get_feed SP (sp_feed_get_feed.sql)
 *   - Eliminadas queries directas a biz_posts/soc_posts
 *   - Eliminado authorJoin/authorSelect (lo maneja el SP)
 *   - Eliminado bizExtra (lo maneja el SP)
 *
 * REFERENCIAS:
 *   - antojadosmx/sql/antojados-core/sp_feed_get_feed.sql
 * Referencia vigente: Antojados/docs/APPS_ANTOJADOS_V2/03b_FEED_SYSTEM.md.
 * ══════════════════════════════════════════════════════════════════════════════
 */

const { getPool, sql } = require('./_shared');
const { attachPublishedDetails } = require('./postHipercamposFeed');
const { mapWardrobe } = require('./sponsorVestuarioFeed');

const FEED_SCOPE_MAP = Object.freeze({
  'vas_ir':   { table: 'biz_posts',  channels: ['vas_ir'], type: 'biz' },
  'arre':     { table: 'biz_posts',  channels: ['arre'], type: 'biz' },
  'pachanga': { table: 'soc_posts',  channels: ['pachanga', 'neta', 'desma'], type: 'soc' },
  'barrio':   { table: 'soc_posts',  channels: ['barrio'], type: 'soc' },
  'que_pex':  { table: 'soc_posts',  channels: ['que_pex'], type: 'soc' },
  'desma':    { table: 'soc_posts',  channels: ['desma'], type: 'soc' },
});

const FEED_SCOPES = Object.keys(FEED_SCOPE_MAP);
const SCOPE_LEVEL_SKIP_GEO = Object.freeze(new Set(['mexico', 'global']));
const DEFAULT_LIMIT = 20;
const MAX_LIMIT = 50;

async function getFeed({
  feed_scope,
  city_code,
  zone_code,
  scope_level,
  cursor,
  limit,
  popular,
  userId,
  user_id,
  owner_id,
  sponsor_id,
  biz_post_id,
  feed_type,
  clasificacion_id,
  portafolio_id,
  evento_id,
  post_channel,
  interes_id,
  clase_id,
  capas = false,
} = {}) {
  _validateFeedScope(feed_scope);

  const scopeConfig = FEED_SCOPE_MAP[feed_scope];
  const type = scopeConfig.type;
  const channels = scopeConfig.channels;
  const limitNum = Math.min(Math.max(1, limit || DEFAULT_LIMIT), MAX_LIMIT);
  const takeExtra = limitNum + 1;

  // Usar el primer canal para el SP (el SP maneja internamente channel IN para pachanga)
  const channel = channels[0];

  const cursorObj = _decodeCursor(cursor);
  if (evento_id && cursor && (!cursorObj || ![0, 1, 2].includes(cursorObj.event_group))) {
    throw Object.assign(new Error('Cursor de evento inválido'), { status: 400 });
  }
  const normalizedCityCode = scope_level === 'ciudad' ? await _resolveCityCode(city_code) : city_code;
  const normalizedZoneCode = scope_level === 'zona' ? await _resolveZoneCode(zone_code) : zone_code;
  const ownerId = owner_id || sponsor_id || user_id;

  const rows = scope_level === 'zona' && normalizedZoneCode
    ? await _fetchZoneFeedRows({ channel, takeExtra, zone_code: normalizedZoneCode, cursorObj, userId, ownerId, biz_post_id, popular, clasificacion_id, portafolio_id, evento_id, post_channel, interes_id, clase_id, capas })
    : await _fetchFeedRows({ channel, takeExtra, scope_level: scope_level || 'mexico', city_code: normalizedCityCode, zone_code: normalizedZoneCode, cursorObj, userId, ownerId, biz_post_id, popular, clasificacion_id, portafolio_id, evento_id, post_channel, interes_id, clase_id, capas });

  const hasMore = rows.length > limitNum;
  let data = hasMore ? rows.slice(0, limitNum) : rows;
  if (process.env.AMX_POST_HIPERCAMPOS_ENABLED === 'true') data = await attachPublishedDetails(data);

  // Que Pex recibe de Antojados SÓLO la referencia de origen y la media del
  // motor. El documento editorial no se resuelve aquí ni se fusiona en la
  // respuesta: el host pide su card a GET /editorial/publicaciones/:id/card.

  const nextCursor = data.length > 0
    ? _encodeCursor({
        created_at: data[data.length - 1].created_at,
        post_id: data[data.length - 1].id,
        score: popular ? (data[data.length - 1].rank_score ?? data[data.length - 1].hot_score) : null,
        event_group: evento_id ? data[data.length - 1].event_group : null,
      })
    : null;

  const geoFilterApplied = !!(normalizedCityCode || normalizedZoneCode);

  return {
    data,
    cursor: {
      next: nextCursor,
      prev: cursor || null,
    },
    meta: {
      scope_level: scope_level || 'ciudad',
      city_code: normalizedCityCode || null,
      zone_code: normalizedZoneCode || null,
      feed_scope,
      has_more: hasMore,
      geo_filter_applied: geoFilterApplied,
    },
  };
}

async function _fetchZoneFeedRows({ channel, takeExtra, zone_code, cursorObj, userId, ownerId, biz_post_id, popular, clasificacion_id, portafolio_id, evento_id, post_channel, interes_id, clase_id, capas }) {  const cityCodes = await _listCityCodesForZone(zone_code);
  if (!cityCodes.length) {
    return _fetchFeedRows({ channel, takeExtra, scope_level: 'zona', zone_code, cursorObj, userId, ownerId, biz_post_id, popular, clasificacion_id, portafolio_id, evento_id, post_channel, interes_id, clase_id, capas });
  }

  const rowsByCity = await Promise.all(cityCodes.map((city_code) => _fetchFeedRows({
    channel,
    takeExtra,
    scope_level: 'ciudad',
    city_code,
    zone_code: null,
    cursorObj,
    userId,
    ownerId,
    biz_post_id,
    popular,
    clasificacion_id,
    portafolio_id,
    evento_id,
    post_channel,
    interes_id,
    clase_id,
    capas,
  })));

  const uniqueRows = new Map();
  for (const row of rowsByCity.flat()) {
    if (row?.id && !uniqueRows.has(row.id)) uniqueRows.set(row.id, row);
  }

  return Array.from(uniqueRows.values()).sort((left, right) => {
    if (evento_id && left.event_group !== right.event_group) return left.event_group - right.event_group;
    if (popular) {
      const scoreDiff = Number(right.rank_score ?? right.hot_score ?? 0) - Number(left.rank_score ?? left.hot_score ?? 0);
      if (scoreDiff) return scoreDiff;
    }
    const rightDate = right.created_at ? new Date(right.created_at).getTime() : 0;
    const leftDate = left.created_at ? new Date(left.created_at).getTime() : 0;
    if (rightDate !== leftDate) return rightDate - leftDate;
    return String(right.id || '').localeCompare(String(left.id || ''));
  }).slice(0, takeExtra);
}

async function _fetchFeedRows({ channel, takeExtra, scope_level, city_code, zone_code, cursorObj, userId, ownerId, biz_post_id, popular, clasificacion_id, portafolio_id, evento_id, post_channel, interes_id, clase_id, capas }) {
  const req = (await getPool('antojados')).request()
    .input('channel', sql.NVarChar(30), channel)
    .input('limit', sql.Int, takeExtra)
    .input('scope_level', sql.NVarChar(20), scope_level || 'mexico');

  if (city_code) req.input('city_code', sql.NVarChar(60), city_code);
  if (zone_code) req.input('zone_code', sql.NVarChar(60), zone_code);

  if (cursorObj) {
    req.input('cursor_created_at', sql.DateTime2(3), cursorObj.created_at);
    req.input('cursor_post_id', sql.NVarChar(64), cursorObj.post_id);
    if (popular && cursorObj.score != null) req.input('cursor_score', sql.Decimal(18, 8), cursorObj.score);
  }

  if (userId) req.input('user_id', sql.NVarChar(64), userId);
  if (ownerId) req.input('owner_id', sql.NVarChar(64), ownerId);
  if (biz_post_id) req.input('post_id', sql.NVarChar(64), biz_post_id);
  if (clasificacion_id) req.input('clasificacion_id', sql.Int, clasificacion_id);
  if (portafolio_id != null) req.input('portafolio_id', sql.Int, portafolio_id);
  if (post_channel != null) req.input('post_channel', sql.NVarChar(30), post_channel);
  if (interes_id != null) req.input('interes_id', sql.Int, interes_id);
  if (clase_id != null) req.input('clase_id', sql.Int, clase_id);
  if (evento_id) {
    req.input('evento_id', sql.NVarChar(64), evento_id);
    if (cursorObj) req.input('cursor_event_group', sql.Int, cursorObj.event_group);
  }
  if (popular) req.input('popular', sql.Bit, 1);
  if (popular && userId) req.input('personalize', sql.Bit, 1);

  const result = capas
    ? await req.execute('antojados_core.feed_get_feed_capas')
    : await req.execute('antojados_core.feed_get_feed');
  return result.recordset;
}

async function _listCityCodesForZone(zoneCode) {
  const normalized = String(zoneCode || '').trim();
  if (!normalized) return [];

  const result = await getPool('antojados').request()
    .input('zoneCode', sql.NVarChar(64), normalized)
    .query(`
      SELECT DISTINCT city_code
      FROM antojados_core.geo_scope_detection_map
      WHERE status = 'active'
        AND (zone_code = @zoneCode OR zone_scope_code = @zoneCode)
        AND city_code IS NOT NULL
      ORDER BY city_code ASC
    `);

  return result.recordset.map((row) => row.city_code).filter(Boolean);
}

async function _resolveCityCode(cityCode) {
  const normalized = String(cityCode || '').trim();
  if (!normalized) return null;

  const result = await getPool('antojados').request()
    .input('cityCode', sql.NVarChar(64), normalized)
    .query(`
      SELECT TOP 1 city_code
      FROM antojados_core.geo_scope_detection_map
      WHERE status = 'active'
        AND (city_code = @cityCode OR city_scope_code = @cityCode)
      ORDER BY priority DESC, updated_at DESC
    `);

  return result.recordset[0]?.city_code || normalized;
}

async function _resolveZoneCode(zoneCode) {
  const normalized = String(zoneCode || '').trim();
  if (!normalized) return null;

  const result = await getPool('antojados').request()
    .input('zoneCode', sql.NVarChar(64), normalized)
    .query(`
      SELECT TOP 1 zone_code
      FROM antojados_core.geo_scope_detection_map
      WHERE status = 'active'
        AND (zone_code = @zoneCode OR zone_scope_code = @zoneCode)
      ORDER BY priority DESC, updated_at DESC
    `);

  return result.recordset[0]?.zone_code || normalized;
}

async function getFeedWithMedia(params) {
  const feed = await getFeed(params);
  if (feed.data.length === 0) return _injectSponsoredTile(feed, params);

  const scopeConfig = FEED_SCOPE_MAP[params.feed_scope];
  const type = scopeConfig.type;
  const mediaTable = type === 'biz' ? 'biz_post_media' : 'soc_post_media';
  const postIdColumn = 'post_id';

  const pool = await getPool('antojados');
  const postIds = feed.data.map(p => p.id);

  if (postIds.length === 0) return feed;

  const mediaQuery = `
    SELECT m.media_id, m.media_type, m.media_url, m.sort_order,
           m.thumb_url, m.feed_url, m.full_url, m.asset_id,
           m.${postIdColumn} AS post_id
    FROM antojados_core.${mediaTable} m
    WHERE m.${postIdColumn} IN (${postIds.map((_, i) => `@id${i}`).join(',')})
    ORDER BY m.sort_order ASC
  `;

  const mediaReq = pool.request();
  postIds.forEach((id, i) => {
    mediaReq.input(`id${i}`, sql.NVarChar(64), id);
  });
  const mediaResult = await mediaReq.query(mediaQuery);
  const wardrobeByPost = new Map();
  if (type === 'biz' && process.env.AMX_SPONSOR_VESTUARIO_ENABLED === 'true') {
    const wardrobe = await pool.request()
      .input('post_ids_json', sql.NVarChar(sql.MAX), JSON.stringify(postIds))
      .execute('antojados_core.usp_sponsor_vestuario_feed');
    for (const row of wardrobe.recordset) {
      wardrobeByPost.set(row.post_id, mapWardrobe(row, row.post_id));
    }
  }

  const mediaByPost = {};
  for (const m of mediaResult.recordset) {
    if (!mediaByPost[m.post_id]) mediaByPost[m.post_id] = [];
    mediaByPost[m.post_id].push({
      media_id: m.media_id,
      media_type: m.media_type,
      media_url: m.media_url,
      sort_order: m.sort_order,
      thumb_url: m.thumb_url,
      feed_url: m.feed_url,
      full_url: m.full_url,
      asset_id: m.asset_id,
    });
  }

  feed.data = feed.data.map(post => {
    const enriched = { ...post, media: mediaByPost[post.id] || [] };

    if (post.type === 'soc') {
      enriched.author = {
        user_id: post.owner_id,
        display_name: post.author_display_name || null,
        avatar_url: post.author_avatar_url || null,
        username: post.author_username || null,
      };
      delete enriched.author_display_name;
      delete enriched.author_avatar_url;
      delete enriched.author_username;
    } else if (post.type === 'biz') {
      enriched.author = {
        user_id: null,
        display_name: post.author_business_name || null,
        avatar_url: null,
        username: null,
        business_name: post.author_business_name || null,
      };
      delete enriched.author_business_name;
    }

    // Brand/SubBrand vive en BD (no en el post): siempre presente, vacío si no capturado
    enriched.brand = {
      nombre: post.brand_nombre || null,
      giro: post.brand_giro || null,
      descripcion: post.brand_descripcion || null,
      clasificacion: post.brand_clasificacion || null,
      logoUrl: post.brand_logo_url || null,
    };
    if (wardrobeByPost.has(post.id)) enriched.brand.vestuario = wardrobeByPost.get(post.id);
    // El botón WhatsApp por post puede usar el número sin servicios de Contacto.
    const servicios = post.brand_servicios ? String(post.brand_servicios).split(',').filter(Boolean) : [];
    if (post.brand_whatsapp) {
      enriched.brand.contacto = { whatsapp: post.brand_whatsapp, servicios };
    }
    delete enriched.brand_clasificacion;
    delete enriched.brand_logo_url;
    delete enriched.brand_whatsapp;
    delete enriched.brand_servicios;
    delete enriched.brand_nombre;
    delete enriched.brand_giro;
    delete enriched.brand_descripcion;

    return enriched;
  });

  return _injectSponsoredTile(feed, params);
}

async function _injectSponsoredTile(feed, params) {
  try {
    // CONTRATO §10.6 — Los Tiles SOLO se montan en el canal Pachanga
    // (stage usuario de pachanga): galería y carrusel de stage post.
    // PROHIBIDO inyectar en Barrio, Vas Ir, Arre, Que Pex o Desma.
    const allowedScopes = new Set(['pachanga']);
    if (!allowedScopes.has(String(params.feed_scope || '').toLowerCase())) {
      return feed;
    }

    const tilesService = require('./tiles.service');
    const placementCode = params.biz_post_id ? 'POST_MEDIA_CAROUSEL_BOX' : 'GALLERY_MEDIA_BOX';
    const selected = await tilesService.selectForPlacement({
      placementCode,
      viewerKey: params.user_id || params.userId || null,
      feedScope: params.feed_scope,
      cityCode: params.city_code,
      contextPostId: params.biz_post_id || null,
    });
    if (!selected) return feed;
    const synthetic = {
      id: `tile:${selected.deliveryToken}`,
      type: 'tile',
      channel: params.feed_scope,
      owner_id: null,
      media_url: selected.mediaUrl,
      media_type: 'image',
      created_at: new Date().toISOString(),
      sponsored_tile: selected,
      views_count: 0, likes_count: 0, comments_count: 0, shares_count: 0, engagement_score: 0,
    };
    if (placementCode === 'POST_MEDIA_CAROUSEL_BOX' && feed.data[0]) {
      feed.data[0].sponsored_media_box = selected;
    } else {
      feed.data.splice(Math.min(2, feed.data.length), 0, synthetic);
    }
    feed.meta = { ...feed.meta, sponsored_delivery: true };
  } catch (error) {
    // La publicidad es periférica: un fallo nunca debe bloquear el feed orgánico.
    console.error('[feedService] sponsored tile selection:', error.message);
  }
  return feed;
}

function _validateFeedScope(feed_scope) {
  if (!feed_scope || !FEED_SCOPE_MAP[feed_scope]) {
    const valid = FEED_SCOPES.join(', ');
    throw new Error(`feedService: feed_scope '${feed_scope}' no valido. Valores: ${valid}`);
  }
}

function _decodeCursor(cursor) {
  if (!cursor || cursor === 'null') return null;
  try {
    const json = Buffer.from(cursor, 'base64').toString('utf-8');
    const parsed = JSON.parse(json);
    if (parsed.created_at && parsed.post_id) {
      return {
        created_at: new Date(parsed.created_at),
        post_id: String(parsed.post_id),
        score: parsed.score != null && Number.isFinite(Number(parsed.score)) ? Number(parsed.score) : null,
        event_group: Number.isInteger(parsed.event_group) ? parsed.event_group : null,
      };
    }
    return null;
  } catch {
    return null;
  }
}

function _encodeCursor({ created_at, post_id, score, event_group }) {
  if (!created_at || !post_id) return null;
  const dateStr = created_at instanceof Date ? created_at.toISOString() : String(created_at);
  const json = JSON.stringify({ created_at: dateStr, post_id: String(post_id), ...(score != null ? { score: Number(score) } : {}), ...(event_group != null ? { event_group } : {}) });
  return Buffer.from(json, 'utf-8').toString('base64');
}

module.exports = {
  getFeed,
  getFeedWithMedia,
  FEED_SCOPE_MAP,
  FEED_SCOPES,
};
