'use strict';
/**
 * ════════════════════════════════════════════════════════════════
 * CONTRATO OPERACIONAL — OPERACIONES | CONFIGURACIÓN DE APPS | ANTOJADOS API
 * ────────────────────────────────────────────────────────────────
 * DOMINIO:            Operaciones
 * MODULE → AREA:      Operaciones → Configuración de Apps
 * COMPONENT:          dimensiones.routes (Antojados API)
 * ────────────────────────────────────────────────────────────────
 * FUNCIONES:          - Consultar catálogo de dimensiones/sub-dimensiones
 *                      - Aprobar/actualizar estado de dimensiones
 *                      - Ejecutar Scanner (snapshot/save)
 *                      - Consultar/rebuild/actualizar Templates
 *                      - Consultar/actualizar Checked por instancia (incl. SSE)
 * ────────────────────────────────────────────────────────────────
 * ENTRADA:            - GT API vía /dimensiones/*
 * SALIDA:             - Catálogo, Templates, Checked, Scanner
 * ────────────────────────────────────────────────────────────────
 * ACCIONES:           - list/batchApprove/updateStatus (catalog)
 *                      - createSnapshot/persistScannerSelection
 *                      - list/getTemplate/rebuildTemplate/locations
 *                      - getInstanceCascade/rebuildInstanceCascade/events (SSE)
 * ────────────────────────────────────────────────────────────────
 * TRANSVERSAL:        GT UI → GT API → Antojados API (dimensiones.routes)
 *                      → gt-dimensions/templates/cascades service →
 *                      Tablas: sys_dimension, sys_sub_dimension,
 *                      sys_dimension_location_template/checked,
 *                      sys_sub_dimension_location_template/checked
 *
 * SUSTITUYE:          gt-dimensions.routes.js, gt-templates.routes.js,
 *                      gt-checked.routes.js → /dimensiones/*
 * @see CONTRATO_API_OPERACIONES_V1.md §14 — Namespaces Propietarios
 * ════════════════════════════════════════════════════════════════
 */
const { Router } = require('express');
const dimSvc = require('../../../services/antojados/gt-dimensions.service');
const tmplSvc = require('../../../services/antojados/gt-templates.service');
const cascadeSvc = require('../../../services/antojados/gt-cascades.service');
const { parsePage, send } = require('./_helpers');
const { requireGtInternal } = require('./gt-internal-auth');

const router = Router();

// ─── Helpers para Checked ──────────────────────────────────────────────
function checkedFlag(row) {
  return row?.visible === true || row?.enabled === true;
}

function mapCheckedDimension(row) {
  return {
    ...row,
    effective_visible: row.visible,
    effective_enabled: row.enabled,
  };
}

function mapCheckedSubDimension(row) {
  const checked = checkedFlag(row);
  return {
    ...row,
    is_checked: checked,
    visible_override: row.visible,
    enabled_override: row.enabled,
    effective_visible: row.visible,
    effective_enabled: row.enabled,
    control_mode: 'OPERABLE',
  };
}

// ══════════════════════════════════════════════════════════════════════════
// DIMENSIONES — Catálogo
// ══════════════════════════════════════════════════════════════════════════

// GET /api/v1/antojados/dimensiones/catalog
router.get('/dimensiones/catalog', (req, res) => {
  const { page, limit } = parsePage(req.query);
  send(res, dimSvc.listDimensions({ ...req.query, limit, page }));
});

// GET /api/v1/antojados/dimensiones/catalog/sub
router.get('/dimensiones/catalog/sub', (req, res) => {
  const { page, limit } = parsePage(req.query);
  send(res, dimSvc.listSubDimensions({ ...req.query, limit, page }));
});

// POST /api/v1/antojados/dimensiones/catalog/batch-approve
router.post('/dimensiones/catalog/batch-approve', (req, res) => {
  send(res, dimSvc.batchApprove(req.body));
});

// POST /api/v1/antojados/dimensiones/catalog/sub/batch-approve
router.post('/dimensiones/catalog/sub/batch-approve', (req, res) => {
  send(res, dimSvc.batchApproveSub(req.body));
});

// PATCH /api/v1/antojados/dimensiones/catalog/:code/status
router.patch('/dimensiones/catalog/:code/status', (req, res) => {
  send(res, dimSvc.updateDimensionStatus(req.params.code, req.body));
});

// PATCH /api/v1/antojados/dimensiones/catalog/sub/:code/status
router.patch('/dimensiones/catalog/sub/:code/status', (req, res) => {
  send(res, dimSvc.updateSubDimensionStatus(req.params.code, req.body));
});

// POST /api/v1/antojados/dimensiones/catalog/purge
router.post('/dimensiones/catalog/purge', (req, res) => {
  send(res, dimSvc.purgeCatalog());
});

// ══════════════════════════════════════════════════════════════════════════
// SCANNER
// ══════════════════════════════════════════════════════════════════════════

// POST /api/v1/antojados/dimensiones/scanner/snapshot
router.post('/dimensiones/scanner/snapshot', (req, res) => {
  send(res, dimSvc.createSnapshot(req.body));
});

// POST /api/v1/antojados/dimensiones/scanner/save
router.post('/dimensiones/scanner/save', (req, res) => {
  send(res, dimSvc.persistScannerSelection(req.body));
});

