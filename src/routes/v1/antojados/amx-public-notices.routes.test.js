'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const express = require('express');

test('avisos: valida entrada y exige clave, sesión y permiso de Atención Operativa', async () => {
  const servicePath = require.resolve('../../../services/antojados/amx-public-notices.service');
  const authPath = require.resolve('../../../services/antojados/gt-location-authorization');
  const calls = [];
  let identity = { userId: 'gt-user', instanceId: 'editorial' };
  require.cache[servicePath] = { id: servicePath, filename: servicePath, loaded: true, exports: {
    listPublic: async (...args) => ({ data: [], total: 3, args }),
    save: async (...args) => { calls.push(args); return { notice_id: 'saved' }; },
  } };
  require.cache[authPath] = { id: authPath, filename: authPath, loaded: true, exports: {
    createConfigurationAuthorizer: () => async ({ token, action, area }) => {
      if (token === 'denied') throw Object.assign(new Error('Sin permiso'), { status: 403, code: 'GT_ACCESS_DENIED' });
      if (token !== 'valid') throw Object.assign(new Error('Sesión inválida'), { status: 401, code: 'GT_SESSION_REQUIRED' });
      assert.equal(area, 'operaciones_atencion_operativa');
      assert.equal(action, 'PERMISO.EDITAR');
      return identity;
    },
  } };
  const oldKey = process.env.GT_GATEWAY_KEY;
  process.env.GT_GATEWAY_KEY = 'test-key';
  const app = express();
  app.use(express.json());
  app.use(require('./amx-public-notices.routes'));
  const server = await new Promise(resolve => {
    const listener = app.listen(0, '127.0.0.1', () => resolve(listener));
  });
  const base = `http://127.0.0.1:${server.address().port}`;
  const input = {
    notice_type: 'concurso', title: 'Aviso', body: 'Texto', starts_at: '2026-01-01T00:00:00Z',
    ends_at: '2027-01-01T00:00:00Z', status: 'published', show_pata: true, show_pachanga: false,
    destination_type: 'account', destination_feed: 'barrio', destination_post_id: null, actor_id: 'forged',
  };
  const post = (body, headers = {}) => fetch(`${base}/gt-avisos-publicos/avisos`, {
    method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body),
  });
  try {
    const list = await fetch(`${base}/avisos-publicos?type=concurso&feed=pata&limit=1&offset=2`);
    assert.equal(list.status, 200);
    assert.equal((await list.json()).total, 3);
    assert.equal((await fetch(`${base}/avisos-publicos?type=concurso&feed=pata&limit=-1`)).status, 400);
    assert.equal((await post(input)).status, 401);
    assert.equal((await post(input, { 'x-atlx-gateway-key': 'test-key' })).status, 401);
    assert.equal((await post(input, { 'x-atlx-gateway-key': 'test-key', 'x-gt-employee-session': 'denied' })).status, 403);
    const headers = { 'x-atlx-gateway-key': 'test-key', 'x-gt-employee-session': 'valid' };
    assert.equal((await post({ ...input, starts_at: '2026-02-30T00:00:00Z' }, headers)).status, 400);
    assert.equal((await post({ ...input, show_pata: 'true' }, headers)).status, 400);
    assert.equal((await post(input, headers)).status, 201);
    assert.equal(calls.length, 1);
    assert.equal(calls[0][1], 'gt-user');
  } finally {
    await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
    delete require.cache[servicePath];
    delete require.cache[authPath];
    if (oldKey === undefined) delete process.env.GT_GATEWAY_KEY; else process.env.GT_GATEWAY_KEY = oldKey;
  }
});
