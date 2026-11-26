'use strict';

const assert = require('node:assert/strict');
const http = require('node:http');
const test = require('node:test');
const express = require('express');
const router = require('./finanzas.routes');
const payrollRouter = require('./administracion-nomina.routes');

test('Finanzas gateway rejects unauthenticated callers and validates authenticated requests', async (t) => {
  const previousKey = process.env.GT_GATEWAY_KEY;
  process.env.GT_GATEWAY_KEY = 'test-gateway-secret';
  const app = express();
  app.use(express.json());
  app.use(router);
  app.use(payrollRouter);
  app.get('/unrelated', (_req, res) => res.sendStatus(204));
  const server = http.createServer(app);
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(async () => {
    await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
    if (previousKey === undefined) delete process.env.GT_GATEWAY_KEY;
    else process.env.GT_GATEWAY_KEY = previousKey;
  });

  const baseUrl = `http://127.0.0.1:${server.address().port}`;
  const unauthorized = await fetch(`${baseUrl}/finanzas/egresos`);
  assert.equal(unauthorized.status, 401);
  assert.equal((await unauthorized.json()).error.code, 'GT_INTERNAL_AUTH_REQUIRED');

  const unauthorizedPayroll = await fetch(`${baseUrl}/administracion/nomina/empleados`);
  assert.equal(unauthorizedPayroll.status, 401);
  assert.equal((await unauthorizedPayroll.json()).error.code, 'GT_INTERNAL_AUTH_REQUIRED');

  const unrelated = await fetch(`${baseUrl}/unrelated`);
  assert.equal(unrelated.status, 204);

  const invalid = await fetch(`${baseUrl}/finanzas/egresos`, {
    headers: { 'x-atlx-gateway-key': 'test-gateway-secret' },
  });
  assert.equal(invalid.status, 400);
  assert.equal((await invalid.json()).error.code, 'VALIDATION_ERROR');

  const post = (path, body) => fetch(`${baseUrl}${path}`, {
    method: 'POST',
    headers: { 'x-atlx-gateway-key': 'test-gateway-secret', 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
  const expense = {
    instance_id: 'instance-1', expense_number: 'expense-1', source_type: 'manual',
    supplier_name: 'Proveedor', issued_at: '2026-01-01', category_code: 'general',
    lines: [{ line_number: 1, description: 'Servicio', quantity: 1, unit_price: 10 }],
  };
  const missingDiscount = await post('/finanzas/egresos', expense);
  assert.equal(missingDiscount.status, 400);
  assert.match((await missingDiscount.json()).error.message, /lines\[0\]\.discount_amount/);

  const invalidTax = await post('/finanzas/egresos', {
    ...expense, lines: [{ ...expense.lines[0], discount_amount: 0 }], taxes: [{}],
  });
  assert.equal(invalidTax.status, 400);
  assert.match((await invalidTax.json()).error.message, /taxes\[0\]\.line_number/);

  const invalidPayroll = await post('/administracion/nomina/corridas/run-1/empleados', {
    instance_id: 'instance-1', employee_id: 'employee-1', lines: [null],
  });
  assert.equal(invalidPayroll.status, 400);
  assert.match((await invalidPayroll.json()).error.message, /lines\[0\]/);
});

test('GT internal gateway fails closed when its key is missing', async (t) => {
  const previousKey = process.env.GT_GATEWAY_KEY;
  delete process.env.GT_GATEWAY_KEY;
  const app = express();
  app.use(router);
  const server = http.createServer(app);
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(async () => {
    await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
    if (previousKey === undefined) delete process.env.GT_GATEWAY_KEY;
    else process.env.GT_GATEWAY_KEY = previousKey;
  });

  const response = await fetch(`http://127.0.0.1:${server.address().port}/finanzas/egresos`, {
    headers: { 'x-atlx-gateway-key': 'test-gateway-secret' },
  });
  assert.equal(response.status, 503);
  assert.equal((await response.json()).error.code, 'GT_INTERNAL_AUTH_NOT_CONFIGURED');
});
