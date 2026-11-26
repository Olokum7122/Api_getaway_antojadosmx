'use strict';

const { Router } = require('express');
const resolver = require('../../../services/antojados/gt-finance-payrollResolver');
const { requireGtInternal } = require('./gt-internal-auth');
const { requireRows } = require('./gt-internal-validation');

const router = Router();
router.use('/finanzas/egresos', requireGtInternal);

function respond(res, operation, status = 200) {
  Promise.resolve(operation)
    .then(data => data == null
      ? res.status(404).json({ error: { code: 'NOT_FOUND', message: 'Recurso no encontrado.' } })
      : res.status(status).json(data))
    .catch(error => {
      const responseStatus = Number(error.status) || 500;
      if (responseStatus >= 500) console.error('[gt-finanzas] request failed:', error.message);
      res.status(responseStatus).json({
        error: {
          code: error.code || 'INTERNAL_ERROR',
          message: responseStatus < 500 ? error.message : 'No fue posible procesar la solicitud.',
        },
      });
    });
}

function requireValue(res, value, name) {
  if (value !== undefined && value !== null && String(value).trim() !== '') return true;
  res.status(400).json({ error: { code: 'VALIDATION_ERROR', message: `${name} es requerido.` } });
  return false;
}

router.post('/finanzas/egresos', (req, res) => {
  const body = req.body || {};
  for (const field of ['instance_id', 'expense_number', 'source_type', 'supplier_name', 'issued_at', 'category_code']) {
    if (!requireValue(res, body[field], field)) return;
  }
  if (!requireRows(res, 'lines', body.lines, ['line_number', 'description', 'quantity', 'unit_price', 'discount_amount'])) return;
  if (!requireRows(res, 'taxes', body.taxes, ['line_number', 'tax_code', 'tax_scope', 'factor_type', 'tax_base', 'tax_amount'], true)) return;
  respond(res, resolver.createExpense(body), 201);
});

router.get('/finanzas/egresos', (req, res) => {
  if (!requireValue(res, req.query.instance_id, 'instance_id')) return;
  respond(res, resolver.listExpenses(req.query));
});

router.get('/finanzas/egresos/:expenseId', (req, res) => {
  if (!requireValue(res, req.query.instance_id, 'instance_id')) return;
  respond(res, resolver.getExpense(req.query.instance_id, req.params.expenseId));
});

router.post('/finanzas/egresos/:expenseId/submit', (req, res) => {
  if (!requireValue(res, req.body?.instance_id, 'instance_id')) return;
  respond(res, resolver.submitExpense(req.body.instance_id, req.params.expenseId));
});

router.post('/finanzas/egresos/:expenseId/review', (req, res) => {
  const body = req.body || {};
  for (const field of ['instance_id', 'decision', 'reviewed_by']) {
    if (!requireValue(res, body[field], field)) return;
  }
  respond(res, resolver.reviewExpense(body.instance_id, req.params.expenseId, body));
});

router.post('/finanzas/egresos/:expenseId/paid', (req, res) => {
  const body = req.body || {};
  for (const field of ['instance_id', 'paid_by']) {
    if (!requireValue(res, body[field], field)) return;
  }
  respond(res, resolver.markExpensePaid(body.instance_id, req.params.expenseId, body));
});

module.exports = router;
