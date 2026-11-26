'use strict';

const assert = require('node:assert/strict');
const { test } = require('node:test');
const sharedPath = require.resolve('./_shared');
const registrationPath = require.resolve('./authRegistrationShared');
const originals = [require.cache[sharedPath], require.cache[registrationPath]];
let state;

class Transaction {
  async begin() { state.begun = true; }
  async commit() { state.committed = true; }
  async rollback() { state.rolledBack = true; }
}
class Request {
  input() { return this; }
  async query(statement) {
    state.queries.push(statement);
    if (statement.includes('SELECT TOP 1 user_id, password_secret_ref')) {
      return { recordset: [{ user_id: 'u1', password_secret_ref: `sha256:${'b'.repeat(64)}`, status: 'inactive' }] };
    }
    throw new Error('No deben ejecutarse escrituras en una cuenta inactiva');
  }
}
require.cache[sharedPath] = {
  id: sharedPath, filename: sharedPath, loaded: true,
  exports: { getPool: () => ({}), randomUUID: () => 'uuid', sql: { Transaction, Request, NVarChar: () => 'text' } },
};
require.cache[registrationPath] = {
  id: registrationPath, filename: registrationPath, loaded: true,
  exports: { normalizePrivacyConsent: () => ({}), normalizeMarketingOptIn: () => false, writeConsentAudit: async () => {} },
};
const { registerSocialUser } = require('./authSocialResolver');
for (const [path, original] of [[sharedPath, originals[0]], [registrationPath, originals[1]]]) {
  if (original) require.cache[path] = original;
  else delete require.cache[path];
}

test('el registro no modifica ni crea instancias para una identidad inactiva', async () => {
  state = { queries: [] };
  await assert.rejects(registerSocialUser({
    email_hash: 'a'.repeat(64), password_secret_ref: `sha256:${'b'.repeat(64)}`, display_name: 'Usuario',
  }), { status: 409, message: /cuenta no está activa/ });
  assert.equal(state.begun, true);
  assert.equal(state.rolledBack, true);
  assert.equal(state.committed, undefined);
  assert.equal(state.queries.length, 1);
});

test('el registro admite nickname sin nombre y rechaza omitir ambos', async () => {
  const credentials = { email_hash: 'a'.repeat(64), password_secret_ref: `sha256:${'b'.repeat(64)}` };
  state = { queries: [] };
  await assert.rejects(registerSocialUser({ ...credentials, username: 'apodo', display_name: null }),
    { status: 409, message: /cuenta no está activa/ });
  assert.equal(state.begun, true);
  state = { queries: [] };
  await assert.rejects(registerSocialUser({ ...credentials, display_name: null, username: null }),
    { status: 400, message: /display_name o username/ });
  assert.equal(state.begun, undefined);
});
