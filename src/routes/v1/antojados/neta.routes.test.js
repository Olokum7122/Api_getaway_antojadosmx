'use strict';

const assert = require('node:assert/strict');
const { test } = require('node:test');
const express = require('express');

const servicePath = require.resolve('../../../services/antojados/netaRead.service');
const original = require.cache[servicePath];
let requested;
require.cache[servicePath] = {
  id: servicePath,
  filename: servicePath,
  loaded: true,
  exports: {
    listPlaces: async args => { requested = args; return []; },
    getReview: async id => id === 'known' ? { post_id: id, taste: 5 } : null,
    getPlaceSummary: async id => id === 'known' ? { place_id: id, criteria: [] } : null,
    getTenantSummary: async () => { throw new Error('must authenticate first'); },
  },
};
const router = require('./neta.routes');
if (original) require.cache[servicePath] = original;
else delete require.cache[servicePath];

test('Neta read routes validate input and return public data without location details', async t => {
  const app = express();
  app.use('/api/v1/antojados', router);
  const server = app.listen(0, '127.0.0.1');
  t.after(() => new Promise(resolve => server.close(resolve)));
  await new Promise(resolve => server.once('listening', resolve));
  const base = `http://127.0.0.1:${server.address().port}/api/v1/antojados/neta`;

  let response = await fetch(`${base}/places?q=foo&limit=5&offset=2`);
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { data: [], limit: 5, offset: 2 });
  assert.deepEqual(requested, { query: 'foo', limit: 5, offset: 2 });
  response = await fetch(`${base}/places?limit=101`);
  assert.equal(response.status, 400);
  response = await fetch(`${base}/reviews/known`);
  assert.deepEqual(await response.json(), { post_id: 'known', taste: 5 });
  response = await fetch(`${base}/reviews/missing`);
  assert.equal(response.status, 404);
  response = await fetch(`${base}/places/known/summary`);
  assert.deepEqual(await response.json(), { place_id: 'known', criteria: [] });
  response = await fetch(`${base}/places/missing/summary`);
  assert.equal(response.status, 404);
  response = await fetch(`${base}/tenants/known/summary`);
  assert.equal(response.status, 401);
});
