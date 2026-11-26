'use strict';
/**
 * ════════════════════════════════════════════════════════════════
 * CONTRATO OPERACIONAL — OPERACIONES | ATENCIÓN DE MODERACIÓN | ANTOJADOS API
 * ────────────────────────────────────────────────────────────────
 * DOMINIO:            Operaciones
 * MODULE → AREA:      Operaciones → Atención de Moderación
 * COMPONENT:          moderacion.routes (Antojados API)
 * ────────────────────────────────────────────────────────────────
 * FUNCIONES:          - Consultar cola de moderación
 *                      - Aprobar contenido moderado
 *                      - Rechazar contenido moderado
 * ────────────────────────────────────────────────────────────────
 * ENTRADA:            - GT API vía /moderacion/*
 * SALIDA:             - Cola, contenido aprobado/rechazado
 * ────────────────────────────────────────────────────────────────
 * ACCIONES:           - getQueue → cola de moderación
 *                      - approveContent → aprobar
 *                      - rejectContent → rechazar
 * ────────────────────────────────────────────────────────────────
 * TRANSVERSAL:        GT UI → GT API → Antojados API (moderacion.routes)
 *                      → gt-moderation.service/Resolver →
 *                      Tablas: sys_moderation_queue, soc_posts, biz_posts
 *
 * SUSTITUYE:          gt-moderation.routes.js → /moderacion/*
 * @see CONTRATO_API_OPERACIONES_V1.md §14 — Namespaces Propietarios
 * @see CONTRATO_GOBIERNO_MODULO_OPERACIONES_V1.md §13.8
 * ════════════════════════════════════════════════════════════════
 */
const { Router } = require('express');
const svc = require('../../../services/antojados/gt-moderation.service');
const { parsePage, send } = require('./_helpers');

const router = Router();

// GET /api/v1/antojados/moderacion/queue
// Query: status?, content_type?, priority?
router.get('/moderacion/queue', (req, res) => {
  const { status, content_type, priority } = req.query;
  const { page, limit, offset } = parsePage(req.query);
  send(res, svc.getQueue({ status, content_type, priority, limit, offset })
    .then(data => ({ data, page, limit })));
});

// POST /api/v1/antojados/moderacion/:type/:id/approve
// Body: { reviewed_by, notes? }
router.post('/moderacion/:type/:id/approve', (req, res) => {
  const { reviewed_by, notes } = req.body;
  if (!reviewed_by) return res.status(400).json({ error: 'reviewed_by es requerido' });
  send(res, svc.approveContent(req.params.type, req.params.id, { reviewed_by, notes }));
});

// POST /api/v1/antojados/moderacion/:type/:id/reject
// Body: { reviewed_by, reason, notes? }
router.post('/moderacion/:type/:id/reject', (req, res) => {
  const { reviewed_by, reason, notes } = req.body;
  if (!reviewed_by) return res.status(400).json({ error: 'reviewed_by es requerido' });
  if (!reason)      return res.status(400).json({ error: 'reason es requerido' });
  send(res, svc.rejectContent(req.params.type, req.params.id, { reviewed_by, reason, notes }));
});

module.exports = router;