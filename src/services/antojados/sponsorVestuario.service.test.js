'use strict';

const assert = require('node:assert/strict');
const { test } = require('node:test');
const { createService } = require('./sponsorVestuario.service');

test('guarda coordenadas con la ciudad y zona resueltas, tras autorizar al actor', async () => {
  const calls = [];
  const service = createService({
    run: async (name, inputs) => {
      calls.push({ name, inputs });
      if (name === 'usp_sponsor_vestuario_get') return { recordset: [{ revision: 0 }] };
      return { recordset: [{ place_id: 'place' }] };
    },
    resolveGeo: async () => ({ context: { deviceResolved: true, deviceInCoverage: true, cityCode: 'city', zoneCode: 'zone' } }),
  });
  assert.deepEqual(await service.setLocation('actor', 'post', { lat: 19, lng: -99 }), { id: 'place' });
  assert.deepEqual(calls.map(call => call.name), ['usp_sponsor_vestuario_get', 'usp_sponsor_ubicacion_guardar']);
  assert.equal(calls[1].inputs.find(input => input[0] === 'city_code')[2], 'city');
  assert.equal(calls[1].inputs.find(input => input[0] === 'zone_code')[2], 'zone');
});

test('no guarda la ubicación si Geo no identifica una zona cubierta', async () => {
  const calls = [];
  const service = createService({
    run: async name => { calls.push(name); return { recordset: [{ revision: 0 }] }; },
    resolveGeo: async () => ({ context: { deviceResolved: true, deviceInCoverage: false } }),
  });
  await assert.rejects(service.setLocation('actor', 'post', { lat: 19, lng: -99 }), { status: 400 });
  assert.deepEqual(calls, ['usp_sponsor_vestuario_get']);
});

test('Mi Chamba consulta y guarda para la instancia autorizada usando el mismo Geo', async () => {
  const calls = [];
  const service = createService({
    run: async (name, inputs) => {
      calls.push({ name, inputs });
      return { recordset: [{ place_id: name.endsWith('_set') ? 'place' : null }] };
    },
    resolveGeo: async () => ({ context: { deviceResolved: true, deviceInCoverage: true, cityCode: 'city', zoneCode: 'zone' } }),
  });
  assert.deepEqual(await service.getInstanceLocation('actor', 'sponsor'), { place: null });
  assert.deepEqual(await service.setInstanceLocation('actor', 'sponsor', { lat: 19, lng: -99 }), { id: 'place' });
  assert.deepEqual(calls.map(call => call.name), ['usp_sponsor_ubicacion_instancia_get', 'usp_sponsor_ubicacion_instancia_get', 'usp_sponsor_ubicacion_instancia_set']);
  assert.equal(calls[2].inputs.find(input => input[0] === 'instance_id')[2], 'sponsor');
});
