'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createGtAuthRepository } = require('./gt-auth.repository');

function fixture(results) {
  const calls = [];
  const pool = {
    request() {
      const inputs = {};
      return {
        input(name, _type, value) { inputs[name] = value; return this; },
        async query(text) { calls.push({ text, inputs }); return results.shift(); },
      };
    },
  };
  return { repo: createGtAuthRepository({ getDatabase: () => pool, sqlTypes: { NVarChar: size => size } }), calls };
}

test('session lookup rejects missing and ambiguous tokens and checks active GT employee and instance', async () => {
  const { repo, calls } = fixture([{ recordset: [] }, { recordset: [{}, {}] }]);
  assert.equal(await repo.findSession('hash'), null);
  assert.equal(await repo.findSession('hash'), null);
  assert.match(calls[0].text, /s\.ExpiresAt > SYSUTCDATETIME\(\)/);
  assert.match(calls[0].text, /e\.employment_status = N'active'/);
  assert.match(calls[0].text, /i\.is_active = 1/);
});

test('session insertion rechecks the credential and active status and binds inputs', async () => {
  const { repo, calls } = fixture([{ rowsAffected: [1] }, { rowsAffected: [0] }]);
  const input = { userId: 'gt-user', passwordHash: 'stored-hash', tokenHash: 'digest' };
  assert.equal(await repo.createSession(input), true);
  assert.equal(await repo.createSession(input), false);
  assert.equal(calls[0].inputs.passwordHash, input.passwordHash);
  assert.equal(calls[0].inputs.tokenHash, input.tokenHash);
  assert.match(calls[0].text, /u\.PasswordHash COLLATE Latin1_General_100_BIN2/);
  assert.match(calls[0].text, /e\.employment_status = N'active'/);
});

test('missing SQL pool is an explicit error', async () => {
  const repo = createGtAuthRepository({ getDatabase: () => null });
  await assert.rejects(repo.findUser('gt-user'), { status: 503, code: 'GT_DATABASE_UNAVAILABLE' });
});
