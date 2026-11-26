'use strict';
const assert = require('node:assert/strict');
const { test } = require('node:test');

const sharedPath = require.resolve('./_shared');
const enginePath = require.resolve('./engineClient');
const oldShared = require.cache[sharedPath], oldEngine = require.cache[enginePath];
const calls = [];
function makeRequest() {
  const inputs = {};
  return {
    input(key, type, value) { inputs[key] = value; return this; },
    async query(query) {
      calls.push({ inputs, query });
      return { recordset: query.includes('FROM antojados_core.badges') ? [{ badge_id: 8 }] : [{ post_id: 'p1' }] };
    },
  };
}
require.cache[sharedPath] = {
  id: sharedPath, filename: sharedPath, loaded: true,
  exports: {
    sql: {
      NVarChar: () => 'nvarchar', Int: 'int', MAX: 'max',
      Transaction: class { async begin() {} async commit() {} async rollback() {} },
      Request: class { constructor() { return makeRequest(); } },
    },
    getPool: () => ({ request: makeRequest }),
    _emitEvent() {},
  },
};
require.cache[enginePath] = { id: enginePath, filename: enginePath, loaded: true, exports: {} };
const resolver = require('./postsResolver');
if (oldShared) require.cache[sharedPath] = oldShared; else delete require.cache[sharedPath];
if (oldEngine) require.cache[enginePath] = oldEngine; else delete require.cache[enginePath];

test('Publish transmite interés independiente y rechaza privados antes de escribir', async () => {
  await assert.rejects(resolver.publishSocPost({ user_id: 'u1', channel: 'barrio', badge_id: 8, visibility: 'private' }), /todavía no está disponible/);
  assert.equal(calls.length, 0);
  const result = await resolver.publishSocPost({ user_id: 'u1', channel: 'barrio', badge_id: 8, interes_id: 7, componente: 'pata', visibility: 'public' });
  assert.equal(result.post_id, 'p1');
  const call = calls.at(-1);
  assert.equal(call.inputs.interes_id, 7);
  assert.equal(call.inputs.clase_id, null);
  assert.equal(call.inputs.visibility, 'public');
  assert.match(call.query, /@interes_id = @interes_id/);
  assert.match(call.query, /@visibility = @visibility/);
});

test('Publish transmite el destino de Desma aun sin interés o clase', async () => {
  const before = calls.length;
  await assert.rejects(resolver.publishSocPost({ user_id: 'u1', channel: 'desma', feed_destino: 'otro' }), /feed_destino inválido/);
  assert.equal(calls.length, before);
  await resolver.publishSocPost({ user_id: 'u1', channel: 'desma', badge_id: 8, feed_destino: 'pata' });
  const call = calls.at(-1);
  assert.equal(call.inputs.feed_destino, 'pata');
  assert.match(call.query, /@feed_destino = @feed_destino/);
  assert.doesNotMatch(call.query, /@interes_id = @interes_id/);
});
