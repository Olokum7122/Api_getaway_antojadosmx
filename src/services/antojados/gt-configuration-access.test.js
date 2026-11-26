'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { createAccessService, validateInput } = require('./gt-configuration-access');

const sample = { employeeId: 'e1', profileId: 'p1', isActive: true, areaIds: ['a1', 'a2'] };
const sqlTypes = { NVarChar: size => size, Bit: 'bit', MAX: -1 };
function fixture(results) {
  const calls = [];
  const pool = { request() {
    const values = {};
    return {
      input(name, _type, value) { values[name] = value; return this; },
      async query(query) {
        calls.push({ query, values });
        const result = results.shift();
        if (result instanceof Error) throw result;
        return result;
      },
    };
  } };
  return { service: createAccessService({ getDatabase: () => pool, sqlTypes }), calls };
}
test('valida empleado, perfil, estado y checks sin duplicados', () => {
  assert.deepEqual(validateInput(sample), sample);
  assert.throws(() => validateInput({ ...sample, areaIds: ['a', 'a'] }), { status: 400 });
  assert.throws(() => validateInput({ ...sample, isActive: 'false' }), { status: 400 });
  assert.throws(() => validateInput({ ...sample, employeeId: ' ' }), { status: 400 });
});
test('guarda asignaciones de empleado y checks en una transacción parametrizada', async () => {
  const { service, calls } = fixture([{}, {}]);
  const created = await service.create('instance', sample);
  assert.match(created.id, /^[0-9a-f-]{36}$/);
  await service.update('instance', created.id, { ...sample, isActive: false });
  assert.equal(calls[0].values.employee, 'e1');
  assert.equal(calls[0].values.creating, true);
  assert.equal(calls[1].values.creating, false);
  assert.equal(calls[0].values.areas, JSON.stringify(['a1', 'a2']));
  assert.match(calls[0].query, /BEGIN TRANSACTION/);
  assert.match(calls[0].query, /ROLLBACK TRANSACTION/);
  assert.match(calls[0].query, /employee_id = @employee AND instance_id = @instance/);
  assert.doesNotMatch(calls[0].query, /DELETE/);
});
test('informa conflictos, ausencias y problemas de conexión', async () => {
  const { service } = fixture([
    Object.assign(new Error('duplicate'), { number: 2627 }),
    Object.assign(new Error('missing'), { number: 51710 }),
    Object.assign(new Error('invalid'), { number: 51711 }),
  ]);
  await assert.rejects(service.create('i', sample), { status: 409 });
  await assert.rejects(service.list('i'), { status: 404 });
  await assert.rejects(service.update('i', 'x', sample), { status: 400 });
  await assert.rejects(createAccessService({ getDatabase: () => null, sqlTypes }).list('i'), { status: 503 });
});
