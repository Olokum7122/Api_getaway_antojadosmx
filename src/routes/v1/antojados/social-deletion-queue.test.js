'use strict';

const assert = require('node:assert/strict');
const { test } = require('node:test');
const express = require('express');

const servicePath = require.resolve('../../../services/antojados/socialDeletionQueue.service');
let calls = 0;
let fail = false;
require.cache[servicePath] = {
  id: servicePath, filename: servicePath, loaded: true,
  exports: {
    async listPending(params) {
      calls++;
      if (fail) throw new Error('private database details');
      return { data: [{ user_id: 'u1' }], total: 1, ...params };
    },
    async listObligations(id) {
      return { data: [{ invoice_id: 'i1', request_id: id }] };
    },
  },
};
const router = require('./social-deletion-queue.routes');

test('bandeja interna exige secreto, valida paginación y no oculta errores', async t => {
  const previous = process.env.SOCIAL_DELETION_GT_TOKEN;
  t.after(() => {
    if (previous === undefined) delete process.env.SOCIAL_DELETION_GT_TOKEN;
    else process.env.SOCIAL_DELETION_GT_TOKEN = previous;
  });
  const app = express(); app.use(router);
  const server = app.listen(0, '127.0.0.1');
  t.after(() => new Promise(resolve => server.close(resolve)));
  await new Promise(resolve => server.once('listening', resolve));
  const url = `http://127.0.0.1:${server.address().port}/equipo/social-deletion-requests`;
  const call = (query = '', token = '') => fetch(url + query, { headers: { 'x-social-deletion-token': token } });
  delete process.env.SOCIAL_DELETION_GT_TOKEN;
  assert.equal((await call()).status, 503);
  process.env.SOCIAL_DELETION_GT_TOKEN = 'test-secret';
  assert.equal((await call()).status, 401);
  assert.equal((await call('', 'wrong')).status, 401);
  assert.equal((await call('?limit=101', 'test-secret')).status, 400);
  assert.equal((await call('?offset=2147483648', 'test-secret')).status, 400);
  assert.equal(calls, 0);
  const response = await call('?limit=20&offset=2', 'test-secret');
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('cache-control'), 'no-store');
  assert.deepEqual(await response.json(), { data: [{ user_id: 'u1' }], total: 1, limit: 20, offset: 2 });
  const obligations = `${url}/r1/obligations`;
  assert.equal((await fetch(obligations)).status, 401);
  const invoiceResponse = await fetch(obligations, { headers: { 'x-social-deletion-token': 'test-secret' } });
  assert.deepEqual(await invoiceResponse.json(), { data: [{ invoice_id: 'i1', request_id: 'r1' }] });
  fail = true;
  const failed = await call('', 'test-secret');
  assert.equal(failed.status, 500);
  assert.doesNotMatch(JSON.stringify(await failed.json()), /private database details/);
});
