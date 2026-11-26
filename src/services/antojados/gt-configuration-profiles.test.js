'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createProfileService, validateProfile } = require('./gt-configuration-profiles');

const sample = { code: 'OPERADOR', name: 'Operador', isActive: true, permissions: ['PERMISO.CONSULTAR', 'PERMISO.EDITAR'] };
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
  return { service: createProfileService({ getDatabase: () => pool, sqlTypes }), calls };
}

test('valida campos y los cinco permisos conocidos', () => {
  assert.deepEqual(validateProfile(sample), sample);
  assert.throws(() => validateProfile({ ...sample, permissions: ['PERMISO.ADMINISTRAR'] }), { status: 400 });
  assert.throws(() => validateProfile({ ...sample, permissions: ['PERMISO.EDITAR', 'PERMISO.EDITAR'] }), { status: 400 });
  assert.throws(() => validateProfile({ ...sample, isActive: 'false' }), { status: 400 });
  assert.throws(() => validateProfile({ ...sample, name: ' ' }), { status: 400 });
});

test('lista perfiles globales y agrupa únicamente permisos activos', async () => {
  const { service, calls } = fixture([{ recordset: [
    { RoleId: '1', Code: 'OPERADOR', Name: 'Operador', IsActive: true, action_code: 'PERMISO.CONSULTAR' },
    { RoleId: '1', Code: 'OPERADOR', Name: 'Operador', IsActive: true, action_code: 'PERMISO.EDITAR' },
    { RoleId: '2', Code: 'OTRO', Name: 'Otro', IsActive: false, action_code: null },
  ] }]);
  assert.deepEqual(await service.list(), [
    { id: '1', ...sample },
    { id: '2', code: 'OTRO', name: 'Otro', isActive: false, permissions: [] },
  ]);
  assert.match(calls[0].query, /p\.is_active = 1/);
  assert.doesNotMatch(calls[0].query, /tenant_id/);
});

test('guarda perfil y permisos de forma transaccional y parametrizada', async () => {
  const { service, calls } = fixture([{}, {}]);
  const created = await service.create(sample);
  assert.match(created.id, /^[0-9a-f-]{36}$/);
  assert.deepEqual(await service.update('existing', { ...sample, permissions: [] }), {
    id: 'existing', ...sample, permissions: [],
  });
  assert.equal(calls[0].values.creating, true);
  assert.equal(calls[1].values.creating, false);
  assert.equal(calls[1].values.permissions, '[]');
  assert.match(calls[0].query, /BEGIN TRANSACTION/);
  assert.match(calls[0].query, /ROLLBACK TRANSACTION/);
  assert.match(calls[0].query, /OPENJSON\(@permissions\)/);
});

test('comunica conflictos, ausencias y fallo de conexión sin inventar resultados', async () => {
  const duplicate = Object.assign(new Error('duplicate'), { number: 2627 });
  const missing = Object.assign(new Error('missing'), { number: 51620 });
  const unexpected = new Error('connection');
  const { service } = fixture([duplicate, missing, unexpected]);
  await assert.rejects(service.create(sample), { status: 409 });
  await assert.rejects(service.update('missing', sample), { status: 404 });
  await assert.rejects(service.create(sample), unexpected);
  const noPool = createProfileService({ getDatabase: () => null, sqlTypes });
  await assert.rejects(noPool.list(), { status: 503 });
});
