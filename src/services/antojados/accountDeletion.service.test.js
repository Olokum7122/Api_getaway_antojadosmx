'use strict';

const assert = require('node:assert/strict');
const { test } = require('node:test');

const sharedPath = require.resolve('./_shared');
const original = require.cache[sharedPath];
let calls = [];
let active = true;
let failWrite = false;
class Transaction {
  async begin() { calls.push('begin'); }
  async commit() { calls.push('commit'); }
  async rollback() { calls.push('rollback'); }
}
class Request {
  constructor(transaction) { this.transaction = transaction; this.params = {}; }
  input(name, _type, value) { this.params[name] = value; return this; }
  async query(query) {
    calls.push({ query, params: this.params, transaction: this.transaction });
    if (query.includes('SELECT user_id FROM')) return { recordset: active ? [{ user_id: 'u1' }] : [] };
    if (failWrite) throw new Error('database unavailable');
    return { recordset: [] };
  }
}
require.cache[sharedPath] = {
  id: sharedPath, filename: sharedPath, loaded: true,
  exports: { getPool: () => ({}), sql: { Transaction, Request, NVarChar: () => 'text' } },
};
const { requestDeletion } = require('./accountDeletion.service');
if (original) require.cache[sharedPath] = original;
else delete require.cache[sharedPath];

test('registra la solicitud y desactiva la identidad y sesiones en una transacción', async () => {
  calls = []; active = true; failWrite = false;
  assert.deepEqual(await requestDeletion('u1'), { requested: true });
  assert.equal(calls[0], 'begin');
  assert.equal(calls.at(-1), 'commit');
  const [lock, write] = calls.filter(value => typeof value === 'object');
  assert.equal(lock.params.userId, 'u1');
  assert.equal(lock.transaction, write.transaction);
  assert.match(lock.query, /UPDLOCK, HOLDLOCK/);
  assert.match(write.query, /INSERT INTO antojados_core\.account_deletion_requests/);
  assert.match(write.query, /cuenta_id = @userId AND instance_type = 'sponsor'/);
  assert.match(write.query, /status = 'inactive'/);
  assert.match(write.query, /UPDATE antojados_core\.auth_sessions/);
  assert.match(write.query, /DATEADD\(DAY, 30, @now\)/);
});

test('revierte ante cuenta inactiva o error al escribir', async () => {
  calls = []; active = false;
  await assert.rejects(requestDeletion('u1'), { status: 409 });
  assert.equal(calls.at(-1), 'rollback');
  calls = []; active = true; failWrite = true;
  await assert.rejects(requestDeletion('u1'), /database unavailable/);
  assert.equal(calls.at(-1), 'rollback');
  assert.ok(!calls.includes('commit'));
});
