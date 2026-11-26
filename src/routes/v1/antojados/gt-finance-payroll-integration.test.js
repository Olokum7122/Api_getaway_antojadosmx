'use strict';

const assert = require('node:assert/strict');
const http = require('node:http');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const test = require('node:test');
const express = require('express');
const shared = require('../../../services/antojados/_shared');
const authorization = require('../../../services/antojados/gt-location-authorization');

test('GT routes forward expense and payroll requests through Antojados to SQL', async (t) => {
  const calls = [];
  const permissions = [];
  let allowed = true;
  let deniedAction = null;
  t.mock.method(authorization, 'createConfigurationAuthorizer', () => async ({ token, action, area }) => {
    permissions.push({ token, action, area });
    if (token !== 'A'.repeat(43)) throw Object.assign(new Error('Sesión inválida'), { status: 401, code: 'GT_SESSION_REQUIRED' });
    if (!allowed || action === deniedAction) throw Object.assign(new Error('Sin permiso'), { status: 403, code: 'GT_CONFIGURATION_ACCESS_DENIED' });
    return { instanceId: 'instance-1', userId: 'session-user' };
  });
  t.mock.method(shared, 'getPool', name => {
    assert.equal(name, 'antojados');
    const inputs = {};
    return { request: () => ({
      input(key, _type, value) { inputs[key] = value; return this; },
      async execute(procedure) {
        calls.push({ procedure, inputs });
        if (procedure.endsWith('sp_fin_expense_create')) {
          return { recordsets: [[{ expense_id: 'expense-1' }], [], []] };
        }
        if (procedure.endsWith('sp_fin_expense_get')) {
          return { recordsets: [[], [], []] };
        }
        if (procedure.endsWith('sp_adm_employee_create')) {
          return { recordset: [{ employee_id: 'employee-1' }] };
        }
        if (procedure.endsWith('sp_adm_payroll_enrollment_create')) {
          return { recordset: [{ relation_id: 'relation-1' }] };
        }
        if (procedure.endsWith('sp_adm_payroll_enrollment_get')) {
          return { recordset: [{ as_of: '2026-11-16', enrollment_status: 'current', relation_id: 'relation-1', amount: '15000.000000' }] };
        }
        if (procedure.endsWith('sp_adm_payroll_period_create')) {
          return { recordset: [{ period_id: 'period-1', period_status: 'draft', period_code: inputs.period_code }] };
        }
        if (procedure.endsWith('sp_adm_payroll_period_list')) {
          return { recordset: [{ period_id: 'period-1', period_status: 'draft' }] };
        }
        if (procedure.endsWith('sp_adm_payroll_period_set_status')) {
          return { recordset: [{ period_id: inputs.period_id, period_status: inputs.new_status }] };
        }
        if (procedure.endsWith('sp_adm_payroll_run_set_status')) {
          return { recordsets: [[{ payroll_run_id: inputs.payroll_run_id }], [], []] };
        }
        throw new Error('Unexpected procedure');
      },
    }) };
  });
  const previous = {
    key: process.env.GT_GATEWAY_KEY,
    url: process.env.ANTOJADOS_API_BASE_URL,
    enabled: process.env.GT_PAYROLL_ENROLLMENT_ENABLED,
    readEnabled: process.env.GT_PAYROLL_ENROLLMENT_READ_ENABLED,
  };
  process.env.GT_GATEWAY_KEY = 'test-integration-key';

  const upstream = express();
  upstream.use(express.json());
  upstream.use('/api/v1/antojados', require('./finanzas.routes'));
  upstream.use('/api/v1/antojados', require('./administracion-nomina.routes'));
  const upstreamServer = http.createServer(upstream);
  await new Promise(resolve => upstreamServer.listen(0, '127.0.0.1', resolve));
  process.env.ANTOJADOS_API_BASE_URL = `http://127.0.0.1:${upstreamServer.address().port}/api/v1/antojados`;
  t.after(async () => {
    await new Promise((resolve, reject) => upstreamServer.close(error => error ? reject(error) : resolve()));
    if (previous.key === undefined) delete process.env.GT_GATEWAY_KEY;
    else process.env.GT_GATEWAY_KEY = previous.key;
    if (previous.url === undefined) delete process.env.ANTOJADOS_API_BASE_URL;
    else process.env.ANTOJADOS_API_BASE_URL = previous.url;
    if (previous.enabled === undefined) delete process.env.GT_PAYROLL_ENROLLMENT_ENABLED;
    else process.env.GT_PAYROLL_ENROLLMENT_ENABLED = previous.enabled;
    if (previous.readEnabled === undefined) delete process.env.GT_PAYROLL_ENROLLMENT_READ_ENABLED;
    else process.env.GT_PAYROLL_ENROLLMENT_READ_ENABLED = previous.readEnabled;
  });

  const gtRoutes = path.resolve(__dirname, '../../../../../../Atlx_GT_AntojadosMx/api/src/routes/v1/operations');
  const finance = (await import(pathToFileURL(path.join(gtRoutes, 'finance.routes.js')).href)).default;
  const payroll = (await import(pathToFileURL(path.join(gtRoutes, 'payroll.routes.js')).href)).default;
  const gt = express();
  gt.use(express.json());
  gt.use('/finance', finance);
  gt.use('/payroll', payroll);
  gt.use((error, _req, res, _next) => res.status(error.status || 500).json({ error: { code: error.code } }));
  const gtServer = http.createServer(gt);
  await new Promise(resolve => gtServer.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve, reject) => gtServer.close(error => error ? reject(error) : resolve())));
  const base = `http://127.0.0.1:${gtServer.address().port}`;
  const headers = { 'content-type': 'application/json', origin: 'https://gt.antojadosmx.mx', cookie: `__Host-gt_employee_session=${'A'.repeat(43)}` };
  const post = (url, body) => fetch(`${base}${url}`, {
    method: 'POST', headers, body: JSON.stringify(body),
  });

  const expense = await post('/finance/expenses', {
    instance_id: 'instance-1', expense_number: 'expense-1', source_type: 'manual',
    supplier_name: 'Proveedor', issued_at: '2026-01-01', category_code: 'general',
    lines: [{ line_number: 1, description: 'Servicio', quantity: 1, unit_price: 10, discount_amount: 0 }],
  });
  assert.equal(expense.status, 201);
  assert.equal((await expense.json()).data.expense.expense_id, 'expense-1');
  assert.equal(calls[0].procedure, 'antojados_core.sp_fin_expense_create');

  const employee = await post('/payroll/employees', {
    instance_id: 'instance-1', employee_number: '1', display_name: 'Ejemplo', hired_on: '2026-01-01',
  });
  assert.equal(employee.status, 201);
  assert.equal((await employee.json()).data.employee_id, 'employee-1');
  assert.equal(calls[1].procedure, 'antojados_core.sp_adm_employee_create');

  const enrollmentInput = {
    instance_id: 'instance-1', relation_type: 'labor', effective_from: '2026-11-15',
    amount: '15000.00', amount_period: 'monthly', payment_periodicity: 'semimonthly',
    sbc_daily_amount: '500', sbc_evidence: 'aviso',
  };
  delete process.env.GT_PAYROLL_ENROLLMENT_ENABLED;
  const disabled = await post('/payroll/employees/employee-1/enrollment', enrollmentInput);
  assert.equal(disabled.status, 503);
  assert.equal(calls.length, 2);
  process.env.GT_PAYROLL_ENROLLMENT_ENABLED = 'true';
  const enrollment = await post('/payroll/employees/employee-1/enrollment', enrollmentInput);
  assert.equal(enrollment.status, 201);
  assert.equal((await enrollment.json()).data.relation_id, 'relation-1');
  assert.equal(calls[2].procedure, 'antojados_core.sp_adm_payroll_enrollment_create');
  assert.equal(calls[2].inputs.employee_id, 'employee-1');
  assert.equal(calls[2].inputs.instance_id, 'instance-1');
  assert.equal(calls[2].inputs.amount, '15000.00');
  assert.equal(calls[2].inputs.sbc_evidence, 'aviso');
  const invalid = await post('/payroll/employees/employee-1/enrollment', { ...enrollmentInput, amount: '1e3' });
  assert.equal(invalid.status, 400);
  const invalidDate = await post('/payroll/employees/employee-1/enrollment', { ...enrollmentInput, effective_from: '2026-02-31' });
  assert.equal(invalidDate.status, 400);
  const missingSbcEvidence = await post('/payroll/employees/employee-1/enrollment', { ...enrollmentInput, sbc_evidence: null });
  assert.equal(missingSbcEvidence.status, 400);
  assert.equal(calls.length, 3);

  const periodInput = {
    instance_id: 'instance-1', period_code: 'periodo-1', periodicity: 'semimonthly',
    starts_on: '2026-11-01', ends_on: '2026-11-15', pay_date: '2026-11-16',
  };
  const createdPeriod = await post('/payroll/periods', periodInput);
  assert.equal(createdPeriod.status, 201);
  assert.deepEqual((await createdPeriod.json()).data, {
    period_id: 'period-1', period_status: 'draft', period_code: 'periodo-1',
  });
  assert.equal(calls[3].procedure, 'antojados_core.sp_adm_payroll_period_create');
  for (const [key, value] of Object.entries(periodInput)) assert.equal(calls[3].inputs[key], value);

  const periods = await fetch(`${base}/payroll/periods?instance_id=instance-1&limit=100&offset=0`, { headers });
  assert.equal(periods.status, 200);
  assert.equal((await periods.json()).data[0].period_id, 'period-1');
  assert.equal(calls[4].procedure, 'antojados_core.sp_adm_payroll_period_list');
  assert.equal(calls[4].inputs.instance_id, 'instance-1');
  assert.equal(Number(calls[4].inputs.limit), 100);
  assert.equal(Number(calls[4].inputs.offset), 0);

  for (const [index, status] of ['open', 'closed'].entries()) {
    const changed = await fetch(`${base}/payroll/periods/period-1/status`, {
      method: 'PATCH', headers,
      body: JSON.stringify({ instance_id: 'instance-1', new_status: status }),
    });
    assert.equal(changed.status, 200);
    assert.equal((await changed.json()).data.period_status, status);
    assert.equal(calls[5 + index].procedure, 'antojados_core.sp_adm_payroll_period_set_status');
    assert.equal(calls[5 + index].inputs.period_id, 'period-1');
    assert.equal(calls[5 + index].inputs.instance_id, 'instance-1');
    assert.equal(calls[5 + index].inputs.new_status, status);
  }

  delete process.env.GT_PAYROLL_ENROLLMENT_READ_ENABLED;
  const query = '/payroll/employees/employee-1/enrollment?instance_id=instance-1&as_of=2026-11-16';
  const disabledRead = await fetch(`${base}${query}`, { headers });
  assert.equal(disabledRead.status, 503);
  assert.equal(calls.length, 7);
  process.env.GT_PAYROLL_ENROLLMENT_READ_ENABLED = 'true';
  const missingSession = await fetch(`${base}${query}`);
  assert.equal(missingSession.status, 401);
  const directWithoutSession = await fetch(
    `http://127.0.0.1:${upstreamServer.address().port}/api/v1/antojados/administracion/nomina/empleados/employee-1/alta-nomina?instance_id=instance-1&as_of=2026-11-16`,
    { headers: { 'x-atlx-gateway-key': 'test-integration-key' } }
  );
  assert.equal(directWithoutSession.status, 401);
  allowed = false;
  const denied = await fetch(`${base}${query}`, { headers });
  assert.equal(denied.status, 403);
  assert.equal(calls.length, 7);
  allowed = true;
  const wrongInstance = await fetch(`${base}/payroll/employees/employee-1/enrollment?instance_id=instance-2&as_of=2026-11-16`, { headers });
  assert.equal(wrongInstance.status, 403);
  const read = await fetch(`${base}${query}`, { headers });
  assert.equal(read.status, 200);
  assert.equal(read.headers.get('cache-control'), 'no-store');
  assert.equal((await read.json()).data.amount, '15000.000000');
  assert.equal(calls[7].procedure, 'antojados_core.sp_adm_payroll_enrollment_get');
  assert.equal(calls[7].inputs.instance_id, 'instance-1');
  assert.equal(calls[7].inputs.employee_id, 'employee-1');
  assert.equal(calls[7].inputs.as_of, '2026-11-16');
  const badDate = await fetch(`${base}/payroll/employees/employee-1/enrollment?instance_id=instance-1&as_of=2026-02-31`, { headers });
  assert.equal(badDate.status, 400);
  assert.equal(calls.length, 8);
  assert.ok(permissions.some(item => item.action === 'PERMISO.EDITAR' && item.area === 'administracion_nomina'));
  assert.ok(permissions.some(item => item.action === 'PERMISO.CONSULTAR' && item.area === 'administracion_nomina'));
  const invalidOrigin = await fetch(`${base}/payroll/employees/employee-1/enrollment`, {
    method: 'POST', headers: { ...headers, origin: 'https://otro.example' }, body: JSON.stringify(enrollmentInput),
  });
  assert.equal(invalidOrigin.status, 403);
  assert.equal(calls.length, 8);
  allowed = false;
  const writeDenied = await post('/payroll/employees/employee-1/enrollment', enrollmentInput);
  assert.equal(writeDenied.status, 403);
  assert.equal(calls.length, 8);
  allowed = true;
  const routes = [
    ['GET', '/empleados?instance_id=instance-1', 'PERMISO.CONSULTAR'],
    ['GET', '/empleados/e1?instance_id=instance-1', 'PERMISO.CONSULTAR'],
    ['GET', '/periodos?instance_id=instance-1', 'PERMISO.CONSULTAR'],
    ['GET', '/corridas/r1?instance_id=instance-1', 'PERMISO.CONSULTAR'],
    ['POST', '/empleados', 'PERMISO.EDITAR'],
    ['PATCH', '/empleados/e1', 'PERMISO.EDITAR'],
    ['POST', '/empleados/e1/terminacion', 'PERMISO.EDITAR'],
    ['POST', '/empleados/e1/alta-nomina', 'PERMISO.EDITAR'],
    ['POST', '/periodos', 'PERMISO.EDITAR'],
    ['PATCH', '/periodos/p1/estado', 'PERMISO.EDITAR', 'open'],
    ['PATCH', '/periodos/p1/estado', 'PERMISO.APROBAR', 'closed'],
    ['POST', '/periodos/p1/corridas', 'PERMISO.EDITAR'],
    ['POST', '/corridas/r1/empleados', 'PERMISO.EDITAR'],
    ['PATCH', '/corridas/r1/estado', 'PERMISO.EDITAR', 'review'],
    ['PATCH', '/corridas/r1/estado', 'PERMISO.APROBAR', 'approved'],
    ['PATCH', '/corridas/r1/estado', 'PERMISO.APROBAR', 'cancelled'],
    ['PATCH', '/corridas/r1/estado', 'PERMISO.EJECUTAR', 'paid'],
  ];
  for (const [method, path, action, status] of routes) {
    deniedAction = action;
    const options = { method, headers: { 'content-type': 'application/json', 'x-atlx-gateway-key': 'test-integration-key', 'x-gt-employee-session': 'A'.repeat(43) } };
    if (method !== 'GET') options.body = JSON.stringify({ instance_id: 'instance-1', new_status: status });
    const response = await fetch(`http://127.0.0.1:${upstreamServer.address().port}/api/v1/antojados/administracion/nomina${path}`, options);
    assert.equal(response.status, 403, `${method} ${path} must require ${action}`);
    assert.equal(permissions.at(-1).action, action);
  }
  assert.equal(calls.length, 8);
  deniedAction = null;
  for (const [status, action] of [['approved', 'PERMISO.APROBAR'], ['paid', 'PERMISO.EJECUTAR']]) {
    const changed = await fetch(`${base}/payroll/runs/run-1/status`, {
      method: 'PATCH', headers,
      body: JSON.stringify({ instance_id: 'instance-1', new_status: status, actor_user_id: 'spoofed-user' }),
    });
    assert.equal(changed.status, 200);
    assert.equal(permissions.at(-1).action, action);
    assert.equal(calls.at(-1).inputs.actor_user_id, 'session-user');
  }
  const invalidTransition = await fetch(`${base}/payroll/runs/run-1/status`, {
    method: 'PATCH', headers, body: JSON.stringify({ instance_id: 'instance-1', new_status: 'unknown' }),
  });
  assert.equal(invalidTransition.status, 400);
  assert.equal(calls.length, 10);

  const missing = await fetch(`${base}/finance/expenses/missing?instance_id=instance-1`);
  assert.equal(missing.status, 404);
  assert.equal((await missing.json()).error.code, 'NOT_FOUND');
});
