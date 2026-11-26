'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const express = require('express');
const { createGtAuthInternalRouter } = require('./gt-auth-internal.routes');

test('internal GT authentication requires the gateway key and preserves service failures', async t => {
  const oldKey = process.env.GT_GATEWAY_KEY;
  process.env.GT_GATEWAY_KEY = 'test-secret';
  let loginCalls = 0;
  const token = 'A'.repeat(43);
  const service = {
    async login(body) {
      loginCalls += 1;
      if (body.username !== 'gt') throw Object.assign(new Error('Credenciales incorrectas.'), { status: 401, code: 'GT_INVALID_CREDENTIALS' });
      return { token, user: { userId: 'gt-user' } };
    },
    async session(value) { return value === token ? { userId: 'gt-user' } : null; },
    async logout(value) { assert.equal(value, token); },
  };
  const app = express();
  app.use(express.json());
  app.use('/auth', createGtAuthInternalRouter({ service }));
  const server = await new Promise(resolve => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  t.after(async () => {
    await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
    if (oldKey === undefined) delete process.env.GT_GATEWAY_KEY;
    else process.env.GT_GATEWAY_KEY = oldKey;
  });
  const base = `http://127.0.0.1:${server.address().port}/auth`;
  const post = (path, body, key) => fetch(`${base}${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...(key ? { 'x-atlx-gateway-key': key } : {}) },
    body: JSON.stringify(body),
  });

  assert.equal((await post('/login', { username: 'gt' })).status, 401);
  assert.equal(loginCalls, 0);
  const denied = await post('/login', { username: 'other' }, 'test-secret');
  assert.equal(denied.status, 401);
  assert.equal((await denied.json()).error.code, 'GT_INVALID_CREDENTIALS');
  const login = await post('/login', { username: 'gt' }, 'test-secret');
  assert.equal(login.status, 200);
  assert.equal(login.headers.get('cache-control'), 'no-store');
  assert.equal((await login.json()).token, token);
  assert.equal((await post('/session', { token: 'bad' }, 'test-secret')).status, 401);
  assert.deepEqual(await (await post('/session', { token }, 'test-secret')).json(), { user: { userId: 'gt-user' } });
  assert.equal((await post('/logout', { token }, 'test-secret')).status, 204);
  for (let i = 0; i < 8; i += 1) {
    assert.equal((await post('/login', { username: 'other' }, 'test-secret')).status, 401);
  }
  assert.equal((await post('/login', { username: 'other' }, 'test-secret')).status, 401);
  assert.equal((await post('/login', { username: 'OTHER' }, 'test-secret')).status, 429);
  for (let i = 0; i < 12; i += 1) {
    assert.equal((await post('/login', { username: 'gt' }, 'test-secret')).status, 200);
  }
});

test('login failure limit expires and service failures do not count as bad credentials', async t => {
  let time = 0;
  const service = {
    async login({ username }) {
      if (username === 'unavailable') throw Object.assign(new Error('database unavailable'), { status: 503 });
      throw Object.assign(new Error('Credenciales incorrectas.'), { status: 401 });
    },
  };
  const app = express();
  app.use(express.json());
  app.use('/auth', createGtAuthInternalRouter({ service, guard: (_req, _res, next) => next(), now: () => time }));
  const server = await new Promise(resolve => {
    const instance = app.listen(0, '127.0.0.1', () => resolve(instance));
  });
  t.after(() => new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve())));
  const post = username => fetch(`http://127.0.0.1:${server.address().port}/auth/login`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username }),
  });
  for (let i = 0; i < 10; i += 1) assert.equal((await post('blocked')).status, 401);
  assert.equal((await post('blocked')).status, 429);
  for (let i = 0; i < 11; i += 1) assert.equal((await post('unavailable')).status, 503);
  time += 15 * 60 * 1000;
  assert.equal((await post('blocked')).status, 401);
});

test('concurrent attempts cannot bypass the account limit', async t => {
  const pending = [];
  let allStarted;
  const started = new Promise(resolve => { allStarted = resolve; });
  const service = {
    login() {
      return new Promise((resolve, reject) => {
        pending.push(reject);
        if (pending.length === 10) allStarted();
      });
    },
  };
  const app = express();
  app.use(express.json());
  app.use('/auth', createGtAuthInternalRouter({ service, guard: (_req, _res, next) => next() }));
  const server = await new Promise(resolve => {
    const instance = app.listen(0, '127.0.0.1', () => resolve(instance));
  });
  t.after(() => new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve())));
  const post = () => fetch(`http://127.0.0.1:${server.address().port}/auth/login`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username: 'operator' }),
  });
  const requests = Array.from({ length: 10 }, post);
  await started;
  assert.equal((await post()).status, 429);
  for (const reject of pending) reject(Object.assign(new Error('Credenciales incorrectas.'), { status: 401 }));
  assert.deepEqual((await Promise.all(requests)).map(response => response.status), Array(10).fill(401));
  assert.equal((await post()).status, 429);
});

