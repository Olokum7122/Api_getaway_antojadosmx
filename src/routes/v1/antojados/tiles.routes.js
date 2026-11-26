'use strict';

/**
 * tiles.routes.js — Rutas de Tiles publicitarios (Mi Chamba)
 *
 * ══════════════════════════════════════════════════════════════════════════════
 * DOMINIO:      AntojadosMX — Tiles publicitarios
 * RESPONSABLE:  Exponer endpoints REST para que Mi Chamba gestione tiles.
 *               El media (imagen) se sube primero vía Media Engine.
 *               GT revisa y activa campañas vía proxy a GT API.
 *
 * ENDPOINTS:
 *   POST   /tiles                    → tilesService.createTile
 *   GET    /tiles                    → tilesService.listTiles
 *   GET    /tiles/:id                → tilesService.getTile
 *   DELETE /tiles/:id                → tilesService.deleteTile
 *   GET    /tiles/:id/campaigns      → tilesService.listCampaigns
 *   GET    /tiles/:id/consumption    → tilesService.getConsumption
 *   GET    /tiles/with-consumption   → tilesService.getAllWithConsumption
 *
 * NO HACE:
 *   - No maneja moderación (sys_moderation_queue → gt-moderation.routes.js)
 *   - No activa campañas (lo hace GT vía proxy)
 *
 * REFERENCIAS:
 *   - antojados_core.biz_tenant_tiles (tabla maestra de tiles)
 *   - antojados_core.biz_tile_delivery_campaigns (campañas)
 *   - antojados_core.biz_tile_delivery_logs (entregas)
 * ══════════════════════════════════════════════════════════════════════════════
 */

const express = require('express');
const router = express.Router();
const tilesService = require('../../../services/antojados/tiles.service');

function sponsorContext(req, allowOperator = false) {
  const operatorId = req.headers['x-operator-id'] || req.query.operator_id || req.body?.operatorId || req.body?.operator_id;
  const isOperator = Boolean(operatorId);
  return {
    actorId: req.headers['x-user-id'] || req.query.user_id || req.body?.actorUserId || null,
    instanceId: req.headers['x-instance-id'] || req.query.instance_id || req.body?.instanceId || req.body?.instance_id || null,
    operatorId: operatorId || null,
    // GT API (Operaciones) viaja con x-operator-id → se permite leer bandeja
    // de una instancia sin identidad de sponsor (CONTRATO §10.4).
    allowOperator: allowOperator || isOperator,
  };
}

// ─── ASIGNACIÓN COMERCIAL TILES (sin operables) ────────────────────────────

/**
 * POST /api/v1/antojados/tiles/assign
 * Asigna un producto TILES a una instancia sponsor como capacidad activa.
 * NO crea Card publicable ni requiere operables (CONTRATO §10.4).
 * Body: { instanceId|instance_id, itemId|item_id }
 * Solo operador GT (allowOperator=true).
 */
router.post('/tiles/assign', async (req, res, next) => {
  try {
    const result = await tilesService.assignTilesProduct(
      req.body.instanceId || req.body.instance_id,
      { itemId: req.body.itemId || req.body.item_id, operatorId: req.headers['x-operator-id'] || req.body?.operatorId || req.body?.operator_id || 'GT_OPERATOR' },
    );
    res.json(result);
  } catch (err) { next(err); }
});

/**
 * GET /api/v1/antojados/tiles/capacity?instance_id=
 * Verifica si la instancia tiene capacidad TILES activa (relación instance-item + detalle CPM).
 * Devuelve { active, itemId, cpmRate, currency } o { active:false }.
 */
router.get('/tiles/capacity', async (req, res, next) => {
  try {
    const capacity = await tilesService.hasTilesCapacity(req.query.instance_id);
    if (!capacity) return res.json({ active: false, instanceId: req.query.instance_id });
    res.json({ active: true, instanceId: req.query.instance_id, itemId: capacity.item_id, cpmRate: Number(capacity.cpm_rate), currency: capacity.currency });
  } catch (err) { next(err); }
});

// ─── CREATE ────────────────────────────────────────────────────────────────

/**
 * POST /api/v1/antojados/tiles
 * Crea un nuevo tile publicitario.
 * Body: { tileType, mediaId, name, description?, ctaUrl?, creativeHtml?, metadata? }
 */
router.post('/tiles', async (req, res, next) => {
  try {
    const result = await tilesService.createTile(sponsorContext(req), req.body);
    res.status(201).json(result);
  } catch (err) {
    next(err);
  }
});

// ─── LIST ─────────────────────────────────────────────────────────────────

/**
 * GET /api/v1/antojados/tiles
 * Lista tiles del sponsor.
 * Query: status, tile_type, limit, offset
 */
