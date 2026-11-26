'use strict';

const { Router } = require('express');
const resolver = require('../../../services/antojados/gt-finance-payrollResolver');
const { requireGtInternal } = require('./gt-internal-auth');
const { requireRows } = require('./gt-internal-validation');
const { createConfigurationAuthorizer } = require('../../../services/antojados/gt-location-authorization');

const router = Router();
const authorizePayroll = createConfigurationAuthorizer();
router.use('/administracion/nomina', requireGtInternal);

function payrollAction(req) {
  if (req.method === 'GET' || req.method === 'HEAD') return 'PERMISO.CONSULTAR';
  if (req.method === 'PATCH' && /^\/periodos\/[^/]+\/estado$/.test(req.path)) {
    if (req.body?.new_status === 'closed') return 'PERMISO.APROBAR';
    if (req.body?.new_status === 'open') return 'PERMISO.EDITAR';
    return null;
  }
  if (req.method === 'PATCH' && /^\/corridas\/[^/]+\/estado$/.test(req.path)) {
    if (req.body?.new_status === 'paid') return 'PERMISO.EJECUTAR';
    if (req.body?.new_status === 'approved' || req.body?.new_status === 'cancelled') return 'PERMISO.APROBAR';
    if (req.body?.new_status === 'review') return 'PERMISO.EDITAR';
    return null;
  }
  if (req.method === 'POST' || req.method === 'PATCH') return 'PERMISO.EDITAR';
  return null;
}

async function requirePayrollAccess(req, res, next) {
    res.set('Cache-Control', 'no-store');
    const action = payrollAction(req);
    if (!action) return res.status(400).json({ error: { code: 'VALIDATION_ERROR', message: 'Acción de nómina inválida.' } });
    const instanceId = ['GET', 'HEAD'].includes(req.method) ? req.query.instance_id : req.body?.instance_id;
    if (typeof instanceId !== 'string' || !instanceId.trim() || instanceId.length > 64) {
      return res.status(400).json({ error: { code: 'VALIDATION_ERROR', message: 'Instancia válida requerida.' } });
    }
    try {
      const identity = await authorizePayroll({ token: req.get('x-gt-employee-session'), action, area: 'administracion_nomina' });
      if (identity.instanceId !== instanceId) {
        return res.status(403).json({ error: { code: 'GT_PAYROLL_ACCESS_DENIED', message: 'No tienes permiso para esta instancia.' } });
      }
      req.payrollIdentity = identity;
      return next();
    } catch (error) {
      const status = Number(error.status) || 500;
      if (status >= 500) console.error('[gt-nomina] authorization failed:', error.message);
      return res.status(status).json({ error: {
        code: status < 500 ? error.code : 'GT_PAYROLL_AUTH_UNAVAILABLE',
        message: status < 500 ? error.message : 'No fue posible verificar el acceso a nómina.',
      } });
    }
}

router.use('/administracion/nomina', requirePayrollAccess);

