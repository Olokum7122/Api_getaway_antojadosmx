'use strict';

/**
 * suscripciones.routes.js — Rutas de Suscripciones y Paquetes (Mi Chamba)
 *
 * ══════════════════════════════════════════════════════════════════════════════
 * DOMINIO:      AntojadosMX — Suscripciones y Paquetes (Área 4 Operaciones)
 * RESPONSABLE:  Exponer endpoints REST para que Mi Chamba SUSCRIPCIONES
 *               consulte catálogo, estado, operaciones y contrate.
 *
 * ENDPOINTS:
 *   GET  /suscripciones/cards?instance_id= → Cards de la instancia (relacional+detalle)
 *   GET/POST/PUT/DELETE /suscripciones/catalog → catálogo global (Finanzas)
 *   POST /suscripciones/cards/{seed,link,operables,status} → construcción de card
 *   PUT  /suscripciones/cards/:id/detail → detalle económico por instancia
 *   GET  /suscripciones/estado        → estado de operation_request por instancia
 *   GET  /suscripciones/operaciones   → operation_request + items por instancia
 *   POST /suscripciones/contratar     → crea operation_request + items
 *
 * NO HACE:
 *   - No calcula precios (dominio Finanzas)
 *   - No activa Locations directamente (solo crea la solicitud de aplicación)
 *
 * TRANSVERSAL:  Mi Chamba → Gateway Antojados → suscripcionesResolver → SPs
 * ══════════════════════════════════════════════════════════════════════════════
 */
const { Router } = require('express');
const resolver = require('../../../services/antojados/suscripcionesResolver');
const { send } = require('./_helpers');

const router = Router();

// ─── CAPA 1: CATÁLOGO GLOBAL (Finanzas) ─────────────────────────────────────
// GET  /suscripciones/catalog?status= → catálogo global de suscripciones/tiles/paquetes
router.get('/suscripciones/catalog', (req, res) => {
  send(res, resolver.getCatalog(req.query.status || null));
});

// GET  /suscripciones/catalog/type/:itemType → catálogo por tipo (SUBSCRIPTION|TILES|PACKAGE)
router.get('/suscripciones/catalog/type/:itemType', (req, res) => {
  send(res, resolver.getCatalogByType(req.params.itemType));
});

// POST /suscripciones/catalog → crear item global (Finanzas)
router.post('/suscripciones/catalog', (req, res) => {
  send(res, resolver.catalogCreate(req.body || {}));
});

// PUT  /suscripciones/catalog/:id → editar item global
router.put('/suscripciones/catalog/:id', (req, res) => {
  send(res, resolver.catalogUpdate(req.params.id, req.body || {}));
});

// PUT  /suscripciones/catalog/:id/status → set status del item global
router.put('/suscripciones/catalog/:id/status', (req, res) => {
  send(res, resolver.catalogSetStatus(req.params.id, (req.body || {}).status));
});

// DELETE /suscripciones/catalog/:id → eliminar item global (si no tiene cards)
router.delete('/suscripciones/catalog/:id', (req, res) => {
  send(res, resolver.catalogDelete(req.params.id));
});

// ─── CAPA 2: RELACIONAL (Operaciones — construcción de la CARD) ─────────────
// GET  /suscripciones/cards?instance_id= → Cards QUE TIENE la instancia (relacional+detalle)
router.get('/suscripciones/cards', (req, res) => {
  const { instance_id } = req.query;
  if (!instance_id) return res.status(400).json({ error: 'instance_id es requerido' });
  const includeUnpublished = req.query.include_unpublished === '1' || req.query.include_unpublished === 'true';
  send(res, resolver.listCards(instance_id, includeUnpublished));
});

// POST /suscripciones/cards/seed → al crear instancia, ligar items SUBSCRIPTION
router.post('/suscripciones/cards/seed', (req, res) => {
  const { instance_id } = req.body || {};
  if (!instance_id) return res.status(400).json({ error: 'instance_id es requerido' });
  send(res, resolver.seedInstanceCards(instance_id));
});

// POST /suscripciones/cards/link → SUBSCRIPTION/TILES/PACKAGE: ligar a instancia seleccionada
router.post('/suscripciones/cards/link', (req, res) => {
  const { instance_id, item_id } = req.body || {};
  if (!instance_id || !item_id) return res.status(400).json({ error: 'instance_id e item_id requeridos' });
  send(res, resolver.linkCard(instance_id, item_id));
});

