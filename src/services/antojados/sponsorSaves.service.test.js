'use strict';

const assert = require('node:assert/strict');
const { test } = require('node:test');

const sharedPath = require.resolve('./_shared');
const original = require.cache[sharedPath];
let calls = [];
let failure;
require.cache[sharedPath] = {
  id: sharedPath, filename: sharedPath, loaded: true,
  exports: {
    sql: { NVarChar: size => `nvarchar(${size})`, Bit: 'bit', Int: 'int' },
    getPool: () => ({
      request() {
        const inputs = {};
        return {
          input(key, type, value) { inputs[key] = value; return this; },
          async execute(name) {
            calls.push({ name, inputs });
            if (failure) throw failure;
            return { recordset: [{ instance_id: 'sponsor-1', saved: true }] };
          },
        };
      },
    }),
  },
};
const service = require('./sponsorSaves.service');
if (original) require.cache[sharedPath] = original;
else delete require.cache[sharedPath];

test('Morral delega a SP por usuario e instancia y traduce errores SQL', async () => {
  calls = [];
  assert.deepEqual(await service.setSaved('user-1', 'sponsor-1', true), { instance_id: 'sponsor-1', saved: true });
  assert.deepEqual(calls.pop(), {
    name: 'antojados_core.sp_sponsor_save_set',
    inputs: { user_id: 'user-1', instance_id: 'sponsor-1', saved: true },
  });
  await service.getStatus('user-1', 'sponsor-1');
  assert.equal(calls.pop().name, 'antojados_core.sp_sponsor_save_status');
  assert.deepEqual(await service.list('user-1', 10, 5), {
    data: [{ instance_id: 'sponsor-1', saved: true }], limit: 10, offset: 5,
  });
  assert.deepEqual(calls.pop().inputs, { user_id: 'user-1', limit: 10, offset: 5 });

  failure = Object.assign(new Error('SPONSOR_NO_DISPONIBLE'), { number: 52402 });
  await assert.rejects(service.setSaved('user-1', 'bad', true), error => error.status === 404);
  failure = new Error('database unavailable');
  await assert.rejects(service.getStatus('user-1', 'sponsor-1'), /database unavailable/);
  failure = undefined;
});
