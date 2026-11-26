'use strict';

const assert = require('node:assert/strict');
const { test } = require('node:test');
const sharedPath = require.resolve('./_shared');
const original = require.cache[sharedPath];
let state;

class Transaction {
  async begin() { state.begun = true; }
  async commit() { state.committed = true; }
  async rollback() { state.rolledBack = true; }
}
class Request {
  constructor() { this.values = {}; }
  input(key, _type, value) { this.values[key] = value; return this; }
  async query(sql) {
    if (sql.includes('sp_getapplock')) return { recordset: [{ result: 0 }] };
    if (sql.includes('SELECT username')) {
      state.identityQuery = sql;
      return { recordset: state.identity ? [state.identity] : [] };
    }
    if (sql.includes('SELECT TOP 1 1 AS taken')) return { recordset: state.taken ? [{ taken: 1 }] : [] };
    if (sql.includes('UPDATE antojados_core.auth_identities')) state.saved = this.values;
    return { recordset: [] };
  }
}
require.cache[sharedPath] = {
  id: sharedPath, filename: sharedPath, loaded: true,
  exports: { getPool: () => ({}), sql: { Transaction, Request, NVarChar: () => 'text' } },
};
const { setMissingNickname } = require('./accountCompletion.service');
if (original) require.cache[sharedPath] = original;
else delete require.cache[sharedPath];

test('completes only a missing nickname, with validation and uniqueness checks', async () => {
  state = { identity: { username: null } };
  assert.deepEqual(await setMissingNickname('user', ' Nick_1 '), { username: 'Nick_1' });
  assert.equal(state.saved.userId, 'user');
  assert.equal(state.saved.nickname, 'Nick_1');
  assert.equal(state.committed, true);
  assert.match(state.identityQuery, /instance_type = 'user'/);
  assert.match(state.identityQuery, /instance_type = 'sponsor'/);
  assert.match(state.identityQuery, /btu\.status = 'active'/);

  state = { identity: { username: null }, taken: true };
  await assert.rejects(setMissingNickname('user', 'Nick_1'), { status: 409 });
  assert.equal(state.rolledBack, true);
  assert.equal(state.saved, undefined);
  state = { identity: { username: 'existing' } };
  await assert.rejects(setMissingNickname('user', 'Nick_1'), { status: 409 });
  state = { identity: null };
  await assert.rejects(setMissingNickname('user', 'Nick_1'), { status: 403 });
  state = {};
  await assert.rejects(setMissingNickname('user', 'bad name'), { status: 400 });
  assert.equal(state.begun, undefined);
});
