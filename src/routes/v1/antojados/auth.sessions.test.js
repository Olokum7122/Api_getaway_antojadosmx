'use strict';
const assert = require('node:assert/strict');
const { test } = require('node:test');
const express = require('express');

function stub(name, exports) {
  const filename = require.resolve(name);
  require.cache[filename] = { id: filename, filename, loaded: true, exports };
}
let failIssue = false;
let loginResult = { user_id: 'user' };
let deletionCalls = 0;
stub('../../../services/antojados/accountDeletion.service', {
  async requestDeletion(userId) {
    assert.equal(userId, 'user');
    deletionCalls++;
    return { requested: true };
  },
});
stub('../../../services/antojados/auth.service', {
  async registerUser() { return { user_id: 'user' }; },
  async registerEmployeeWithInvite() { return { user_id: 'user', tenant_user_id: 'employee' }; },
  async loginUser() { return loginResult; },
});

test('solicitud de eliminación exige sesión y configuración y usa la identidad autenticada', async t => {
  const enabled = process.env.ACCOUNT_DELETION_ENABLED;
  const token = process.env.SOCIAL_DELETION_GT_TOKEN;
  t.after(() => {
    if (enabled === undefined) delete process.env.ACCOUNT_DELETION_ENABLED;
    else process.env.ACCOUNT_DELETION_ENABLED = enabled;
    if (token === undefined) delete process.env.SOCIAL_DELETION_GT_TOKEN;
    else process.env.SOCIAL_DELETION_GT_TOKEN = token;
  });
  const app = express(); app.use(express.json(), router);
  const server = app.listen(0, '127.0.0.1');
  t.after(() => new Promise(resolve => server.close(resolve)));
  await new Promise(resolve => server.once('listening', resolve));
  const url = `http://127.0.0.1:${server.address().port}/auth/account/deletion-request`;
  const call = auth => fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...(auth ? { Authorization: auth } : {}) },
    body: JSON.stringify({ user_id: 'another-user' }),
  });
  process.env.ACCOUNT_DELETION_ENABLED = 'false';
  delete process.env.SOCIAL_DELETION_GT_TOKEN;
  assert.equal((await call()).status, 401);
  assert.equal((await call('test-token')).status, 503);
  process.env.ACCOUNT_DELETION_ENABLED = 'true';
  const response = await call('test-token');
  assert.equal(response.status, 201);
  assert.equal(response.headers.get('cache-control'), 'no-store');
  assert.deepEqual(await response.json(), { requested: true });
  assert.equal(deletionCalls, 1);
});
stub('../../../services/antojados/accountCompletion.service', {
  async setMissingNickname(userId, nickname) {
    assert.equal(userId, 'user');
    return { username: nickname };
  },
});
stub('../../../services/antojados/authSession.service', {
  requireSession(req, res, next) {
    if (!req.get('Authorization')) return res.status(401).json({ error: 'Inicia sesión.' });
    req.authUserId = 'user';
    next();
  },
  async issue(userId, secret) {
    if (failIssue) throw new Error('test session failure');
    assert.equal(userId, 'user');
    assert.match(secret, /^sha256:/);
    return { access_token: 'test-token' };
  },
  bearer(header) { return header === 'Bearer test-token' ? 'test-token' : null; },
  async revoke(token) { assert.equal(token, 'test-token'); },
});
const router = require('./auth.routes');

test('register and login issue sessions; registration reports session failure and logout revokes', async t => {
  const app = express(); app.use(express.json(), router);
  const server = app.listen(0, '127.0.0.1');
  t.after(() => new Promise(resolve => server.close(resolve)));
  await new Promise(resolve => server.once('listening', resolve));
  const base = `http://127.0.0.1:${server.address().port}/auth`;
  const call = (path, body, authorization) => fetch(base + path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...(authorization ? { Authorization: authorization } : {}) },
    body: JSON.stringify(body),
  });
  const input = {
    email_hash: 'a'.repeat(64),
    password_secret_ref: `sha256:${'b'.repeat(64)}`,
    instance_type: 'user',
  };
  let response = await call('/register', input);
  assert.equal(response.status, 201);
  assert.equal((await response.json()).access_token, 'test-token');
  failIssue = true;
  response = await call('/register', input);
  assert.equal(response.status, 503);
  assert.match((await response.json()).error, /iniciar sesión antes de volver a registrarte/);
  failIssue = false;
  response = await call('/register-employee', { ...input, invite_code: 'test', display_name: 'Tester' });
  assert.equal(response.status, 400);
  response = await call('/register-employee', {
    email_hash: input.email_hash, password_secret_ref: input.password_secret_ref,
    invite_code: 'test', display_name: 'Tester',
  });
  assert.equal(response.status, 201);
  assert.equal((await response.json()).access_token, 'test-token');
  response = await call('/login', input);
  assert.equal(response.status, 200);
  assert.equal((await response.json()).access_token, 'test-token');
  loginResult = null;
  assert.equal((await call('/login', input)).status, 401);
  assert.equal((await call('/logout', {}, 'Bearer test-token')).status, 200);
  assert.equal((await call('/logout', {})).status, 401);
  assert.equal((await call('/account/nickname', { nickname: 'apodo' })).status, 401);
  response = await call('/account/nickname', { nickname: 'apodo', user_id: 'other' }, 'test-token');
  assert.equal(response.status, 200);
  assert.equal((await response.json()).username, 'apodo');
});