// ══════════════════════════════════════════════════════════════════════════
// TEMPLATES
// ══════════════════════════════════════════════════════════════════════════

// GET /api/v1/antojados/dimensiones/templates
router.get('/dimensiones/templates', (req, res) => {
  const { scope_type, show_inactive } = req.query;
  send(res, tmplSvc.listTemplates({ scope_type, show_inactive }));
});

// GET /api/v1/antojados/dimensiones/templates/:code?scope_type=user|sponsor
router.get('/dimensiones/templates/:code', (req, res) => {
  send(res, tmplSvc.getTemplate(req.params.code, { scopeType: req.query.scope_type }));
});

// POST /api/v1/antojados/dimensiones/templates/:code/rebuild
router.post('/dimensiones/templates/:code/rebuild', (req, res) => {
  const scopeType = req.query.scope_type || req.body?.scope_type || 'all';
  send(res, tmplSvc.rebuildTemplate(req.params.code, { scopeType }));
});

// PATCH /api/v1/antojados/dimensiones/templates/locations/:template_location_id
router.patch('/dimensiones/templates/locations/:template_location_id', (req, res) => {
  const boolParam = (value) => {
    if (value === undefined || value === null || value === '') return undefined;
    return value === true || value === '1' || value === 'true';
  };
  send(res, tmplSvc.updateTemplateLocation(req.params.template_location_id, {
    visible: boolParam(req.body?.visible),
    enabled: boolParam(req.body?.enabled),
    sortOrder: req.body?.sort_order,
  }));
});

// PATCH /api/v1/antojados/dimensiones/templates/sub-locations/:template_sub_location_id
router.patch('/dimensiones/templates/sub-locations/:template_sub_location_id', (req, res) => {
  const boolParam = (value) => {
    if (value === undefined || value === null || value === '') return undefined;
    return value === true || value === '1' || value === 'true';
  };
  send(res, tmplSvc.updateTemplateSubLocation(req.params.template_sub_location_id, {
    enabled: boolParam(req.body?.enabled),
    sortOrder: req.body?.sort_order,
  }));
});

// ══════════════════════════════════════════════════════════════════════════
// CHECKED (Locations materializadas por instancia)
// ══════════════════════════════════════════════════════════════════════════

// GET /api/v1/antojados/dimensiones/checked/instances/:instance_id/dimensions
router.get('/dimensiones/checked/instances/:instance_id/dimensions', (req, res) => {
  send(res, cascadeSvc.getInstanceCascade(req.params.instance_id).then((cascade) => {
    if (!cascade) return null;
    return {
      instance: cascade.instance,
      instance_type: cascade.instance.instance_type,
      dimension_locations: cascade.dimension_locations.map(mapCheckedDimension),
    };
  }));
});

// GET /api/v1/antojados/dimensiones/checked/instances/:instance_id/sub-dimensions
router.get('/dimensiones/checked/instances/:instance_id/sub-dimensions', (req, res) => {
  send(res, cascadeSvc.getInstanceCascade(req.params.instance_id).then((cascade) => {
    if (!cascade) return null;
    return {
      instance: cascade.instance,
      instance_type: cascade.instance.instance_type,
      sub_dimension_locations: cascade.sub_dimension_locations.map(mapCheckedSubDimension),
    };
  }));
});

// PUT /api/v1/antojados/dimensiones/checked/instances/:instance_id/dimensions
router.put('/dimensiones/checked/instances/:instance_id/dimensions', requireGtInternal, (req, res) => {
  send(res, cascadeSvc.updateSponsorLocations(req.params.instance_id, req.body?.rules));
});

// GET /api/v1/antojados/dimensiones/checked/instances/:instance_id/events (SSE)
router.get('/dimensiones/checked/instances/:instance_id/events', (req, res) => {
  // IMPORTANTE: NO usar res.writeHead() porque sobrescribe TODOS los headers ya
  // establecidos por el middleware CORS global (Access-Control-Allow-Origin, Vary, etc.).
  // Usamos res.setHeader() para preservar CORS y luego res.flushHeaders() para enviar
  // la respuesta sin reemplazar los headers existentes.
  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache, no-transform');
  res.setHeader('Connection', 'keep-alive');
  res.setHeader('X-Accel-Buffering', 'no');
  res.flushHeaders();

  const instanceId = String(req.params.instance_id || '').replace(/"/g, '');

  res.write(`event: checked.ready\ndata: {"instance_id":"${instanceId}"}\n\n`);

  // Ping con data real (no solo comentarios en blanco ':' ) para que proxies/CDN
  // (p. ej. Cloudflare) lo consideren tráfico genuino y NO corten la conexión con
  // timeout 524. Un comentario SSE puede ser omitido por infraestructura intermedia.
  // Intervalo corto (5s) para que Cloudflare no trate el stream como inactivo.
  let seq = 0;
  const keepAlive = setInterval(() => {
    seq += 1;
    res.write(`event: ping\ndata: {"seq":${seq},"at":"${new Date().toISOString()}"}\n\n`);
  }, 5000);

  req.on('close', () => {
    clearInterval(keepAlive);
    try { res.end(); } catch (e) { /* socket ya cerrado */ }
  });
});

module.exports = router;
