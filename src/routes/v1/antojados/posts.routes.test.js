'use strict';

const assert = require('node:assert/strict');
const { test } = require('node:test');
const express = require('express');

const servicePath = require.resolve('../../../services/antojados/posts.service');
const sessionPath = require.resolve('../../../services/antojados/authSession.service');
const oldService = require.cache[servicePath], oldSession = require.cache[sessionPath];
const calls = [];
require.cache[servicePath] = {
  id: servicePath, filename: servicePath, loaded: true,
  exports: { createPost: async body => { calls.push(body); return { post_id: 'p1' }; } },
};
require.cache[sessionPath] = {
  id: sessionPath, filename: sessionPath, loaded: true,
  exports: { requireSession: (req, res, next) => {
    if (req.headers.authorization !== 'Bearer test') return res.status(401).json({ error: 'Sesión requerida' });
    req.authUserId = 'owner';
    next();
  } },
};
const router = require('./posts.routes');
if (oldService) require.cache[servicePath] = oldService; else delete require.cache[servicePath];
if (oldSession) require.cache[sessionPath] = oldSession; else delete require.cache[sessionPath];

test('Publish privado exige la sesión del autor y conserva la ruta pública', async t => {
  const app = express(); app.use(express.json(), router);
  const server = app.listen(0, '127.0.0.1');
  t.after(() => new Promise(resolve => server.close(resolve)));
  await new Promise(resolve => server.once('listening', resolve));
  const url = `http://127.0.0.1:${server.address().port}/posts`;
  const send = (body, authenticated) => fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...(authenticated ? { Authorization: 'Bearer test' } : {}) },
    body: JSON.stringify(body),
  });
  const body = { user_id: 'owner', channel: 'barrio', badge_id: 8, visibility: 'private' };
  assert.equal((await send(body, false)).status, 401);
  assert.equal((await send({ ...body, user_id: 'other' }, true)).status, 403);
  assert.equal(calls.length, 0);
  assert.equal((await send(body, true)).status, 201);
  assert.equal(calls.at(-1).visibility, 'private');
  assert.equal((await send({ ...body, visibility: 'public' }, false)).status, 201);
  assert.equal(calls.at(-1).visibility, 'public');
});
