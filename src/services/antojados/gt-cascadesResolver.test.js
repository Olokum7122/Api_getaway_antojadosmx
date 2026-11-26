'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const shared = require('./_shared');

test('actualiza solo las reglas sponsor recibidas y rechaza entradas inválidas', async (t) => {
  const inputs = {};
  let procedure;
  const request = {
    input(name, type, value) { inputs[name] = value; return this; },
    async execute(name) { procedure = name; return { recordset: [{ updated_count: 1 }] }; },
  };
  t.mock.method(shared, 'getPool', () => ({ request: () => request }));
  delete require.cache[require.resolve('./gt-cascadesResolver')];
  const resolver = require('./gt-cascadesResolver');
  const rules = [{ template_location_id: 'template-1', visible: true, enabled: false }];

  assert.deepEqual(await resolver.updateSponsorLocations('instance-1', rules), { updated_count: 1 });
  assert.equal(procedure, 'antojados_core.sp_sys_sponsor_checked_update');
  assert.equal(inputs.instance_id, 'instance-1');
  assert.deepEqual(JSON.parse(inputs.details), rules);
  await assert.rejects(resolver.updateSponsorLocations('instance-1', []), { status: 400 });
  await assert.rejects(resolver.updateSponsorLocations('instance-1', [{ ...rules[0], visible: 'true' }]), { status: 400 });
  await assert.rejects(resolver.updateSponsorLocations('instance-1', [...rules, ...rules]), { status: 400 });
  delete require.cache[require.resolve('./gt-cascadesResolver')];
});
