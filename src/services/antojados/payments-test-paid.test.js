'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');

test('pago de prueba envía factura y cuenta al SP y traduce conflictos', async (t) => {
  const dbPath = require.resolve('../../db');
  const servicePath = require.resolve('./payments.service');
  require(dbPath);
  const originalDb = require.cache[dbPath].exports;
  const originalService = require.cache[servicePath];
  t.after(() => {
    require.cache[dbPath].exports = originalDb;
    if (originalService) require.cache[servicePath] = originalService;
    else delete require.cache[servicePath];
  });
  let inputs;
  let fail = false;
  require.cache[dbPath].exports = {
    sql: { NVarChar: () => 'nvarchar' },
    getPool: () => ({
      request: () => {
        inputs = {};
        return {
          input(name, _type, value) { inputs[name] = value; return this; },
          async execute(name) {
            assert.equal(name, 'gt_antojadosmx_finanzas_cobros.usp_invoice_paid_test');
            if (fail) throw Object.assign(new Error('conflict'), { number: 53602 });
            return { recordset: [{ invoice_id: inputs.invoice_id, status: 'paid' }] };
          },
        };
      },
    }),
  };
  delete require.cache[servicePath];
  const service = require('./payments.service');
  assert.deepEqual(await service.markInvoicePaidForTest('f1', { instance_id: 's1' }), { invoice_id: 'f1', status: 'paid' });
  assert.deepEqual(inputs, { invoice_id: 'f1', instance_id: 's1' });
  fail = true;
  await assert.rejects(service.markInvoicePaidForTest('f1', { instance_id: 's1' }), error => error.status === 409);
  await assert.rejects(service.markInvoicePaidForTest('f1', {}), error => error.status === 400);
});
