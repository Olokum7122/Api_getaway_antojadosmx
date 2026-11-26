'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { createUserService, validateInput } = require('./gt-configuration-users');

const sample = { instanceId: 'i1', employeeId: 'e1', username: 'operator', password: 'a secure password' };
const sqlTypes = { NVarChar: size => size };
function fixture(result) {
  const values = {};
  let query = '';
  const pool = { request: () => ({
    input(name, _type, value) { values[name] = value; return this; },
    async query(text) { query = text; if (result instanceof Error) throw result; return result; },
  }) };
  return {
    service: createUserService({ getDatabase: () => pool, sqlTypes, passwordHasher: async () => 'hashed' }),
    values, getQuery: () => query,
  };
}
test('valida campos y contraseña de cuenta GT', () => {
  assert.deepEqual(validateInput(sample), sample);
  assert.throws(() => validateInput({ ...sample, password: 'short' }), { status: 400 });
  assert.throws(() => validateInput({ ...sample, username: ' ' }), { status: 400 });
});
test('crea cuenta vinculada al empleado sin modificar asignaciones', async () => {
  const row = { userId: 'u1', employeeId: 'e1', instanceId: 'i1', username: 'operator' };
  const f = fixture({ recordset: [row] });
  assert.deepEqual(await f.service.create(sample), row);
  assert.equal(f.values.passwordHash, 'hashed');
  assert.equal(Object.values(f.values).includes(sample.password), false);
  assert.match(f.getQuery(), /BEGIN TRANSACTION/);
  assert.match(f.getQuery(), /ROLLBACK TRANSACTION/);
  assert.doesNotMatch(f.getQuery(), /sec_user_profile_access|sec_user_area_checked/);
});
test('reporta cuentas duplicadas o empleado inválido', async () => {
  await assert.rejects(fixture(Object.assign(new Error('duplicate'), { number: 2627 })).service.create(sample), { status: 409 });
  await assert.rejects(fixture(Object.assign(new Error('employee'), { number: 51720 })).service.create(sample), { status: 400 });
});
