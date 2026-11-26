'use strict';

const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const { test } = require('node:test');

const sharedPath = require.resolve('./_shared');
const original = require.cache[sharedPath];
let record;
let passwordUpdated;

class Transaction {
  async begin() { this.record = { ...record }; this.passwordUpdated = false; }
  async commit() { record = this.record; passwordUpdated = this.passwordUpdated; }
  async rollback() {}
}

class Request {
  constructor(transaction) { this.transaction = transaction; }
  input() { return this; }
  async query(statement) {
    if (statement.includes('SELECT TOP 1 id,')) return { recordset: [this.transaction.record] };
    if (statement.includes('attempt_count = attempt_count + 1')) this.transaction.record.attempt_count++;
    if (statement.includes("status = 'expired'")) this.transaction.record.status = 'expired';
    if (statement.includes("status = 'verified'")) this.transaction.record.status = 'verified';
    if (statement.includes("status = 'used'")) this.transaction.record.status = 'used';
    if (statement.includes('UPDATE antojados_core.auth_identities')) this.transaction.passwordUpdated = true;
    return { recordset: [] };
  }
}

require.cache[sharedPath] = {
  id: sharedPath, filename: sharedPath, loaded: true,
  exports: { getPool: () => ({}), sql: { Transaction, Request, NVarChar: () => 'text' } },
};
const recovery = require('./authResolver');
if (original) require.cache[sharedPath] = original;
else delete require.cache[sharedPath];

function resetRecord() {
  record = {
    id: 'request', user_id: 'user', status: 'pending', attempt_count: 0, max_attempts: 5,
    expires_at: new Date(Date.now() + 60000),
    recovery_code_hash: createHash('sha256').update('123456').digest('hex'),
  };
  passwordUpdated = false;
}

test('invalid codes count across verify and reset and eventually lock both', async () => {
  resetRecord();
  const reset = code => recovery.resetPasswordWithRecovery({
    recovery_request_id: 'request', recovery_code: code, password_secret_ref: `sha256:${'a'.repeat(64)}`,
  });
  for (let i = 0; i < 5; i++) {
    const attempt = i % 2 ? reset('000000') : recovery.verifyPasswordRecoveryCode({ recovery_request_id: 'request', recovery_code: '000000' });
    await assert.rejects(attempt, { status: 401 });
    assert.equal(record.attempt_count, i + 1);
  }
  await assert.rejects(reset('123456'), { status: 429 });
  assert.equal(record.status, 'expired');
  await assert.rejects(recovery.verifyPasswordRecoveryCode({ recovery_request_id: 'request', recovery_code: '123456' }), { status: 410 });
  assert.equal(passwordUpdated, false);
});

test('valid recovery code resets password once; failed and expired requests cannot reset', async () => {
  resetRecord();
  const input = { recovery_request_id: 'request', recovery_code: '123456', password_secret_ref: `sha256:${'a'.repeat(64)}` };
  await recovery.verifyPasswordRecoveryCode(input);
  assert.equal(record.status, 'verified');
  await recovery.resetPasswordWithRecovery(input);
  assert.equal(record.status, 'used');
  assert.equal(passwordUpdated, true);
  await assert.rejects(recovery.resetPasswordWithRecovery(input), { status: 409 });
  resetRecord();
  record.status = 'failed';
  await assert.rejects(recovery.resetPasswordWithRecovery(input), { status: 410 });
  resetRecord();
  record.expires_at = new Date(Date.now() - 1000);
  await assert.rejects(recovery.resetPasswordWithRecovery(input), { status: 410 });
  assert.equal(record.status, 'expired');
});

test('email delivery cannot use an address different from the requested account', async () => {
  const email_hash = createHash('sha256').update('user@example.test').digest('hex');
  await assert.rejects(recovery.requestPasswordRecovery({ email_hash, email: 'other@example.test' }), { status: 400 });
  await assert.rejects(recovery.requestPasswordRecovery({ email_hash, email: '' }), { status: 400 });
});

test('reports unavailable recovery when no email transport is configured', async () => {
  const keys = [
    'PASSWORD_RECOVERY_EMAIL_WEBHOOK_URL', 'PASSWORD_RECOVERY_RESEND_API_KEY',
    'PASSWORD_RECOVERY_GOOGLE_CLIENT_ID', 'PASSWORD_RECOVERY_GOOGLE_CLIENT_SECRET',
    'PASSWORD_RECOVERY_GOOGLE_REFRESH_TOKEN', 'PASSWORD_RECOVERY_ALLOW_DIRECT_CODE',
  ];
  const original = Object.fromEntries(keys.map(key => [key, process.env[key]]));
  keys.forEach(key => delete process.env[key]);
  const warn = console.error;
  console.error = () => {};
  try {
    const email = 'user@example.test';
    const email_hash = createHash('sha256').update(email).digest('hex');
    await assert.rejects(recovery.requestPasswordRecovery({ email_hash, email }), { status: 503 });
  } finally {
    console.error = warn;
    for (const key of keys) {
      if (original[key] === undefined) delete process.env[key];
      else process.env[key] = original[key];
    }
  }
});
