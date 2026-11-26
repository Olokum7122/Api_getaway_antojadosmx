'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const express = require('express');
const { createLocationRouter } = require('./gt-configuration-locations.routes');

test('location routes preserve instance and approved areas and expose validation errors', async t => {
  const calls = [];
  const service = {
    async listInstances() { return [{ location_instancia_id: 'matriz' }]; },
    async createInstance(body) { calls.push(['create', body]); return body; },
    async updateInstance(id, body) { calls.push(['update', id, body]); return body; },
    async listAreas(id) { return [{ instance: id }]; },
    async saveAreas(id, areas) {
      if (!Array.isArray(areas)) throw Object.assign(new Error('Áreas inválidas.'), { status: 400, code: 'GT_LOCATION_INVALID' });
      calls.push(['areas', id, areas]);
      return areas;
    },
  };
  const app = express();
  app.use(express.json());
  app.use('/locations', createLocationRouter({ service, guard: (_req, _res, next) => next() }));
  const server = await new Promise(resolve => {
    const instance = app.listen(0, '127.0.0.1', () => resolve(instance));
  });
  t.after(() => new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve())));
  const base = `http://127.0.0.1:${server.address().port}/locations/instances`;
  assert.deepEqual(await (await fetch(base)).json(), { data: [{ location_instancia_id: 'matriz' }] });
  const headers = { 'content-type': 'application/json' };
  const approved = [{ IK: 'a', PC: 'm', DIM_CODE: 'modulo_area', LABEL: 'Área' }];
  const saved = await fetch(`${base}/matriz/areas`, { method: 'PUT', headers, body: JSON.stringify({ areas: approved }) });
  assert.deepEqual(await saved.json(), { data: approved });
  assert.deepEqual(calls, [['areas', 'matriz', approved]]);
  const invalid = await fetch(`${base}/matriz/areas`, { method: 'PUT', headers, body: '{}' });
  assert.equal(invalid.status, 400);
});
