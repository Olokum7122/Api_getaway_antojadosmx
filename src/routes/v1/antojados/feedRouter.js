'use strict';

/**
 * feedRouter.js — Rutas de Feed para AntojadosMX
 *
 * ══════════════════════════════════════════════════════════════════════════════
 * DOMINIO:      AntojadosMX — Feed de contenido (biz_posts + soc_posts)
 * RESPONSABLE:  Exponer los endpoints de feed que consumen feedService.js
 *
 * NO HACE:
 *   - No contiene lógica de negocio (delegada a feedService.js)
 *   - No escribe en BD (solo lectura)
 *
 * ENDPOINTS:
 *   GET /api/v1/antojados/feed                    → Feed unificado (multi-canal)
 *   GET /api/v1/antojados/biz/feed                 → Feed negocios (vas_ir)
 *   GET /api/v1/antojados/biz/feed/arre            → Feed eventos (arre)
 *   GET /api/v1/antojados/posts/feed/pachanga      → Feed social pachanga/neta
 *   GET /api/v1/antojados/posts/feed/barrio        → Feed social barrio
 *   GET /api/v1/antojados/posts/feed/que-pex       → Feed que_pex (Explorer)
 *   GET /api/v1/antojados/posts/feed/desma         → Feed shorts (desma)
 *
 * PARÁMETROS COMUNES (query string):
 *   city_code   — Código de ciudad (MTY, CDMX, etc.)
 *   scope_level — 'ciudad' | 'zona' | 'mexico' | 'global'
 *   cursor      — Cursor base64 para paginación
 *   limit       — Posts por página (default 20, max 50)
 *   popular     — 'true' para ordenar por engagement en vez de fecha
 *
 * REFERENCIAS:
 *   - feedService.js → getFeed() / getFeedWithMedia()
 * Referencia vigente: Antojados/docs/APPS_ANTOJADOS_V2/03b_FEED_SYSTEM.md.
 * ══════════════════════════════════════════════════════════════════════════════
 */

const { Router } = require('express');
const feedService = require('../../../services/antojados/feedService');
const { getPool, sql } = require('../../../services/antojados/_shared');

const router = Router();

// ─── Helpers ──────────────────────────────────────────────────────────────

/**
 * Normaliza el valor booleano de popular=true/false desde query string.
 */
function _parsePopular(val) {
  if (!val) return false;
  return val === 'true' || val === '1' || val === 'yes';
}

/**
 * Extrae parámetros comunes de feed del query string.
 * Incluye user_id y biz_post_id para filtros específicos.
 */
function _parseFeedParams(query, feedScope) {
  const ownerId = query.owner_id || query.sponsor_id || query.user_id || null;
  for (const key of ['interes_id', 'clase_id', 'portafolio_id']) {
    if (query[key] !== undefined && (typeof query[key] !== 'string' || !/^[1-9]\d*$/.test(query[key]) || Number(query[key]) > 2147483647)) {
      throw Object.assign(new Error(`${key} inválido`), { status: 400 });
    }
  }
  if (query.interes_id && query.clase_id) throw Object.assign(new Error('Elige interés o clase, no ambos'), { status: 400 });
  if (query.capas !== undefined && !['1', 'true', '0', 'false'].includes(query.capas))
    throw Object.assign(new Error('capas inválido'), { status: 400 });
  if ((query.portafolio_id && !['vas_ir', 'arre'].includes(feedScope))
    || (query.evento_id !== undefined && (typeof query.evento_id !== 'string' || !query.evento_id.trim() || query.evento_id.length > 64 || feedScope !== 'arre' || query.portafolio_id || _parsePopular(query.popular)))
    || (query.post_channel !== undefined && !(
      (feedScope === 'pachanga' && ['pachanga', 'neta', 'desma'].includes(query.post_channel))
      || (feedScope === 'barrio' && ['barrio', 'desma'].includes(query.post_channel))
    ))
    || ((query.interes_id || query.clase_id) && !['pachanga', 'barrio'].includes(feedScope)))
    throw Object.assign(new Error('Filtros incompatibles con el feed'), { status: 400 });
  return {
    city_code: query.city_code || null,
    zone_code: query.zone_code || null,
    scope_level: query.scope_level || 'ciudad',
    cursor: query.cursor || null,
    limit: parseInt(query.limit, 10) || 20,
    popular: _parsePopular(query.popular),
    // viewer_id = quien mira el feed (preferencias / has_liked); no filtra por autor.
    userId: query.viewer_id || query.user_id || null,
    user_id: query.user_id || null,
    owner_id: ownerId,
    sponsor_id: query.sponsor_id || null,
    biz_post_id: query.biz_post_id || null,
    feed_type: query.feed_type || null,
    clasificacion_id: Number.parseInt(query.clasificacion_id, 10) || null,
    interes_id: query.interes_id === undefined ? null : Number(query.interes_id),
    clase_id: query.clase_id === undefined ? null : Number(query.clase_id),
    portafolio_id: query.portafolio_id === undefined ? null : Number(query.portafolio_id),
    evento_id: query.evento_id || null,
    post_channel: query.post_channel || null,
    capas: ['1', 'true'].includes(query.capas) || !!(query.portafolio_id || query.evento_id || query.post_channel || query.interes_id || query.clase_id),
  };
}

