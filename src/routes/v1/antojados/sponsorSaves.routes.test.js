'use strict';

const assert = require('node:assert/strict');
const { test } = require('node:test');
const express = require('express');

const servicePath = require.resolve('../../../services/antojados/sponsorSaves.service');
const sessionPath = require.resolve('../../../services/antojados/authSession.service');
const originalService = require.cache[servicePath];
const originalSession = require.cache[sessionPath];
const calls = [];
require.cache[servicePath] = {
  id: servicePath, filename: servicePath, loaded: true,
  exports: {
    list: async (...args) => { calls.push(['list', ...args]); return { data: [], limit: args[1], offset: args[2] }; },
    getStatus: async (...args) => { calls.push(['status', ...args]); return { instance_id: args[1], saved: false }; },
    setSaved: async (...args) => { calls.push(['set', ...args]); return { instance_id: args[1], saved: args[2] }; },
  },
};
require.cache[sessionPath] = {
  id: sessionPath, filename: sessionPath, loaded: true,
  exports: {
    requireSession(req, res, next) {
      if (req.get('Authorization') !== 'Bearer test-session') return res.status(401).json({ error: 'Sesión requerida.' });
      req.authUserId = 'session-user';
      next();
    },
  },
};
const router = require('./sponsorSaves.routes');
if (originalService) require.cache[servicePath] = originalService;
else delete require.cache[servicePath];
if (originalSession) require.cache[sessionPath] = originalSession;
else delete require.cache[sessionPath];

test('Morral exige sesión, usa identidad autenticada y valida su contrato', async t => {
  const app = express();
  app.use(express.json(), router);
  const server = app.listen(0, '127.0.0.1');
  t.after(() => new Promise(resolve => server.close(resolve)));
  await new Promise(resolve => server.once('listening', resolve));
  const base = `http://127.0.0.1:${server.address().port}/me/sponsor-saves`;
  const auth = { Authorization: 'Bearer test-session' };

  let response = await fetch(`${base}/sponsor-1`);
  assert.equal(response.status, 401);
  assert.equal(calls.length, 0);

  response = await fetch(`${base}/sponsor-1`, {
    method: 'PUT', headers: { ...auth, 'Content-Type': 'application/json' },
    body: JSON.stringify({ saved: true, user_id: 'other-user' }),
  });
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('cache-control'), 'no-store');
  assert.deepEqual(await response.json(), { instance_id: 'sponsor-1', saved: true });
  assert.deepEqual(calls.pop(), ['set', 'session-user', 'sponsor-1', true]);

  response = await fetch(`${base}/sponsor-1`, {
    method: 'PUT', headers: { ...auth, 'Content-Type': 'application/json' },
    body: JSON.stringify({ saved: 'false' }),
  });
  assert.equal(response.status, 400);
  assert.equal(calls.length, 0);

  response = await fetch(`${base}?limit=2&offset=1`, { headers: auth });
  assert.equal(response.status, 200);
  assert.deepEqual(calls.pop(), ['list', 'session-user', 2, 1]);
  response = await fetch(`${base}?limit=101`, { headers: auth });
  assert.equal(response.status, 400);
  response = await fetch(`${base}/${'a'.repeat(65)}`, { headers: auth });
  assert.equal(response.status, 400);
  assert.equal(calls.length, 0);

  response = await fetch(`${base}/sponsor-1`, { headers: auth });
  assert.deepEqual(await response.json(), { instance_id: 'sponsor-1', saved: false });
  assert.deepEqual(calls.pop(), ['status', 'session-user', 'sponsor-1']);
});
