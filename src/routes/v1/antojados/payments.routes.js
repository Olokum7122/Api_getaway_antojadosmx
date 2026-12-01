'use strict';
/**
 * ════════════════════════════════════════════════════════════════
 * CONTRATO: AREA-FIN-COBRO-001
 * SOLUCIÓN: ANTOJADOS API (Gateway)
 * CAPA: ROUTE
 * RESPONSABILIDAD: Rutas de facturación y pagos: facturas, métodos,
 *                  intentos, cargos y webhook de Mercado Pago.
 * CONSUMO: /api/v1/antojados/payments/*
 * INSTANCIA/AUTH: instance_id del header/query/body validado en servidor.
 * SEGURIDAD: Webhook idempotente, sin secretos expuestos.
 * NO HACE: No define catálogo/cards/contrato/eFirma.
 * GOBIERNO: CONTRATO_SEGUIMIENTO_INTERACCIONES.md seccion 0.0, 0.1, 0.3, 0.5
 *           y CONTRATO_AREA_COBRO_MERCADO_PAGO.md
 * ESTADO: CODIGO PREPARADO
 * ════════════════════════════════════════════════════════════════
 */
const express = require('express');
const paymentsService = require('../../../services/antojados/payments.service');
const { requireGtInternal } = require('./gt-internal-auth');

const router = express.Router();

function payload(req) {
  return {
    ...req.body,
    ...req.query,
    actor_id: req.headers['x-user-id'] || req.body?.actor_id || null,
    instance_id: req.headers['x-instance-id'] || req.query.instance_id || req.body?.instance_id || null,
    operator_id: req.headers['x-operator-id'] || req.query.operator_id || req.body?.operator_id || null,
  };
}

// ─── Facturas ────────────────────────────────────────────────────────
router.get('/payments/collections', requireGtInternal, async (req, res, next) => {
  res.set('Cache-Control', 'no-store');
  try { res.json(await paymentsService.listCollections()); } catch (err) { next(err); }
});

router.get('/payments/invoices', async (req, res, next) => {
  try { res.json(await paymentsService.listInvoices(payload(req))); } catch (err) { next(err); }
});

router.get('/payments/invoices/:invoiceId', async (req, res, next) => {
  try {
    const result = await paymentsService.getInvoice(req.params.invoiceId, payload(req));
    if (!result) return res.status(404).json({ error: 'not_found' });
    res.json(result);
  } catch (err) { next(err); }
});

if (process.env.NODE_ENV !== 'production' && process.env.GT_PAYMENT_TEST_ENABLED === 'true') {
  router.post('/payments/invoices/:invoiceId/test-paid', requireGtInternal, async (req, res, next) => {
    try { res.json(await paymentsService.markInvoicePaidForTest(req.params.invoiceId, req.body)); } catch (err) { next(err); }
  });
}

router.post('/payments/invoices', async (req, res, next) => {
  try { res.status(201).json(await paymentsService.createInvoice(payload(req))); } catch (err) { next(err); }
});

// ─── Métodos de pago ─────────────────────────────────────────────────
router.get('/payments/methods', async (req, res, next) => {
  try { res.json(await paymentsService.listMethods(payload(req))); } catch (err) { next(err); }
});

router.post('/payments/methods', async (req, res, next) => {
  try { res.status(201).json(await paymentsService.createMethod(payload(req))); } catch (err) { next(err); }
});

// ─── Intentos de pago ────────────────────────────────────────────────
router.get('/payments/intents', async (req, res, next) => {
  try { res.json(await paymentsService.listIntents(payload(req))); } catch (err) { next(err); }
});

router.post('/payments/intents', async (req, res, next) => {
  try { res.status(201).json(await paymentsService.createIntent(payload(req))); } catch (err) { next(err); }
});

router.get('/payments/intents/:paymentIntentId', async (req, res, next) => {
  try {
    const result = await paymentsService.getIntent(req.params.paymentIntentId, payload(req));
    if (!result) return res.status(404).json({ error: 'not_found' });
    res.json(result);
  } catch (err) { next(err); }
});

router.post('/payments/intents/:paymentIntentId/cancel', async (req, res, next) => {
  try { res.json(await paymentsService.cancelIntent(req.params.paymentIntentId, payload(req))); } catch (err) { next(err); }
});

router.post('/payments/intents/:paymentIntentId/refund', async (req, res, next) => {
  try { res.json(await paymentsService.refundIntent(req.params.paymentIntentId, payload(req))); } catch (err) { next(err); }
});

// ─── Cargos periódicos ───────────────────────────────────────────────
router.get('/payments/charges', async (req, res, next) => {
  try { res.json(await paymentsService.listCharges(payload(req))); } catch (err) { next(err); }
});

// ─── Webhook Mercado Pago ────────────────────────────────────────────
router.post('/payments/webhooks/mercadopago', async (req, res, next) => {
  try { res.json(await paymentsService.registerWebhook(payload(req))); } catch (err) { next(err); }
});

module.exports = router;
