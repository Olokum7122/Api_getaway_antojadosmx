'use strict';
const assert = require('node:assert/strict');
const { test } = require('node:test');
const express = require('express');
const router = require('./neta.routes');

test('La Neta does not publish and rate in the same request', async t => {
  const app = express(); app.use(express.json(), router);
  const server = app.listen(0, '127.0.0.1');
  t.after(() => new Promise(resolve => server.close(resolve)));
  await new Promise(resolve => server.once('listening', resolve));
  const response = await fetch(`http://127.0.0.1:${server.address().port}/neta/reviews`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ place_id: 'local', ratings: { taste: 5 } }),
  });
  assert.equal(response.status, 404);
});
