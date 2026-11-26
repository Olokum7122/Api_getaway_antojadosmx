'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

test('listPlaces reads the real place identifier and preserves the mapper contract', async () => {
  const sharedPath = require.resolve('./_shared');
  const resolverPath = require.resolve('./placesResolver');
  const previousShared = require.cache[sharedPath];
  const previousResolver = require.cache[resolverPath];
  const inputs = {};
  let query;
  const request = {
    input(name, type, value) {
      inputs[name] = value;
      return this;
    },
    async query(text) {
      query = text;
      return { recordset: [{ id: 'place-1', name: 'Local', city_code: 'city-1' }] };
    },
  };
  require.cache[sharedPath] = {
    id: sharedPath,
    filename: sharedPath,
    loaded: true,
    exports: {
      getPool: () => ({ request: () => request }),
      sql: { NVarChar: () => null, Int: null },
    },
  };
  delete require.cache[resolverPath];
  try {
    const resolver = require('./placesResolver');
    const { mapPlaceList } = require('./placesMapper');
    const rows = await resolver.listPlaces({ city_code: 'city-1', category: null, limit: 10, offset: 0 });
    assert.match(query, /SELECT\s+p\.place_id\s+AS\s+id\b/i);
    assert.deepEqual(inputs, { cityCode: 'city-1', category: null, limit: 10, offset: 0 });
    assert.equal(mapPlaceList(rows)[0].placeId, 'place-1');
  } finally {
    if (previousShared) require.cache[sharedPath] = previousShared;
    else delete require.cache[sharedPath];
    if (previousResolver) require.cache[resolverPath] = previousResolver;
    else delete require.cache[resolverPath];
  }
});