// POST /suscripciones/cards/operables → ligar operables a la card (construye la card)
router.post('/suscripciones/cards/operables', (req, res) => {
  const { instance_id, item_id, operables, checked_location_ids, operables_json } = req.body || {};
  if (!instance_id || !item_id) return res.status(400).json({ error: 'instance_id e item_id requeridos' });
  send(res, resolver.addOperables(instance_id, item_id, operables || checked_location_ids || operables_json || []));
});

// PUT /suscripciones/cards/status → set status de la card (active/inactive)
router.put('/suscripciones/cards/status', (req, res) => {
  const { instance_id, item_id, status } = req.body || {};
  if (!instance_id || !item_id || !status) return res.status(400).json({ error: 'instance_id, item_id y status requeridos' });
  send(res, resolver.setCardStatus(instance_id, item_id, status));
});

// ─── CAPA 3: DETALLE (económico por instancia — Finanzas) ──────────────────
// PUT /suscripciones/cards/:cardId/detail → fijar precio/plazos por instancia
router.put('/suscripciones/cards/:cardId/detail', (req, res) => {
  const body = req.body || {};
  const instanceId = body.instance_id;
  if (!instanceId) return res.status(400).json({ error: 'instance_id es requerido' });
  send(res, resolver.setDetail(instanceId, req.params.cardId, body));
});

// GET /suscripciones/cards/fee?instance_id= → resumen de cargos (agrupación cobro)
router.get('/suscripciones/cards/fee', (req, res) => {
  const { instance_id, payment_status } = req.query;
  if (!instance_id) return res.status(400).json({ error: 'instance_id es requerido' });
  send(res, resolver.feeSummary(instance_id, payment_status || null));
});

// ─── CONTRATACIÓN / ESTADO (conviven V013) ─────────────────────────────────
// GET /suscripciones/estado?instance_id=
router.get('/suscripciones/estado', (req, res) => {
  const { instance_id } = req.query;
  if (!instance_id) return res.status(400).json({ error: 'instance_id es requerido' });
  send(res, resolver.listEstado(instance_id));
});

// GET /suscripciones/operaciones?instance_id=
router.get('/suscripciones/operaciones', (req, res) => {
  const { instance_id } = req.query;
  if (!instance_id) return res.status(400).json({ error: 'instance_id es requerido' });
  send(res, resolver.listOperaciones(instance_id));
});

// GET /suscripciones/operaciones/:operationId?instance_id=
router.get('/suscripciones/operaciones/:operationId', (req, res) => {
  const { instance_id } = req.query;
  if (!instance_id) return res.status(400).json({ error: 'instance_id es requerido' });
  send(res, resolver.getOperacion(instance_id, req.params.operationId));
});

// POST /suscripciones/operaciones/:operationId/apply
router.post('/suscripciones/operaciones/:operationId/apply', (req, res) => {
  const { instance_id, applied_by } = req.body || {};
  if (!instance_id) return res.status(400).json({ error: 'instance_id es requerido' });
  send(res, resolver.applyOperation(instance_id, req.params.operationId, applied_by || 'GT_OPERATOR'));
});

// POST /suscripciones/operaciones/:operationId/reject
router.post('/suscripciones/operaciones/:operationId/reject', (req, res) => {
  const { instance_id, reason } = req.body || {};
  if (!instance_id) return res.status(400).json({ error: 'instance_id es requerido' });
  send(res, resolver.rejectOperation(instance_id, req.params.operationId, reason));
});

// POST /suscripciones/contratar
// contratar → (P-4) eFirma activa, (P-3) contraseña Admin General, (P-1) orden de
// servicios contratados en expediente, (P-2) notificación de inicio.
router.post('/suscripciones/contratar', (req, res) => {
  const body = req.body || {};
  const instanceId = body.instance_id || body.instanceId;
  const operationBy = body.operation_by || body.operationBy;
  const cards = body.cards || body.selectedCards || [];
  const representantePasswordSecretRef = body.representante_password_secret_ref
    || body.password_secret_ref
    || body.representantePasswordSecretRef
    || null;
  if (!instanceId || !operationBy || !Array.isArray(cards) || cards.length === 0) {
    return res.status(400).json({ error: 'instance_id, operation_by y cards son requeridos' });
  }
  send(res, resolver.contratar({ instanceId, operationBy, cards, representantePasswordSecretRef }));
});

module.exports = router;
