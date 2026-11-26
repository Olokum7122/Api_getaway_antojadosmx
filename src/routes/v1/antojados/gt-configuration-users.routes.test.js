'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const { createUserRouter } = require('./gt-configuration-users.routes');

test('requires the internal gateway before creating an employee account', async t => {
  const previous = process.env.GT_GATEWAY_KEY;
  process.env.GT_GATEWAY_KEY = 'test-key';
  t.after(() => { if (previous === undefined) delete process.env.GT_GATEWAY_KEY; else process.env.GT_GATEWAY_KEY = previous; });
  let calls = 0;
  const service = { async create(body) { calls++; return { userId: 'u1', employeeId: body.employeeId }; } };
  const app = express();
  app.use(express.json());
  app.use('/users', createUserRouter({ service }));
  const server = await new Promise(resolve => {
    const instance = app.listen(0, '127.0.0.1', () => resolve(instance));
  });
  t.after(() => new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve())));
  const url = `http://127.0.0.1:${server.address().port}/users`;
  const body = JSON.stringify({ employeeId: 'e1', password: 'a secure password' });
  let response = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body });
  assert.equal(response.status, 401);
  assert.equal(calls, 0);
  response = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json', 'x-atlx-gateway-key': 'test-key' }, body });
  assert.equal(response.status, 201);
  assert.equal(response.headers.get('cache-control'), 'no-store');
  assert.deepEqual(await response.json(), { data: { userId: 'u1', employeeId: 'e1' } });
  assert.equal(calls, 1);
});
