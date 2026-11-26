'use strict';

const assert = require('node:assert/strict');
const { test } = require('node:test');
const { createService } = require('./sponsorLogo.service');

const id = 'd3bb54ee-3ede-4203-85ae-1cd8b71fdb47';
const logoUrl = 'https://media.example.test/media/logo/full.png';

function setup() {
  const calls = [];
  const info = { source_actor_id: 'admin', source_actor_type: 'user', target_context: 'sponsor_logo', media_type: 'image' };
  const ready = { ready: true, payload: { fullUrl: logoUrl } };
  const run = async (name, inputs) => {
    calls.push({ name, inputs });
    return { recordset: [{ revision: name.endsWith('_get') ? 0 : 1 }] };
  };
  const service = createService({ run, engine: { getMediaInfo: async () => info, getReadyPayload: async () => ready } });
  return { service, calls, info, ready };
}

test('guarda exclusivamente la variante de logo devuelta por Media Engine', async () => {
  const { service, calls } = setup();
  assert.deepEqual(await service.set('admin', 'post', { assetId: id, revision: 0, logoUrl: 'https://evil.test/image.png' }),
    { logoUrl, revision: 1 });
  assert.equal(calls[0].name, 'usp_sponsor_logo_admin_get');
  assert.equal(calls[1].name, 'usp_sponsor_logo_admin_set');
  assert.equal(calls[1].inputs.find(input => input[0] === 'logo_url')[2], logoUrl);
});

test('rechaza media de otro actor, otro contexto, no lista o sin PNG', async () => {
  const { service, calls, info, ready } = setup();
  info.source_actor_id = 'otro';
  await assert.rejects(service.set('admin', 'post', { assetId: id, revision: 0 }), { status: 400 });
  info.source_actor_id = 'admin';
  info.target_context = 'post';
  await assert.rejects(service.set('admin', 'post', { assetId: id, revision: 0 }), { status: 400 });
  info.target_context = 'sponsor_logo';
  ready.ready = false;
  await assert.rejects(service.set('admin', 'post', { assetId: id, revision: 0 }), { status: 409 });
  ready.ready = true;
  ready.payload.fullUrl = 'https://media.example.test/full.jpg';
  await assert.rejects(service.set('admin', 'post', { assetId: id, revision: 0 }), { status: 409 });
  assert.ok(calls.every(call => call.name === 'usp_sponsor_logo_admin_get'));
});

test('la subida nace del servidor y se registra para el actor y post autorizados', async () => {
  const calls = [];
  const engine = {
    createMediaRequest: async input => { calls.push(input); return { mediaId: id }; },
  };
  const run = async (name, inputs) => {
    calls.push({ name, inputs });
    return { recordset: [{ revision: 0 }] };
  };
  const service = createService({ run, engine });
  await assert.rejects(service.createUpload('admin', 'post', { rightsConfirmed: false }), { status: 400 });
  assert.equal(calls.length, 0);
  assert.deepEqual(await service.createUpload('admin', 'post', { rightsConfirmed: true, sourceActorId: 'otro' }), { assetId: id });
  assert.equal(calls[0].name, 'usp_sponsor_logo_admin_get');
  assert.equal(calls[1].sourceActorId, 'admin');
  assert.equal(calls[1].targetContext, 'sponsor_logo');
  assert.equal(calls[2].name, 'usp_sponsor_logo_upload_register');
  assert.deepEqual(calls[2].inputs.map(input => input[2]), ['admin', 'post', id]);
});

test('si falla el registro de la subida se cancela el intake y se informa el fallo', async () => {
  const cancelled = [];
  const service = createService({
    run: async name => {
      if (name.endsWith('_get')) return { recordset: [{ revision: 0 }] };
      throw new Error('registro fallido');
    },
    engine: {
      createMediaRequest: async () => ({ mediaId: id }),
      cancelMediaRequest: async (...args) => { cancelled.push(args); },
    },
  });
  await assert.rejects(service.createUpload('admin', 'post', { rightsConfirmed: true }), /registro fallido/);
  assert.deepEqual(cancelled, [[id, 'sponsor_logo_registration_failed']]);
});