function respond(res, operation, status = 200) {
  Promise.resolve(operation)
    .then(data => data == null
      ? res.status(404).json({ error: { code: 'NOT_FOUND', message: 'Recurso no encontrado.' } })
      : res.status(status).json(data))
    .catch(error => {
      const responseStatus = Number(error.status) || 500;
      if (responseStatus >= 500) console.error('[gt-nomina] request failed:', error.message);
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

router.post('/administracion/nomina/empleados', (req, res) => {
  const body = req.body || {};
  for (const field of ['instance_id', 'employee_number', 'display_name', 'hired_on']) {
    if (!requireValue(res, body[field], field)) return;
  }
  respond(res, resolver.createEmployee(body), 201);
});

router.get('/administracion/nomina/empleados', (req, res) => {
  if (!requireValue(res, req.query.instance_id, 'instance_id')) return;
  respond(res, resolver.listEmployees(req.query));
});

router.get('/administracion/nomina/empleados/:employeeId', (req, res) => {
  if (!requireValue(res, req.query.instance_id, 'instance_id')) return;
  respond(res, resolver.getEmployee(req.query.instance_id, req.params.employeeId));
});

router.patch('/administracion/nomina/empleados/:employeeId', (req, res) => {
  const body = req.body || {};
  for (const field of ['instance_id', 'display_name']) {
    if (!requireValue(res, body[field], field)) return;
  }
  respond(res, resolver.updateEmployee(body.instance_id, req.params.employeeId, body));
});

router.post('/administracion/nomina/empleados/:employeeId/alta-nomina', (req, res) => {
  if (process.env.GT_PAYROLL_ENROLLMENT_ENABLED !== 'true') {
    return res.status(503).json({ error: { code: 'PAYROLL_ENROLLMENT_DISABLED', message: 'El alta de nómina todavía no está habilitada.' } });
  }
  const body = req.body || {};
  for (const field of ['instance_id', 'relation_type', 'effective_from', 'amount', 'amount_period', 'payment_periodicity']) {
    if (!requireValue(res, body[field], field)) return;
  }
  const decimalValid = value => {
    const text = String(value);
    if (!/^\d{1,13}(\.\d{1,6})?$/.test(text)) return false;
    const [whole, fraction = ''] = text.split('.');
    const scaled = BigInt(whole) * 1000000n + BigInt(fraction.padEnd(6, '0'));
    return scaled > 0n && scaled <= BigInt(Number.MAX_SAFE_INTEGER);
  };
  const optionalTextValid = (value, limit) => value == null || (typeof value === 'string' && value.length <= limit);
  const date = body.effective_from;
  const validDate = typeof date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(date)
    && !Number.isNaN(Date.parse(`${date}T00:00:00Z`))
    && new Date(`${date}T00:00:00Z`).toISOString().slice(0, 10) === date;
  if (typeof body.instance_id !== 'string' || body.instance_id.trim().length > 64
      || req.params.employeeId.length > 64 || !validDate
      || !['labor', 'assimilated'].includes(body.relation_type)
      || !['daily', 'weekly', 'semimonthly', 'monthly'].includes(body.amount_period)
      || !['weekly', 'semimonthly', 'monthly'].includes(body.payment_periodicity)
      || !optionalTextValid(body.tax_legal_basis, 200) || !optionalTextValid(body.election_evidence, 1000)
      || !optionalTextValid(body.sbc_evidence, 1000)
      || (body.relation_type === 'assimilated' && !body.tax_legal_basis?.trim())
      || ((body.sbc_daily_amount == null) !== !body.sbc_evidence?.trim())) {
    return res.status(400).json({ error: { code: 'VALIDATION_ERROR', message: 'Datos del alta de nómina incompletos o inválidos.' } });
  }
  if (!decimalValid(body.amount) || (body.sbc_daily_amount != null && !decimalValid(body.sbc_daily_amount))) {
    return res.status(400).json({ error: { code: 'VALIDATION_ERROR', message: 'Importe o SBC inválido; use hasta seis decimales.' } });
  }
  respond(res, resolver.createPayrollEnrollment(body.instance_id, req.params.employeeId, body), 201);
});

router.get('/administracion/nomina/empleados/:employeeId/alta-nomina', (req, res) => {
  if (process.env.GT_PAYROLL_ENROLLMENT_READ_ENABLED !== 'true') {
    return res.status(503).json({ error: { code: 'PAYROLL_ENROLLMENT_READ_DISABLED', message: 'La consulta de datos de nómina todavía no está habilitada.' } });
  }
  const { instance_id: instanceId, as_of: date } = req.query;
  const validDate = typeof date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(date)
    && !Number.isNaN(Date.parse(`${date}T00:00:00Z`))
    && new Date(`${date}T00:00:00Z`).toISOString().slice(0, 10) === date;
  if (typeof instanceId !== 'string' || !instanceId.trim() || instanceId.length > 64
      || !req.params.employeeId.trim() || req.params.employeeId.length > 64 || !validDate) {
    return res.status(400).json({ error: { code: 'VALIDATION_ERROR', message: 'Instancia, empleado y fecha válidos son obligatorios.' } });
  }
  res.set('Cache-Control', 'no-store');
  respond(res, resolver.getPayrollEnrollment(instanceId, req.params.employeeId, date));
});

router.post('/administracion/nomina/empleados/:employeeId/terminacion', (req, res) => {
  const body = req.body || {};
  for (const field of ['instance_id', 'ended_on']) {
    if (!requireValue(res, body[field], field)) return;
  }
  respond(res, resolver.terminateEmployee(body.instance_id, req.params.employeeId, body.ended_on));
});

router.post('/administracion/nomina/periodos', (req, res) => {
  const body = req.body || {};
  for (const field of ['instance_id', 'period_code', 'periodicity', 'starts_on', 'ends_on', 'pay_date']) {
    if (!requireValue(res, body[field], field)) return;
  }
  respond(res, resolver.createPayrollPeriod({ ...body, created_by: req.payrollIdentity.userId }), 201);
});

router.get('/administracion/nomina/periodos', (req, res) => {
  if (!requireValue(res, req.query.instance_id, 'instance_id')) return;
  respond(res, resolver.listPayrollPeriods(req.query));
});

router.patch('/administracion/nomina/periodos/:periodId/estado', (req, res) => {
  const body = req.body || {};
  for (const field of ['instance_id', 'new_status']) {
    if (!requireValue(res, body[field], field)) return;
  }
  respond(res, resolver.setPayrollPeriodStatus(body.instance_id, req.params.periodId, body.new_status));
});

router.post('/administracion/nomina/periodos/:periodId/corridas', (req, res) => {
  if (!requireValue(res, req.body?.instance_id, 'instance_id')) return;
  respond(res, resolver.createPayrollRun(req.body.instance_id, req.params.periodId, req.payrollIdentity.userId), 201);
});

router.post('/administracion/nomina/corridas/:runId/empleados', (req, res) => {
  const body = req.body || {};
  for (const field of ['instance_id', 'employee_id']) {
    if (!requireValue(res, body[field], field)) return;
  }
  if (!requireRows(res, 'lines', body.lines, ['line_number', 'concept_code', 'concept_name', 'line_type', 'quantity', 'amount'])) return;
  respond(res, resolver.recordPayrollItem(body.instance_id, req.params.runId, body));
});

router.patch('/administracion/nomina/corridas/:runId/estado', (req, res) => {
  const body = req.body || {};
  for (const field of ['instance_id', 'new_status']) {
    if (!requireValue(res, body[field], field)) return;
  }
  respond(res, resolver.setPayrollRunStatus(body.instance_id, req.params.runId, { ...body, actor_user_id: req.payrollIdentity.userId }));
});

router.get('/administracion/nomina/corridas/:runId', (req, res) => {
  if (!requireValue(res, req.query.instance_id, 'instance_id')) return;
  respond(res, resolver.getPayrollRun(req.query.instance_id, req.params.runId));
});

module.exports = router;
