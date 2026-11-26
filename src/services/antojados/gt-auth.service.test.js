'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createGtAuthService } = require('./gt-auth.service');
const { hashPassword, hashToken, verifyPassword } = require('./gt-auth-credentials');

test('GT credentials are salted, verified and limited in length', async () => {
  await assert.rejects(hashPassword('short'), /12 caracteres/);
  const first = await hashPassword('example-password-long');
  const second = await hashPassword('example-password-long');
  assert.notEqual(first, second);
  assert.equal(await verifyPassword('example-password-long', first), true);
  assert.equal(await verifyPassword('wrong', first), false);
  assert.equal(await verifyPassword('example-password-long', 'invalid'), false);
});

test('login uses GT repository and stores only session token hash', async () => {
  const user = {
    userId: 'gt-user', instanceId: 'matrix', displayName: 'GT',
    active: true, passwordHash: await hashPassword('example-password-long'),
  };
  let saved;
  const repository = {
    async findUser(username) { return username === 'gt' ? user : null; },
    async createSession(input) { saved = input; return user.active && input.passwordHash === user.passwordHash; },
    async findSession(hash) { return saved?.tokenHash === hash ? { userId: saved.userId } : null; },
    async revokeSession(hash) { if (saved?.tokenHash === hash) saved = null; },
  };
  const service = createGtAuthService(repository);
  await assert.rejects(service.login({ username: 'unknown', password: 'bad' }), { status: 401 });
  await assert.rejects(service.login({ username: 'gt', password: 'bad' }), { status: 401 });
  const loggedIn = await service.login({ username: 'gt', password: 'example-password-long' });
  assert.equal(saved.tokenHash, hashToken(loggedIn.token));
  assert.notEqual(saved.tokenHash, loggedIn.token);
  assert.deepEqual(loggedIn.user, { userId: 'gt-user', displayName: 'GT', instanceId: 'matrix' });
  assert.deepEqual(await service.session(loggedIn.token), { userId: 'gt-user' });
  await service.logout(loggedIn.token);
  assert.equal(await service.session(loggedIn.token), null);
  user.active = false;
  await assert.rejects(service.login({ username: 'gt', password: 'example-password-long' }), { status: 401 });
});
