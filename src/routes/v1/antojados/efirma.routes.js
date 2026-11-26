'use strict';
/**
 * efirma.routes.js — Rutas Propietarias de E-Firma
 *
 * ══════════════════════════════════════════════════════════════════════════════
 * DOMINIO:      AntojadosMX — Ciclo de Firma Electrónica
 * RESPONSABLE:  Exponer endpoints REST para el ciclo completo de e-firma:
 *               creación, activación y autorización.
 *
 * SUSTITUYE:
 *   - gt-efirma.routes.js   → /efirma/*
 *
 * SEGURIDAD (Contrato API §9.2 y E2E SIG-002):
 *   - El cliente NUNCA envía `credential_validated`. La validación de
 *     credencial se ejecuta exclusivamente en el servidor (reautenticación).
 *   - La contraseña nunca es parámetro.
 *
 * @see CONTRATO_API_OPERACIONES_V1.md §14 — Namespaces Propietarios
 * ══════════════════════════════════════════════════════════════════════════════
 */
const { Router } = require('express');
const svc = require('../../../services/antojados/gt-efirma.service');
const { send } = require('./_helpers');

const router = Router();

function requireField(res, value, fieldName) {
  if (String(value || '').trim()) return true;
  res.status(400).json({ error: `${fieldName} es requerido` });
  return false;
}

// GET /api/v1/antojados/efirma/status?instance_id=
router.get('/efirma/status', (req, res) => {
  const instanceId = String(req.query.instance_id || '').trim();
  if (!instanceId) return res.status(400).json({ error: 'instance_id es requerido' });
  send(res, svc.getElectronicSignatureStatus(instanceId, req.headers));
});

// POST /api/v1/antojados/efirma/create
router.post('/efirma/create', (req, res) => {
  if (!requireField(res, req.body?.instance_id, 'instance_id')) return;
  if (!requireField(res, req.body?.representative_tenant_user_id, 'representative_tenant_user_id')) return;
  send(res, svc.createElectronicSignature(req.body, req.headers), 201);
});

// POST /api/v1/antojados/efirma/send-activation
router.post('/efirma/send-activation', (req, res) => {
  if (!requireField(res, req.body?.instance_id, 'instance_id')) return;
  if (!requireField(res, req.body?.actor_tenant_user_id, 'actor_tenant_user_id')) return;
  send(res, svc.sendElectronicSignatureActivation(req.body, req.headers), 201);
});

// POST /api/v1/antojados/efirma/accept-activation
// NOTA: credential_validated se resuelve en servidor — nunca se acepta del cliente.
router.post('/efirma/accept-activation', (req, res) => {
  if (!requireField(res, req.body?.instance_id, 'instance_id')) return;
  if (!requireField(res, req.body?.activation_id, 'activation_id')) return;
  if (!requireField(res, req.body?.activation_token, 'activation_token')) return;
  if (!requireField(res, req.body?.actor_tenant_user_id, 'actor_tenant_user_id')) return;
  send(res, svc.acceptElectronicSignatureActivation(req.body, req.headers));
});

// POST /api/v1/antojados/efirma/authorize-action
// NOTA: credential_validated se resuelve en servidor — nunca se acepta del cliente.
router.post('/efirma/authorize-action', (req, res) => {
  if (!requireField(res, req.body?.instance_id, 'instance_id')) return;
  if (!requireField(res, req.body?.requested_by_tenant_user_id, 'requested_by_tenant_user_id')) return;
  if (!requireField(res, req.body?.action_code, 'action_code')) return;
  if (!requireField(res, req.body?.resource_type, 'resource_type')) return;
  if (!requireField(res, req.body?.resource_id, 'resource_id')) return;
  send(res, svc.authorizeElectronicSignatureAction(req.body, req.headers));
});

module.exports = router;
