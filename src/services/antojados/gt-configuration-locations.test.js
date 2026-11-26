'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const { createLocationService, instanceInput, validateAreas } = require('./gt-configuration-locations');

const area = { IK: 'area', PC: 'module', DIM_CODE: 'modulo_area', LABEL: 'Área' };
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
  return { service: createLocationService({ getDatabase: () => pool, sqlTypes }), calls };
}

test('validates instances and snapshot without accepting duplicates', () => {
  assert.deepEqual(instanceInput({ code: ' MATRIZ ', name: ' Matriz ', isActive: true }), { code: 'MATRIZ', name: 'Matriz', isActive: true });
  assert.throws(() => instanceInput({ code: 'A', name: 'A', isActive: 'false' }), { status: 400 });
  assert.deepEqual(validateAreas([area]), [area]);
  assert.throws(() => validateAreas([]), { status: 400 });
  assert.throws(() => validateAreas([area, area]), { status: 400 });
  assert.throws(() => validateAreas([{ ...area, DIM_CODE: 'Área' }]), { status: 400 });
});

test('lists and creates instances for the GT owner', async () => {
  const row = { location_instancia_id: 'id', instance_code: 'MATRIZ', instance_name: 'Matriz', is_active: true };
  const { service, calls } = fixture([{ recordset: [row] }, { recordset: [row] }]);
  assert.deepEqual(await service.listInstances(), [row]);
  assert.deepEqual(await service.createInstance({ code: 'MATRIZ', name: 'Matriz', isActive: true }), row);
  assert.equal(calls[0].values.tenant, calls[1].values.tenant);
  assert.match(calls[1].query, /tenant_id/);
  assert.equal(calls[1].values.creating, true);
});

test('saves only approved areas atomically, retaining existing checks and area state', async () => {
  const row = { ik: 'area', label: 'Área' };
  const { service, calls } = fixture([{}, { recordset: [row] }]);
  assert.deepEqual(await service.saveAreas('matriz', [area]), [row]);
  assert.deepEqual(JSON.parse(calls[0].values.areas), [area]);
  assert.match(calls[0].query, /BEGIN TRANSACTION/);
  assert.match(calls[0].query, /ROLLBACK TRANSACTION/);
  assert.doesNotMatch(calls[0].query, /DELETE|sec_user_area_checked/);
  assert.match(calls[0].query, /a\.ik = n\.ik|n\.ik = a\.ik/);
});

test('reports SQL conflicts and missing connections', async () => {
  const { service } = fixture([Object.assign(new Error('conflict'), { number: 51631 })]);
  await assert.rejects(service.saveAreas('matriz', [area]), { status: 409 });
  await assert.rejects(createLocationService({ getDatabase: () => null, sqlTypes }).listInstances(), { status: 503 });
});

test('edits an area without deleting checks or changing its technical identity', async () => {
  const row = { area_location_id: 'a1', label: 'Nuevo nombre', is_active: false };
  const { service, calls } = fixture([{ recordset: [row] }]);
  assert.deepEqual(await service.updateArea('matriz', 'a1', { label: ' Nuevo nombre ', isActive: false }), row);
  assert.equal(calls[0].values.label, 'Nuevo nombre');
  assert.equal(calls[0].values.active, false);
  assert.match(calls[0].query, /a\.location_instancia_id = @instance AND i\.tenant_id = @tenant/);
  assert.doesNotMatch(calls[0].query, /DELETE|sec_user_area_checked/);
  await assert.rejects(service.updateArea('matriz', 'a1', { label: '', isActive: true }), { status: 400 });
});
