'use strict';

const assert = require('node:assert/strict');
const { createHash, randomUUID } = require('node:crypto');
const { test } = require('node:test');

const sharedPath = require.resolve('./_shared');
const deliveryPath = require.resolve('./passwordRecoveryDelivery');
const originalShared = require.cache[sharedPath];
const originalDelivery = require.cache[deliveryPath];
const store = { identity: null, request: null, sent: null, password: null };
const hash = value => createHash('sha256').update(value).digest('hex');
const pool = {};

class Transaction {
  async begin() { this.data = structuredClone(store); }
  async commit() { Object.assign(store, this.data); }
  async rollback() {}
}

class Request {
  constructor(target) { this.target = target; this.params = {}; }
  input(name, type, value) { this.params[name] = value; return this; }
  async query(statement) {
    const data = this.target instanceof Transaction ? this.target.data : store;
    if (statement.includes("OBJECT_ID(N'antojados_core.auth_password_recovery'")) return { recordset: [] };
    if (statement.includes('FROM antojados_core.auth_identities WITH')) {
      return { recordset: data.identity?.email_hash === this.params.emailHash ? [data.identity] : [] };
    }
    if (statement.includes('FROM antojados_core.auth_identities ai')) {
      const matches = data.identity?.email_hash === this.params.emailHash
        && data.identity.status === 'active'
        && data.password === this.params.passwordSecretRef;
      return { recordset: matches ? [data.identity] : [] };
    }
    if (statement.includes('SELECT TOP 1 created_at')) return { recordset: [] };
    if (statement.includes('INSERT INTO antojados_core.auth_password_recovery\n')) {
      data.request = {
        id: this.params.id, user_id: this.params.user_id,
        recovery_code_hash: this.params.recoveryCodeHash, status: 'pending',
        attempt_count: 0, max_attempts: 5, expires_at: new Date(Date.now() + 900000),
      };
      return { recordset: [] };
    }
    if (statement.includes('INSERT INTO antojados_core.auth_password_recovery_delivery_log')) {
      data.request.delivery_status = this.params.status;
      return { recordset: [] };
    }
    if (statement.includes('SELECT TOP 1 id,')) {
      return { recordset: data.request?.id === this.params.id ? [data.request] : [] };
    }
    if (statement.includes('attempt_count = attempt_count + 1')) data.request.attempt_count++;
    else if (statement.includes("status = 'expired'")) data.request.status = 'expired';
    else if (statement.includes("status = 'verified'")) data.request.status = 'verified';
    else if (statement.includes("status = 'used'")) data.request.status = 'used';
    else if (statement.includes('UPDATE antojados_core.auth_identities')) data.password = this.params.passwordSecretRef;
    else throw new Error('Consulta no contemplada en prueba aislada');
    return { recordset: [] };
  }
}
pool.request = () => new Request(pool);

require.cache[sharedPath] = {
  id: sharedPath, filename: sharedPath, loaded: true,
  exports: { getPool: () => pool, randomUUID, sql: { Transaction, Request, NVarChar: () => 'text', MAX: -1 } },
};
require.cache[deliveryPath] = {
  id: deliveryPath, filename: deliveryPath, loaded: true,
  exports: {
    normalizeChannel: () => 'email',
    resolveTarget: ({ email }) => ({ target: email, masked: 'us***@example.test' }),
    isDirectCodeAllowed: () => false,
    describeDeliveryConfiguration: () => ({ email: { configured: true } }),
    deliverRecoveryCode: async input => {
      store.sent = input;
      return { status: 'sent', provider: 'gmail', providerMessageId: 'message' };
    },
  },
};
const recovery = require('./authResolver');
if (originalShared) require.cache[sharedPath] = originalShared; else delete require.cache[sharedPath];
if (originalDelivery) require.cache[deliveryPath] = originalDelivery; else delete require.cache[deliveryPath];

test('solicitud, entrega y restablecimiento funcionan juntos y el código no se reutiliza', async () => {
  const email = 'user@example.test';
  const oldPassword = `sha256:${'b'.repeat(64)}`;
  Object.assign(store, { identity: { user_id: 'user', status: 'active', email_hash: hash(email) }, request: null, sent: null, password: oldPassword });
  const login = password_secret_ref => recovery.loginUser({ email_hash: hash(email), password_secret_ref });
  assert.equal((await login(oldPassword)).user_id, 'user');
  const result = await recovery.requestPasswordRecovery({ email_hash: hash(email), email });
  assert.equal(result.delivery_status, 'accepted');
  assert.equal(result.recovery_code, null);
  assert.equal(store.sent.target, email);
  assert.equal(store.sent.recoveryRequestId, result.recovery_request_id);
  assert.match(store.sent.code, /^\d{6}$/);
  assert.equal(store.request.delivery_status, 'sent');
  const password = `sha256:${'a'.repeat(64)}`;
  const input = { recovery_request_id: result.recovery_request_id, recovery_code: store.sent.code, password_secret_ref: password, password_confirm_secret_ref: password };
  await assert.rejects(recovery.resetPasswordWithRecovery({ ...input, recovery_code: 'wrong' }), { status: 401 });
  assert.equal(store.request.attempt_count, 1);
  await recovery.resetPasswordWithRecovery(input);
  assert.equal(store.password, password);
  assert.equal(store.request.status, 'used');
  assert.equal(await login(oldPassword), null);
  assert.equal((await login(password)).user_id, 'user');
  await assert.rejects(recovery.resetPasswordWithRecovery(input), { status: 409 });
});

test('no envía códigos cuando correo y hash no coinciden ni para cuentas inexistentes', async () => {
  const email = 'user@example.test';
  Object.assign(store, { identity: { user_id: 'user', status: 'active', email_hash: hash(email) }, request: null, sent: null, password: null });
  await assert.rejects(recovery.requestPasswordRecovery({ email_hash: hash(email), email: 'other@example.test' }), { status: 400 });
  assert.equal(store.sent, null);
  const response = await recovery.requestPasswordRecovery({ email_hash: hash('missing@example.test'), email: 'missing@example.test' });
  assert.equal(response.delivery_status, 'accepted');
  assert.equal(store.sent, null);
  assert.equal(store.request, null);
});