router.get('/tiles', async (req, res, next) => {
  try {
    const result = await tilesService.listTiles(sponsorContext(req), req.query);
    res.json(result);
  } catch (err) {
    next(err);
  }
});

// ─── GET /tiles/with-consumption (debe ir antes de /tiles/:id) ────────────

/**
 * GET /api/v1/antojados/tiles/with-consumption
 * Todos los tiles del sponsor con su consumo agregado.
 */
router.get('/tiles/with-consumption', async (req, res, next) => {
  try {
    const result = await tilesService.getAllWithConsumption(sponsorContext(req));
    res.json(result);
  } catch (err) {
    next(err);
  }
});

// Runtime social. Debe declararse antes de /tiles/:id.
router.get('/tiles/delivery/select', async (req, res, next) => {
  try {
    const result = await tilesService.selectForPlacement({
      placementCode: req.query.placement_code || 'GALLERY_MEDIA_BOX',
      viewerKey: req.query.viewer_key || req.headers['x-user-id'] || req.headers['x-device-id'],
      feedScope: req.query.feed_scope,
      cityCode: req.query.city_code,
      contextPostId: req.query.context_post_id,
    });
    if (!result) return res.status(204).end();
    res.json(result);
  } catch (err) { next(err); }
});

// ─── DETAIL ───────────────────────────────────────────────────────────────

/**
 * GET /api/v1/antojados/tiles/:id
 * Obtiene detalle de un tile.
 */
router.get('/tiles/:id', async (req, res, next) => {
  try {
    const result = await tilesService.getTile(req.params.id, sponsorContext(req));
    if (!result) return res.status(404).json({ error: 'Tile no encontrado' });
    res.json(result);
  } catch (err) {
    next(err);
  }
});

// ─── DELETE ───────────────────────────────────────────────────────────────

/**
 * DELETE /api/v1/antojados/tiles/:id
 * Elimina un tile (solo si está rejected).
 */
router.delete('/tiles/:id', async (req, res, next) => {
  try {
    const result = await tilesService.deleteTile(req.params.id, sponsorContext(req));
    res.json(result);
  } catch (err) {
    next(err);
  }
});

// ─── CAMPAIGNS ────────────────────────────────────────────────────────────

/**
 * GET /api/v1/antojados/tiles/:id/campaigns
 * Lista campañas de un tile.
 */
router.get('/tiles/:id/campaigns', async (req, res, next) => {
  try {
    const result = await tilesService.listCampaigns(req.params.id, sponsorContext(req));
    res.json(result);
  } catch (err) {
    next(err);
  }
});

router.post('/tiles/:id/campaigns', async (req, res, next) => {
  try {
    const result = await tilesService.createCampaign(req.params.id, sponsorContext(req), req.body);
    res.status(201).json(result);
  } catch (err) { next(err); }
});

router.patch('/tiles/campaigns/:campaignId/status', async (req, res, next) => {
  try {
    res.json(await tilesService.setCampaignStatus(req.params.campaignId, sponsorContext(req), req.body));
  } catch (err) { next(err); }
});

// ─── CONSUMPTION ──────────────────────────────────────────────────────────

/**
 * GET /api/v1/antojados/tiles/:id/consumption
 * Obtiene el consumo (cuota vs entregado) de un tile.
 */
router.get('/tiles/:id/consumption', async (req, res, next) => {
  try {
    const result = await tilesService.getConsumption(req.params.id, sponsorContext(req));
    res.json(result);
  } catch (err) {
    next(err);
  }
});

// ─── SUBMIT TO MODERATION ────────────────────────────────────────────────

/**
 * POST /api/v1/antojados/tiles/:id/submit
 * Envía un tile a la cola de moderación de GT.
 */
router.post('/tiles/:id/submit', async (req, res, next) => {
  try {
    const result = await tilesService.submitToModeration(req.params.id, sponsorContext(req));
    res.json(result);
  } catch (err) {
    next(err);
  }
});

// Operaciones GT: moderación separada de la creación de campaña.
router.post('/tiles/:id/review-decision', async (req, res, next) => {
  try {
    res.json(await tilesService.reviewTile(req.params.id, {
      ...req.body,
      operatorId: req.headers['x-operator-id'] || req.query.operator_id || req.body?.operatorId || req.body?.operator_id || 'GT_OPERATOR',
    }));
  } catch (err) { next(err); }
});

// Runtime social. Reservar no cobra; sólo tile_impression validada consume saldo.
router.post('/tiles/delivery/:token/events', async (req, res, next) => {
  try {
    res.json(await tilesService.recordDeliveryEvent(req.params.token, {
      eventType: req.body?.eventType || req.body?.event_type,
      actorUserId: req.headers['x-user-id'] || req.body?.actorUserId,
      metadata: req.body?.metadata || {},
    }));
  } catch (err) { next(err); }
});

module.exports = router;
