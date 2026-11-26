'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const { createAccessRouter } = require('./gt-configuration-access.routes');

test('exposes employee assignments and checked areas through the internal router', async t => {
  const calls = [];
  const service = {
    async list(instance) { calls.push(['list', instance]); return []; },
    async create(instance, body) { calls.push(['create', instance, body]); return { id: 'a1' }; },
    async update(instance, id, body) { calls.push(['update', instance, id, body]); return { id }; },
    async areas(instance, id) { calls.push(['areas', instance, id]); return []; },
  };
  const app = express();
  app.use(express.json());
  app.use('/instances', createAccessRouter({ service, guard: (_req, _res, next) => next() }));
  const server = await new Promise(resolve => {
    const instance = app.listen(0, '127.0.0.1', () => resolve(instance));
  });
  t.after(() => new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve())));
  const base = `http://127.0.0.1:${server.address().port}/instances/matriz/accesses`;
  const body = { employeeId: 'e', profileId: 'p', isActive: true, areaIds: [] };
  assert.equal((await fetch(base, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })).status, 201);
  assert.deepEqual(await (await fetch(`${base}/a1/areas`)).json(), { data: [] });
  await fetch(`${base}/a1`, { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  assert.deepEqual(calls, [['create', 'matriz', body], ['areas', 'matriz', 'a1'], ['update', 'matriz', 'a1', body]]);
});
