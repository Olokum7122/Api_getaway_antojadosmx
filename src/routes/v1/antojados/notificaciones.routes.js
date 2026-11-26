'use strict';
/**
 * ════════════════════════════════════════════════════════════════
 * CONTRATO OPERACIONAL — OPERACIONES | ATENCIÓN OPERATIVA | ANTOJADOS API
 * ────────────────────────────────────────────────────────────────
 * DOMINIO:            Operaciones
 * MODULE → AREA:      Operaciones → Atención Operativa
 * COMPONENT:          notificaciones.routes (Antojados API)
 * ────────────────────────────────────────────────────────────────
 * FUNCIONES:          - Consultar notificaciones por instancia
 *                      - Crear notificación operativa (GT)
 *                      - Consultar/cree secuencias de notificación
 *                      - Asignar secuencia a instancia
 *                      - App-facing: inbox sponsor + marcar leída
 * ────────────────────────────────────────────────────────────────
 * ENTRADA:            - GT API vía /notificaciones/*
 *                      - Apps vía /notifications (app-facing)
 * SALIDA:             - Notificaciones, secuencias, asignaciones
 * ────────────────────────────────────────────────────────────────
 * ACCIONES:           - getNotifications → inbox por sponsor
 *                      - createNotification → crear notificación
 *                      - list/createSequences → secuencias
 *                      - assignSequence → asignar
 *                      - markNotificationRead → app-facing
 * ────────────────────────────────────────────────────────────────
 * TRANSVERSAL:        GT UI → GT API → Antojados API (notificaciones.routes)
 *                      → gt-notifications.service/Resolver →
 *                      Tablas: biz_tenant_notifications,
 *                      sys_notification_sequences, sys_notification_assignments
 *
 * SUSTITUYE:          gt-notifications.routes.js → /notificaciones/*
 * @see CONTRATO_API_OPERACIONES_V1.md §14 — Namespaces Propietarios
 * @see CONTRATO_GOBIERNO_MODULO_OPERACIONES_V1.md §22.3
 * ════════════════════════════════════════════════════════════════
 */
const { Router } = require('express');
const svc = require('../../../services/antojados/gt-notifications.service');
const { parsePage, send } = require('./_helpers');

const router = Router();

// ─── Notificaciones por instancia (GT operativa) ─────────────────────────

// GET /api/v1/antojados/notificaciones/instancias/:instance_id/notifications
router.get('/notificaciones/instancias/:instance_id/notifications', (req, res) => {
  const { status } = req.query;
  const { page, limit, offset } = parsePage(req.query);
  send(
    res,
    svc.resolveTenantIdByInstance(req.params.instance_id)
      .then((sponsorBizId) => {
        if (!sponsorBizId) {
          const err = new Error('No existe instancia sponsor para instance_id');
          err.status = 404;
          throw err;
        }
        return svc.getNotifications(sponsorBizId, { status, limit, offset });
      })
      .then(data => ({ data, page, limit })),
  );
});

// POST /api/v1/antojados/notificaciones/instancias/:instance_id/notifications
// Body: { notification_type, title, message, cta_label?, cta_deeplink?, ... }
router.post('/notificaciones/instancias/:instance_id/notifications', (req, res) => {
  const { notification_type, title, message } = req.body;
  if (!notification_type) return res.status(400).json({ error: 'notification_type es requerido' });
  if (!title)             return res.status(400).json({ error: 'title es requerido' });
  if (!message)           return res.status(400).json({ error: 'message es requerido' });
  const validTypes = ['tutorial', 'action_required', 'payment_alert',
                      'contract_alert', 'operational', 'info'];
  if (!validTypes.includes(notification_type))
    return res.status(400).json({ error: `notification_type inválido: ${validTypes.join(', ')}` });
  send(
    res,
    svc.resolveTenantIdByInstance(req.params.instance_id)
      .then((sponsorBizId) => {
        if (!sponsorBizId) {
          const err = new Error('No existe instancia sponsor para instance_id');
          err.status = 404;
          throw err;
        }
        return svc.createNotification(sponsorBizId, req.body);
      }),
    201,
  );
});

// ─── App-facing — sponsor inbox ──────────────────────────────────────────

// GET /api/v1/antojados/notifications?instance_id=&status=
router.get('/notifications', (req, res) => {
  const { instance_id, status } = req.query;
  if (!instance_id) return res.status(400).json({ error: 'instance_id es requerido' });
  const { page, limit, offset } = parsePage(req.query);
  send(
    res,
    svc.resolveTenantIdByInstance(instance_id)
      .then((sponsorBizId) => {
        if (!sponsorBizId) {
          const err = new Error('No existe instancia sponsor para el instance_id proporcionado');
          err.status = 404;
          throw err;
        }
        return svc.getNotifications(sponsorBizId, { status, limit, offset });
      })
      .then(data => ({ data, page, limit })),
  );
});

// PATCH /api/v1/antojados/notifications/:id/read  (app-facing — tenant marca leída)
router.patch('/notifications/:id/read', (req, res) => {
  send(res, svc.markNotificationRead(req.params.id));
});

// ─── Sequences ───────────────────────────────────────────────────────────

// GET /api/v1/antojados/notificaciones/sequences
router.get('/notificaciones/sequences', (req, res) => {
  const { page, limit, offset } = parsePage(req.query);
  send(res, svc.listSequences({ limit, offset }).then(data => ({ data, page, limit })));
});

// POST /api/v1/antojados/notificaciones/sequences
// Body: { name, description?, trigger_event, steps_json, created_by? }
router.post('/notificaciones/sequences', (req, res) => {
  const { name, trigger_event, steps_json } = req.body;
  if (!name)          return res.status(400).json({ error: 'name es requerido' });
  if (!trigger_event) return res.status(400).json({ error: 'trigger_event es requerido' });
  if (!steps_json)    return res.status(400).json({ error: 'steps_json es requerido' });
  const validTriggers = ['manual', 'activation', 'trial_day_N', 'payment_overdue'];
  if (!validTriggers.includes(trigger_event))
    return res.status(400).json({ error: `trigger_event inválido: ${validTriggers.join(', ')}` });
  send(res, svc.createSequence(req.body), 201);
});

// POST /api/v1/antojados/notificaciones/sequences/:id/assign
// Body: { instance_id, assigned_by? }
router.post('/notificaciones/sequences/:id/assign', (req, res) => {
  const { instance_id, assigned_by } = req.body;
  if (!instance_id) return res.status(400).json({ error: 'instance_id es requerido' });
  send(res, svc.assignSequence(req.params.id, instance_id, assigned_by), 201);
});

module.exports = router;