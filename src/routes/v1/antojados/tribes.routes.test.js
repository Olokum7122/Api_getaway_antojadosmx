'use strict';
const assert = require('node:assert/strict');
const { test } = require('node:test');
const express = require('express');

const servicePath = require.resolve('../../../services/antojados/tribes.service');
const sessionPath = require.resolve('../../../services/antojados/authSession.service');
const originalService = require.cache[servicePath], originalSession = require.cache[sessionPath];
const calls = [];
require.cache[servicePath] = {
  id: servicePath, filename: servicePath, loaded: true,
  exports: {
    membership: async (...args) => { calls.push(['membership', ...args]); return { action: args[2] }; },
    inviteNickname: async (...args) => { calls.push(['inviteNickname', ...args]); return { action: 'invite' }; },
    publicForPost: async (...args) => { calls.push(['publicForPost', ...args]); return []; },
    publicContent: async (...args) => { calls.push(['publicContent', ...args]); return []; },
    publicContentSet: async (...args) => { calls.push(['publicContentSet', ...args]); return { action: args[3] }; },
    proposeTransfer: async (...args) => { calls.push(['propose', ...args]); return { status: 'pending' }; },
    resolveTransfer: async (...args) => { calls.push(['resolve', ...args]); return { action: args[2] }; },
  },
};
require.cache[sessionPath] = {
  id: sessionPath, filename: sessionPath, loaded: true,
  exports: { requireSession(req, res, next) {
    if (req.get('Authorization') !== 'Bearer test-session') return res.status(401).json({ error: 'Sesión requerida.' });
    req.authUserId = 'session-user'; next();
  } },
};
const router = require('./tribes.routes');
if (originalService) require.cache[servicePath] = originalService; else delete require.cache[servicePath];
if (originalSession) require.cache[sessionPath] = originalSession; else delete require.cache[sessionPath];

test('Tribus exige sesión y usa el actor de la sesión en solicitudes y transferencias', async t => {
  const app = express(); app.use(express.json(), router);
  const server = app.listen(0, '127.0.0.1');
  t.after(() => new Promise(resolve => server.close(resolve)));
  await new Promise(resolve => server.once('listening', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  const headers = { Authorization: 'Bearer test-session', 'Content-Type': 'application/json' };
  const post = (path, body, auth = true) => fetch(base + path, {
    method: 'POST', headers: auth ? headers : { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  });
  let response = await post('/tribes/t1/membership', { action: 'request' }, false);
  assert.equal(response.status, 401);
  assert.equal(calls.length, 0);
  response = await fetch(base + '/tribes/by-post/post1?limit=10&offset=2');
  assert.equal(response.status, 401);
  response = await fetch(base + '/tribes/by-post/post1?limit=10&offset=2', { headers });
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('cache-control'), 'no-store');
  assert.deepEqual(calls.pop(), ['publicForPost', 'session-user', 'post1', 10, 2]);
  response = await fetch(base + '/tribes/by-post/post1?limit=101', { headers });
  assert.equal(response.status, 400);
  assert.equal(calls.length, 0);
  response = await fetch(base + '/tribes/t1/posts?scope=barrio', { headers });
  assert.equal(response.status, 200);
  assert.equal((await response.json()).meta.filtersApplied, true);
  assert.deepEqual(calls.pop(), ['publicContent', 'session-user', 't1', 'barrio', 30, 0,
    { postChannel: null, interesId: null, claseId: null }]);
  response = await fetch(base + '/tribes/t1/posts?scope=pachanga&post_channel=neta&clase_id=12', { headers });
  assert.equal(response.status, 200);
  assert.deepEqual(calls.pop(), ['publicContent', 'session-user', 't1', 'pachanga', 30, 0,
    { postChannel: 'neta', interesId: null, claseId: 12 }]);
  for (const query of ['scope=barrio&post_channel=neta', 'scope=pachanga&interes_id=0',
    'scope=pachanga&interes_id=1&clase_id=2']) {
    response = await fetch(base + '/tribes/t1/posts?' + query, { headers });
    assert.equal(response.status, 400);
  }
  response = await fetch(base + '/tribes/t1/posts?scope=private', { headers });
  assert.equal(response.status, 400);
  response = await post('/tribes/t1/posts/p1', { action: 'add', user_id: 'other' });
  assert.equal(response.status, 200);
  assert.deepEqual(calls.pop(), ['publicContentSet', 'session-user', 't1', 'p1', 'add']);
  response = await post('/tribes/t1/posts/p1', { action: 'publish_private' });
  assert.equal(response.status, 400);
  assert.equal(calls.length, 0);
  response = await post('/tribes/t1/membership', { action: 'request', user_id: 'other' });
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('cache-control'), 'no-store');
  assert.deepEqual(calls.pop(), ['membership', 'session-user', 't1', 'request', undefined]);
  response = await post('/tribes/t1/invite-nickname', { nickname: ' amigo_1 ', user_id: 'other' }, false);
  assert.equal(response.status, 401);
  response = await post('/tribes/t1/invite-nickname', { nickname: ' amigo_1 ', user_id: 'other' });
  assert.equal(response.status, 201);
  assert.deepEqual(calls.pop(), ['inviteNickname', 'session-user', 't1', 'amigo_1']);
  response = await post('/tribes/t1/invite-nickname', { nickname: 'bad name' });
  assert.equal(response.status, 400);
  response = await post('/tribes/t1/membership', { action: 'transfer', target_user_id: 'other' });
  assert.equal(response.status, 400);
  response = await post('/tribes/t1/membership', { action: 'request', target_user_id: 'other' });
  assert.equal(response.status, 400);
  assert.equal(calls.length, 0);
  response = await post('/tribes/t1/transfers', { target_user_id: 'member', user_id: 'other' });
  assert.equal(response.status, 201);
  assert.deepEqual(calls.pop(), ['propose', 'session-user', 't1', 'member']);
  response = await post('/tribe-transfers/x1/resolve', { action: 'accept', user_id: 'other' });
  assert.equal(response.status, 200);
  assert.deepEqual(calls.pop(), ['resolve', 'session-user', 'x1', 'accept']);
});
