'use strict';

const assert = require('node:assert/strict');
const http = require('node:http');
const test = require('node:test');
const express = require('express');
const cascade = require('../../../services/antojados/gt-cascades.service');

test('el guardado de operables exige autenticación GT y envía las reglas al servicio', async (t) => {
  const previousKey = process.env.GT_GATEWAY_KEY;
  process.env.GT_GATEWAY_KEY = 'test-key';
  const update = t.mock.method(cascade, 'updateSponsorLocations', async (id, rules) => ({ id, rules }));
  const app = express();
  app.use(express.json());
  app.use(require('./dimensiones.routes'));
  const server = http.createServer(app);
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(async () => {
    await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
    if (previousKey === undefined) delete process.env.GT_GATEWAY_KEY;
    else process.env.GT_GATEWAY_KEY = previousKey;
  });
  const url = `http://127.0.0.1:${server.address().port}/dimensiones/checked/instances/sponsor-1/dimensions`;
  const rules = [{ template_location_id: 'template-1', visible: true, enabled: true }];
  const options = { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ rules }) };
  const unauthorized = await fetch(url, options);
  assert.equal(unauthorized.status, 401);
  assert.equal(update.mock.callCount(), 0);
  const authorized = await fetch(url, { ...options, headers: { ...options.headers, 'x-atlx-gateway-key': 'test-key' } });
  assert.equal(authorized.status, 200);
  assert.deepEqual(await authorized.json(), { id: 'sponsor-1', rules });
  assert.equal(update.mock.callCount(), 1);
});
