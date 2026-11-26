'use strict';

const assert = require('node:assert/strict');
const { test } = require('node:test');
const dbPath = require.resolve('../../db');
const original = require.cache[dbPath];
let nextRows = [];
let calls = [];
require.cache[dbPath] = {
  id: dbPath,
  filename: dbPath,
  loaded: true,
  exports: {
    sql: { NVarChar: () => 'text', Binary: () => 'binary' },
    getPool: () => ({
      request: () => {
        const parameters = {};
        return {
          input(name, _type, value) { parameters[name] = value; return this; },
          async query(query) { calls.push({ parameters, query }); return { recordset: nextRows }; },
        };
      },
    }),
  },
};
const sessions = require('./authSession.service');
if (original) require.cache[dbPath] = original;
else delete require.cache[dbPath];

test('session tokens are random and stored only as a hash', async () => {
  calls = [];
  nextRows = [{ expires_at: new Date('2030-01-01T00:00:00Z') }];
  const first = await sessions.issue('user-1', 'secret-ref');
  const second = await sessions.issue('user-1', 'secret-ref');
  assert.notEqual(first.access_token, second.access_token);
  assert.match(first.access_token, /^[A-Za-z0-9_-]{43}$/);
  assert.equal(calls[0].parameters.token_hash.length, 32);
  assert.notEqual(calls[0].parameters.token_hash.toString('base64url'), first.access_token);
  assert.equal(sessions.bearer(`Bearer ${first.access_token}`), first.access_token);
  assert.equal(sessions.bearer('Bearer invalid'), null);
});

test('invalid tokens are rejected without querying and valid tokens use the database', async () => {
  calls = [];
  assert.equal(await sessions.find('invalid'), null);
  assert.equal(calls.length, 0);
  nextRows = [{ user_id: 'user-1' }];
  assert.equal(await sessions.find('A'.repeat(43)), 'user-1');
  assert.match(calls[0].query, /expires_at > SYSUTCDATETIME\(\)/);
  assert.match(calls[0].query, /revoked_at IS NULL/);
  assert.match(calls[0].query, /credential_hash = HASHBYTES/);
  nextRows = [];
  assert.equal(await sessions.find('A'.repeat(43)), null);
  await assert.rejects(sessions.issue('user-1', 'wrong'), { status: 401 });
});
