'use strict';
const assert = require('node:assert/strict');
const { test } = require('node:test');
const { createService } = require('./sponsorGallery.service');
const asset = 'd3bb54ee-3ede-4203-85ae-1cd8b71fdb47';
const revision = 'A'.repeat(64);

function setup() {
  const calls = [];
  const info = { source_actor_id: 'actor', source_actor_type: 'user', target_context: 'post', external_context_id: 'post', media_type: 'image' };
  const engine = {
    getMediaInfo: async () => info,
    getReadyPayload: async () => ({ ready: true, payload: { feedUrl: 'https://media.example/new.jpg', fullUrl: 'https://media.example/full.jpg' } }),
    createMediaRequest: async () => ({ mediaId: asset }),
    cancelMediaRequest: async (...args) => { calls.push({ cancel: args }); },
  };
  const run = async (name, inputs) => {
    calls.push({ name, inputs });
    return { recordset: name.endsWith('_get') ? [{ revision, items_json: '[]', formato: null, channel: 'vas_ir', status: 'active' }] : [] };
  };
  return { calls, info, engine, service: createService({ run, engine }) };
}

test('guarda medios existentes y solo URLs resueltas del motor para los nuevos', async () => {
  const { service, calls } = setup();
  await service.set('actor', 'post', { revision, items: [
    { mediaId: 'original', media_url: 'https://evil.example' },
    { assetId: asset, mediaType: 'photo', media_url: 'https://evil.example' },
  ] });
  const stored = JSON.parse(calls.find(call => call.name === 'usp_sponsor_gallery_set').inputs.find(input => input[0] === 'items_json')[2]);
  assert.deepEqual(stored[0], { media_id: 'original' });
  assert.equal(stored[1].media_url, 'https://media.example/new.jpg');
  assert.equal(stored[1].asset_id, asset);
});

test('rechaza archivos de otro post y galerías vacías', async () => {
  const { service, info, calls } = setup();
  await assert.rejects(service.set('actor', 'post', { revision, items: [] }), { status: 400 });
  info.external_context_id = 'otro';
  await assert.rejects(service.set('actor', 'post', { revision, items: [{ assetId: asset, mediaType: 'photo' }] }), { status: 403 });
  assert.equal(calls.some(call => call.name === 'usp_sponsor_gallery_set'), false);
});

test('cancela el intake si falla el registro autorizado de la subida', async () => {
  const { engine, calls } = setup();
  const service = createService({
    engine,
    run: async name => {
      if (name.endsWith('_get')) return { recordset: [{ revision, items_json: '[]' }] };
      throw new Error('registro fallido');
    },
  });
  await assert.rejects(service.createUpload('actor', 'post', { groupId: asset, mediaType: 'photo' }), /registro fallido/);
  assert.deepEqual(calls.at(-1).cancel, [asset, 'sponsor_gallery_registration_failed']);
});
