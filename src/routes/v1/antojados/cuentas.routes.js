'use strict';
/**
 * ════════════════════════════════════════════════════════════════
 * CONTRATO OPERACIONAL — CONFIGURACIÓN Y SEGURIDAD | ANTOJADOS API
 * ────────────────────────────────────────────────────────────────
 * DOMINIO:            Operaciones
 * MODULE → AREA:      Operaciones → Configuración y Seguridad
 * COMPONENT:          cuentas.routes (Antojados API)
 * ────────────────────────────────────────────────────────────────
 * FUNCIONES:          - Listar tenants sponsor
 *                      - Consultar detalle de tenant
 *                      - Activar/suspender/reactivar tenant
 *                      - Listar expediente de tenant
 *                      - Revisar documento de expediente
 * ────────────────────────────────────────────────────────────────
 * ENTRADA:            - GT API vía /cuentas/tenants
 * SALIDA:             - Tenants, detalle, suspensiones y expediente
 * ────────────────────────────────────────────────────────────────
 * TRANSVERSAL:        GT UI → GT API → Antojados API (cuentas.routes)
 *                      → gt-tenants.service/gtTenantsResolver →
 *                      Tablas: sys_instancia, biz_tenants, soc_places
 * ────────────────────────────────────────────────────────────────
 * SUSTITUYE:          gt-tenants.routes.js → /cuentas/tenants/*
 * @see CONTRATO_API_OPERACIONES_V1.md §14 — Namespaces Propietarios
 * ════════════════════════════════════════════════════════════════
 */
const { Router } = require('express');
const svc = require('../../../services/antojados/gt-tenants.service');
const { parsePage, send } = require('./_helpers');

const router = Router();

// GET /api/v1/antojados/cuentas/tenants
router.get('/cuentas/tenants', (req, res) => {
  const { limit, offset } = req.query;
  send(res, svc.listTenants({ limit: Number(limit) || 50, offset: Number(offset) || 0 }));
});

// GET /api/v1/antojados/cuentas/tenants/:tenant_id
router.get('/cuentas/tenants/:tenant_id', (req, res) => {
  send(res, svc.getTenant(req.params.tenant_id));
});

// POST /api/v1/antojados/cuentas/tenants/:tenant_id/activate
// Body: { operator_id }
router.post('/cuentas/tenants/:tenant_id/activate', (req, res) => {
  const { operator_id } = req.body;
  if (!operator_id) return res.status(400).json({ error: 'operator_id es requerido' });
  send(res, svc.activateTenant(req.params.tenant_id, operator_id));
});

// POST /api/v1/antojados/cuentas/tenants/:tenant_id/suspend
// Body: { reason, initiated_by, suspension_type?, planned_end_at? }
router.post('/cuentas/tenants/:tenant_id/suspend', (req, res) => {
  const { reason, initiated_by, suspension_type, planned_end_at } = req.body;
  if (!reason)       return res.status(400).json({ error: 'reason es requerido' });
  if (!initiated_by) return res.status(400).json({ error: 'initiated_by es requerido' });
  const validTypes = ['economic_suspension', 'manual_suspension', 'moderation_suspension',
                      'security_suspension', 'temporary_pause'];
  if (suspension_type && !validTypes.includes(suspension_type))
    return res.status(400).json({ error: `suspension_type inválido: ${validTypes.join(', ')}` });
  send(res, svc.suspendTenant(req.params.tenant_id, { reason, initiated_by, suspension_type, planned_end_at }), 201);
});

// POST /api/v1/antojados/cuentas/tenants/:tenant_id/reactivate
// Body: { operator_id }
router.post('/cuentas/tenants/:tenant_id/reactivate', (req, res) => {
  const { operator_id } = req.body;
  if (!operator_id) return res.status(400).json({ error: 'operator_id es requerido' });
  send(res, svc.reactivateTenant(req.params.tenant_id, operator_id));
});

// GET /api/v1/antojados/cuentas/tenants/:tenant_id/expediente?review_status=&page=&limit=
router.get('/cuentas/tenants/:tenant_id/expediente', (req, res) => {
  const { page, limit, offset } = parsePage(req.query);
  const review_status = req.query.review_status || null;
  send(res, svc.listTenantExpediente(req.params.tenant_id, { review_status, limit, offset })
    .then(data => ({ data, page, limit })));
});

// POST /api/v1/antojados/cuentas/tenants/:tenant_id/expediente/:doc_id/review
// Body: { review_status: 'approved'|'rejected', reviewed_by, review_notes? }
router.post('/cuentas/tenants/:tenant_id/expediente/:doc_id/review', (req, res) => {
  const { review_status, reviewed_by, review_notes } = req.body;
  if (!review_status) return res.status(400).json({ error: 'review_status es requerido' });
  if (!reviewed_by) return res.status(400).json({ error: 'reviewed_by es requerido' });
  const validStatus = ['approved', 'rejected'];
  if (!validStatus.includes(String(review_status).toLowerCase())) {
    return res.status(400).json({ error: `review_status invalido: ${validStatus.join(', ')}` });
  }
  send(res, svc.reviewTenantExpedienteDocument(req.params.tenant_id, req.params.doc_id, {
    review_status,
    reviewed_by,
    review_notes,
  }));
});

module.exports = router;