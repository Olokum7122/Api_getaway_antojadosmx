'use strict';
const assert = require('node:assert/strict');
const { test } = require('node:test');
const express = require('express');
function stub(name, exports) {
  const filename = require.resolve(name);
  require.cache[filename] = { id: filename, filename, loaded: true, exports };
}
let received;
stub('../../../services/antojados/authSession.service', {
  requireSession(req, res, next) {
    if (req.get('Authorization') !== 'Bearer test-token') return res.status(401).json({ error: 'unauthorized' });
    req.authUserId = 'user';
    next();
  },
});
stub('../../../services/antojados/netaRead.service', {
  async nearbyPlaces(args) {
    received = args;
    return [{ place_id: 'p', name: 'Local', distance_m: 8 }];
  },
});
stub('../../../services/antojados/netaRating.service', {});
const router = require('./neta.routes');
test('nearby selection requires a session and a valid GPS measurement', async t => {
  const app = express(); app.use(express.json(), router);
  const server = app.listen(0, '127.0.0.1');
  t.after(() => new Promise(resolve => server.close(resolve)));
  await new Promise(resolve => server.once('listening', resolve));
  const url = `http://127.0.0.1:${server.address().port}/neta/places/nearby`;
  const call = (data, token = true) => fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: 'Bearer test-token' } : {}) },
    body: JSON.stringify(data),
  });
  const input = { lat: 19, lng: -99, accuracy_m: 5 };
  assert.equal((await call(input, false)).status, 401);
  assert.equal((await call({ ...input, accuracy_m: -1 })).status, 400);
  assert.equal((await call({ ...input, lat: 91 })).status, 400);
  const response = await call(input);
  assert.equal(response.status, 200);
  assert.deepEqual(received, { lat: 19, lng: -99, accuracy: 5, limit: 30, offset: 0 });
  assert.equal((await response.json()).data[0].distance_m, 8);
});
