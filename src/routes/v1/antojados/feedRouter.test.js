'use strict';

const assert = require('node:assert/strict');
const { test } = require('node:test');
const express = require('express');
const sql = require('mssql');

const sharedPath = require.resolve('../../../services/antojados/_shared');
const tilesPath = require.resolve('../../../services/antojados/tiles.service');
const originalShared = require.cache[sharedPath];
const originalTiles = require.cache[tilesPath];
const calls = [];
const pool = {
  request() {
    const inputs = {};
    return {
      input(name, type, value) { inputs[name] = value; return this; },
      async execute(name) {
        calls.push({ name, inputs });
        if (name === 'antojados_core.usp_portafolio_detalles' && inputs.portafolio_id === 999) {
          throw Object.assign(new Error('CATEGORIA_PORTAFOLIO_INVALIDA'), { number: 52103 });
        }
        return { recordset: [] };
      },
      async query() { return { recordset: [{ city_code: 'city-a' }, { city_code: 'city-b' }] }; },
    };
  },
};
require.cache[sharedPath] = {
  id: sharedPath, filename: sharedPath, loaded: true,
  exports: { getPool: () => pool, sql },
};
require.cache[tilesPath] = {
  id: tilesPath, filename: tilesPath, loaded: true,
  exports: { selectForPlacement: async () => null },
};
const router = require('./feedRouter');
if (originalShared) require.cache[sharedPath] = originalShared; else delete require.cache[sharedPath];
if (originalTiles) require.cache[tilesPath] = originalTiles;

test('el feed conserva la ruta legacy y envía los filtros nuevos al SP de capas', async t => {
  const app = express(); app.use(router);
  const server = app.listen(0, '127.0.0.1');
  t.after(() => new Promise(resolve => server.close(resolve)));
  await new Promise(resolve => server.once('listening', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  const get = path => fetch(base + path);

  assert.equal((await get('/feed?feed_scope=vas_ir&scope_level=mexico')).status, 200);
  assert.equal(calls.pop().name, 'antojados_core.feed_get_feed');

  assert.equal((await get('/feed?feed_scope=vas_ir&scope_level=mexico&portafolio_id=2')).status, 200);
  assert.deepEqual(calls.pop(), {
    name: 'antojados_core.feed_get_feed_capas',
    inputs: { channel: 'vas_ir', limit: 21, scope_level: 'mexico', portafolio_id: 2 },
  });

  assert.equal((await get('/feed?feed_scope=vas_ir&scope_level=mexico&capas=1')).status, 200);
  assert.equal(calls.pop().name, 'antojados_core.feed_get_feed_capas');

  assert.equal((await get('/feed?feed_scope=barrio&scope_level=zona&zone_code=z&capas=1&interes_id=7')).status, 200);
  assert.equal(calls.length, 2);
  for (const call of calls.splice(0)) {
    assert.equal(call.name, 'antojados_core.feed_get_feed_capas');
    assert.equal(call.inputs.interes_id, 7);
  }

  assert.equal((await get('/feed?feed_scope=pachanga&post_channel=neta&clase_id=3')).status, 200);
  const social = calls.pop();
  assert.equal(social.name, 'antojados_core.feed_get_feed_capas');
  assert.equal(social.inputs.post_channel, 'neta');
  assert.equal(social.inputs.clase_id, 3);

  for (const channel of ['barrio', 'desma']) {
    assert.equal((await get(`/feed?feed_scope=barrio&post_channel=${channel}`)).status, 200);
    const pata = calls.pop();
    assert.equal(pata.name, 'antojados_core.feed_get_feed_capas');
    assert.equal(pata.inputs.post_channel, channel);
  }

  assert.equal((await get('/feed?feed_scope=arre&scope_level=mexico&evento_id=event-1')).status, 200);
  const event = calls.pop();
  assert.equal(event.name, 'antojados_core.feed_get_feed_capas');
  assert.equal(event.inputs.evento_id, 'event-1');

  for (const path of [
    '/feed?feed_scope=barrio&portafolio_id=2',
    '/feed?feed_scope=arre&evento_id=x&popular=true',
    '/feed?feed_scope=arre&evento_id=x&cursor=invalid',
    '/feed?feed_scope=vas_ir&interes_id=1',
    '/feed?feed_scope=pachanga&interes_id=1&clase_id=1',
    '/feed?feed_scope=pachanga&post_channel=barrio',
    '/feed?feed_scope=barrio&post_channel=neta',
    '/feed?feed_scope=vas_ir&post_channel=desma',
    '/feed?feed_scope=vas_ir&portafolio_id=1x',
  ]) assert.equal((await get(path)).status, 400, path);
  assert.equal(calls.length, 0);

  assert.equal((await get('/capas/catalogos?tipo=portafolio')).status, 200);
  assert.equal(calls.pop().name, 'antojados_core.usp_catalogos_capas');
  assert.equal((await get('/capas/catalogos?tipo=detalles&portafolio_id=3')).status, 200);
  assert.deepEqual(calls.pop(), { name: 'antojados_core.usp_portafolio_detalles', inputs: { portafolio_id: 3 } });
  assert.equal((await get('/capas/catalogos?tipo=detalles&portafolio_id=999')).status, 400);
  calls.pop();
  for (const id of ['', '0', '1x', '2147483648']) {
    assert.equal((await get(`/capas/catalogos?tipo=detalles&portafolio_id=${id}`)).status, 400);
  }
  assert.equal((await get('/capas/catalogos?tipo=detalles')).status, 400);
  assert.equal((await get('/capas/catalogos?tipo=otro')).status, 400);
  assert.equal(calls.length, 0);
});
