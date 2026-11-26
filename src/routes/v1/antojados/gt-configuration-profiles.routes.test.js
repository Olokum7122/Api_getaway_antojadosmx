'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const express = require('express');
const { createProfileRouter } = require('./gt-configuration-profiles.routes');

test('profile routes require gateway and propagate validation errors', async t => {
  const previous = process.env.GT_GATEWAY_KEY;
  process.env.GT_GATEWAY_KEY = 'test-secret';
  const app = express();
  app.use(express.json());
  const service = {
    async list() { return [{ id: 'p' }]; },
    async create() { throw Object.assign(new Error('Perfil inválido.'), { status: 400, code: 'GT_PROFILE_INVALID' }); },
    async update(id, body) { return { id, ...body }; },
  };
  app.use('/profiles', createProfileRouter({ service }));
  const server = await new Promise(resolve => {
    const instance = app.listen(0, '127.0.0.1', () => resolve(instance));
  });
  t.after(async () => {
    await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
    if (previous === undefined) delete process.env.GT_GATEWAY_KEY;
    else process.env.GT_GATEWAY_KEY = previous;
  });
  const base = `http://127.0.0.1:${server.address().port}/profiles`;
  assert.equal((await fetch(base)).status, 401);
  const headers = { 'x-atlx-gateway-key': 'test-secret', 'content-type': 'application/json' };
  assert.deepEqual(await (await fetch(base, { headers })).json(), { data: [{ id: 'p' }] });
  const invalid = await fetch(base, { method: 'POST', headers, body: '{}' });
  assert.equal(invalid.status, 400);
  assert.equal((await invalid.json()).error.code, 'GT_PROFILE_INVALID');
  const updated = await fetch(`${base}/p`, { method: 'PUT', headers, body: JSON.stringify({ name: 'Perfil' }) });
  assert.deepEqual(await updated.json(), { data: { id: 'p', name: 'Perfil' } });
});
