'use strict';

const assert = require('node:assert/strict');
const { test } = require('node:test');
const express = require('express');
const crypto = require('node:crypto');

const token = 'A'.repeat(43);
let state;
let failWrite = false;
class Transaction {
  async begin() { this.data = structuredClone(state); }
  async commit() { state = this.data; }
  async rollback() {}
}
class Request {
  constructor(owner) { this.owner = owner; this.params = {}; }
  input(name, _type, value) { this.params[name] = value; return this; }
  async query(statement) {
    const data = this.owner instanceof Transaction ? this.owner.data : state;
    if (statement.includes('SELECT s.user_id FROM antojados_core.auth_sessions')) {
      const matches = Buffer.from(data.tokenHash).equals(this.params.token_hash) && !data.revoked && data.active;
      return { recordset: matches ? [{ user_id: 'u1' }] : [] };
    }
    if (statement.includes('SELECT user_id FROM antojados_core.auth_identities')) {
      return { recordset: data.active ? [{ user_id: 'u1' }] : [] };
    }
    if (statement.includes('INSERT INTO antojados_core.account_deletion_requests')) {
      if (failWrite) throw new Error('test database failure');
      data.requests.push({ request_id: this.params.requestId, user_id: this.params.userId, account_kind: 'user',
        survey_hash: Uint8Array.from(this.params.surveyHash) });
      data.active = false;
      data.revoked = true;
      return { recordset: [{ account_kind: 'user' }] };
    }
    if (statement.includes('FROM antojados_core.account_deletion_requests r')) {
      return { recordsets: [data.requests, [{ total: data.requests.length }]] };
    }
    throw new Error('Consulta inesperada en prueba');
  }
  async execute(name) {
    if (name === 'antojados_core.sp_account_deletion_request_create') {
      if (failWrite) throw new Error('test database failure');
      if (!state.active) throw Object.assign(new Error('La cuenta ya no está activa.'), { number: 50409 });
      state.requests.push({ request_id: this.params.request_id, user_id: this.params.user_id, account_kind: 'user',
        survey_hash: Uint8Array.from(this.params.survey_token_hash) });
      state.active = false;
      state.revoked = true;
      return { recordset: [{ account_kind: 'user' }] };
    }
    if (name === 'antojados_core.sp_account_deletion_list') {
      return { recordsets: [state.requests, [{ total: state.requests.length }]] };
    }
    throw new Error(`Procedimiento inesperado en prueba: ${name}`);
  }
}
const pool = { request() { return new Request(pool); } };
const sql = { Transaction, Request, NVarChar: () => 'text', Binary: () => 'binary', Int: 'int' };
function stub(path, exports) {
  const filename = require.resolve(path);
  require.cache[filename] = { id: filename, filename, loaded: true, exports };
}
stub('../../../db', { getPool: () => pool, sql });
stub('../../../services/antojados/_shared', { getPool: () => pool, sql });
stub('../../../services/antojados/auth.service', {});
stub('../../../services/antojados/accountCompletion.service', {});
const authRouter = require('./auth.routes');
const queueRouter = require('./social-deletion-queue.routes');

test('solicitud autenticada aparece en GT y revoca sesión; fallo no inactiva', async t => {
  const previousEnabled = process.env.ACCOUNT_DELETION_ENABLED;
  const previousToken = process.env.SOCIAL_DELETION_GT_TOKEN;
  process.env.ACCOUNT_DELETION_ENABLED = 'true';
  process.env.SOCIAL_DELETION_GT_TOKEN = 'local-test';
  t.after(() => {
    if (previousEnabled === undefined) delete process.env.ACCOUNT_DELETION_ENABLED;
    else process.env.ACCOUNT_DELETION_ENABLED = previousEnabled;
    if (previousToken === undefined) delete process.env.SOCIAL_DELETION_GT_TOKEN;
    else process.env.SOCIAL_DELETION_GT_TOKEN = previousToken;
  });
  state = { active: true, revoked: false, tokenHash: crypto.createHash('sha256').update(token).digest(), requests: [] };
  // structuredClone convierte Buffer en Uint8Array.
  state.tokenHash = Uint8Array.from(state.tokenHash);
  const app = express(); app.use(express.json(), authRouter, queueRouter);
  const server = app.listen(0, '127.0.0.1');
  t.after(() => new Promise(resolve => server.close(resolve)));
  await new Promise(resolve => server.once('listening', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  const submit = () => fetch(`${base}/auth/account/deletion-request`, {
    method: 'POST', headers: { Authorization: `Bearer ${token}` },
  });
  const queue = () => fetch(`${base}/equipo/social-deletion-requests`, {
    headers: { 'x-social-deletion-token': 'local-test' },
  });
  failWrite = true;
  assert.equal((await submit()).status, 500);
  assert.equal(state.active, true);
  assert.equal(state.revoked, false);
  assert.equal(state.requests.length, 0);
  failWrite = false;
  const response = await submit();
  assert.equal(response.status, 201);
  const payload = await response.json();
  assert.match(payload.survey_token, /^[A-Za-z0-9_-]{43}$/);
  assert.deepEqual(Buffer.from(state.requests[0].survey_hash), crypto.createHash('sha256').update(payload.survey_token).digest());
  assert.equal(state.active, false);
  assert.equal(state.revoked, true);
  const pending = await (await queue()).json();
  assert.equal(pending.total, 1);
  assert.equal(pending.data[0].user_id, 'u1');
  assert.equal((await submit()).status, 401);
});
