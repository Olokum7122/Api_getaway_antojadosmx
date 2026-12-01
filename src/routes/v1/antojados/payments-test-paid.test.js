'use strict';

const assert = require('node:assert/strict');
const http = require('node:http');
const test = require('node:test');
const express = require('express');
const payments = require('../../../services/antojados/payments.service');
const routePath = require.resolve('./payments.routes');

async function serverForCurrentEnv() {
  delete require.cache[routePath];
  const app = express();
  app.use(express.json());
  app.use(require('./payments.routes'));
  app.use((error, _req, res, _next) => res.status(error.status || 500).json({ error: error.message }));
  const server = http.createServer(app);
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  return server;
}

test('pago manual solo está disponible con opción de prueba fuera de producción', async (t) => {
  const old = { ...process.env };
  const original = payments.markInvoicePaidForTest;
  const servers = [];
  t.after(async () => {
    payments.markInvoicePaidForTest = original;
    delete require.cache[routePath];
    for (const server of servers) await new Promise((resolve, reject) => server.close(err => err ? reject(err) : resolve()));
    for (const key of ['NODE_ENV', 'GT_PAYMENT_TEST_ENABLED', 'GT_GATEWAY_KEY']) {
      if (old[key] === undefined) delete process.env[key];
      else process.env[key] = old[key];
    }
  });
  let call;
  payments.markInvoicePaidForTest = async (id, body) => {
    call = { id, body };
    return { invoice_id: id, status: 'paid' };
  };
  process.env.GT_GATEWAY_KEY = 'test-key';
  process.env.NODE_ENV = 'development';
  process.env.GT_PAYMENT_TEST_ENABLED = 'true';
  const server = await serverForCurrentEnv();
  servers.push(server);
  const url = `http://127.0.0.1:${server.address().port}/payments/invoices/f1/test-paid`;
  const request = headers => fetch(url, {
    method: 'POST', headers: { 'content-type': 'application/json', ...headers },
    body: JSON.stringify({ instance_id: 's1' }),
  });
  assert.equal((await request({})).status, 401);
  assert.equal(call, undefined);
  const response = await request({ 'x-atlx-gateway-key': 'test-key' });
  assert.equal(response.status, 200);
  assert.deepEqual(call, { id: 'f1', body: { instance_id: 's1' } });

  process.env.NODE_ENV = 'production';
  const productionServer = await serverForCurrentEnv();
  servers.push(productionServer);
  const blocked = await fetch(`http://127.0.0.1:${productionServer.address().port}/payments/invoices/f1/test-paid`, { method: 'POST' });
  assert.equal(blocked.status, 404);
});

test('cobranzas exige la clave interna y devuelve las instancias consultadas', async (t) => {
  const previous = process.env.GT_GATEWAY_KEY;
  const original = payments.listCollections;
  let calls = 0;
  process.env.GT_GATEWAY_KEY = 'test-key';
  payments.listCollections = async () => {
    calls += 1;
    return [{ instance_id: 's1', cuenta_id: 'u1', pending_count: 2 }];
  };
  const server = await serverForCurrentEnv();
  t.after(async () => {
    payments.listCollections = original;
    delete require.cache[routePath];
    if (previous === undefined) delete process.env.GT_GATEWAY_KEY;
    else process.env.GT_GATEWAY_KEY = previous;
    await new Promise((resolve, reject) => server.close(err => err ? reject(err) : resolve()));
  });
  const url = `http://127.0.0.1:${server.address().port}/payments/collections`;
  assert.equal((await fetch(url)).status, 401);
  assert.equal(calls, 0);
  const response = await fetch(url, { headers: { 'x-atlx-gateway-key': 'test-key' } });
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), [{ instance_id: 's1', cuenta_id: 'u1', pending_count: 2 }]);
  assert.equal(calls, 1);
});