/**
 * Handler genérico para todas las rutas de feed.
 * Pasa todos los parámetros comunes + user_id + biz_post_id.
 */
function _feedHandler(feedScope) {
  return async (req, res) => {
    try {
      const params = {
        feed_scope: feedScope,
        ..._parseFeedParams(req.query, feedScope),
      };
      const result = await feedService.getFeedWithMedia(params);
      res.json(result);
    } catch (err) {
      console.error(`[feedRouter] Error en feed ${feedScope}:`, err.message);
      res.status(err.status || 500).json({
        error: 'Error al obtener feed',
        detail: err.message,
        feed_scope: feedScope,
      });
    }
  };
}

// ═══════════════════════════════════════════════════════════════════════════
//  ENDPOINTS
// ═══════════════════════════════════════════════════════════════════════════

router.get('/intereses-clases', async (req, res) => {
  const { componente, q } = req.query;
  if (!['pata', 'pachanga'].includes(componente) || (q !== undefined && (typeof q !== 'string' || q.length > 120))) {
    return res.status(400).json({ error: 'Parámetros de catálogo inválidos' });
  }
  try {
    const result = await getPool('antojados').request()
      .input('componente', sql.NVarChar(20), componente)
      .input('q', sql.NVarChar(120), q || null)
      .execute('antojados_core.sp_soc_intereses_clases_list');
    res.json({ data: result.recordset });
  } catch (err) {
    console.error('[feedRouter] Error de catálogo social:', err.message);
    res.status(500).json({ error: 'No se pudo consultar el catálogo de interés y clase' });
  }
});

router.get('/capas/catalogos', async (req, res) => {
  if (!['portafolio', 'eventos', 'detalles'].includes(req.query.tipo))
    return res.status(400).json({ error: 'Catálogo inválido' });
  if (req.query.tipo === 'detalles' && (typeof req.query.portafolio_id !== 'string'
    || !/^[1-9]\d*$/.test(req.query.portafolio_id) || Number(req.query.portafolio_id) > 2147483647))
    return res.status(400).json({ error: 'Portafolio inválido' });
  try {
    const request = getPool('antojados').request();
    const result = req.query.tipo === 'detalles'
      ? await request.input('portafolio_id', sql.Int, Number(req.query.portafolio_id))
        .execute('antojados_core.usp_portafolio_detalles')
      : await request.input('tipo', sql.NVarChar(20), req.query.tipo)
        .execute('antojados_core.usp_catalogos_capas');
    res.json({ data: result.recordset });
  } catch (err) {
    if (err.number === 52103) return res.status(400).json({ error: 'Portafolio inválido' });
    console.error('[feedRouter] Error de catálogo de capas:', err.message);
    res.status(500).json({ error: 'No se pudo consultar el catálogo' });
  }
});

// GET /api/v1/antojados/feed — Feed unificado multi-canal
router.get('/feed', async (req, res) => {
  try {
    const feedScope = req.query.feed_scope ? String(req.query.feed_scope).trim().toLowerCase() : null;
    if (!feedScope) {
      return res.status(400).json({
        error: 'feed_scope es requerido',
        valid_scopes: feedService.FEED_SCOPES,
      });
    }
    const params = {
      feed_scope: feedScope,
      ..._parseFeedParams(req.query, feedScope),
    };
    const result = await feedService.getFeedWithMedia(params);
    res.json(result);
  } catch (err) {
    console.error('[feedRouter] Error en feed general:', err.message);
    res.status(err.status || 500).json({ error: 'Error al obtener feed', detail: err.message });
  }
});

// GET /api/v1/antojados/biz/feed — Feed negocios (vas_ir)
router.get('/biz/feed', _feedHandler('vas_ir'));

// GET /api/v1/antojados/biz/feed/arre — Feed eventos
router.get('/biz/feed/arre', _feedHandler('arre'));

// GET /api/v1/antojados/posts/feed/pachanga — Feed social pachanga/neta
router.get('/posts/feed/pachanga', _feedHandler('pachanga'));

// GET /api/v1/antojados/posts/feed/barrio — Feed social barrio
router.get('/posts/feed/barrio', _feedHandler('barrio'));

// GET /api/v1/antojados/posts/feed/que-pex — Feed que_pex (Explorer)
router.get('/posts/feed/que-pex', _feedHandler('que_pex'));

// GET /api/v1/antojados/posts/feed/desma — Feed shorts (desma)
router.get('/posts/feed/desma', _feedHandler('desma'));

module.exports = router;
