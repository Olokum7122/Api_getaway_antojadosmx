'use strict';

const assert = require('node:assert/strict');
const { test } = require('node:test');
const { createService } = require('./sponsorPublish.service');

const publishId = 'c55e293b-9656-4169-bd7f-ec93803762a2';
const assetId = 'e809b44b-37c6-4794-a6fb-2252aad72e85';
const base = { sponsorId: 'sponsor', publishId, channel: 'vas_ir', portafolioId: 1,
  assets: [{ assetId, mediaType: 'photo' }] };

function setup() {
  const calls = [];
  const info = { source_actor_id: 'actor', source_actor_type: 'user', target_context: 'post', media_type: 'image' };
  const ready = { ready: true, payload: { feedUrl: 'https://media.example.test/feed.jpg', fullUrl: 'https://media.example.test/full.jpg' } };
  const run = async (name, inputs) => {
    calls.push({ name, inputs });
    if (name.endsWith('_access')) return { output: { can: true } };
    if (name.endsWith('_recuperar')) return { recordset: [{ biz_post_id: null }] };
    return { recordset: [{ biz_post_id: 'post' }] };
  };
  const engine = {
    createMediaRequest: async input => { calls.push({ engine: input }); return { mediaId: assetId }; },
    getMediaInfo: async () => info,
    getReadyPayload: async () => ready,
    cancelMediaRequest: async (...args) => { calls.push({ cancelled: args }); },
  };
  return { calls, info, ready, engine, service: createService({ run, engine }) };
}

test('la subida se crea desde la sesión autorizada y se registra con su grupo', async () => {
  const { calls, service } = setup();
  assert.deepEqual(await service.createUpload('actor', { sponsorId: 'sponsor', publishId, mediaType: 'photo', sourceActorId: 'otro' }), { assetId });
  assert.equal(calls[0].name, 'usp_publish_sponsor_access');
  assert.equal(calls[1].engine.sourceActorId, 'actor');
  assert.equal(calls[1].engine.publishGroupId, publishId);
  assert.ok(calls[1].engine.clientReferenceId.startsWith(`${publishId}_`));
  assert.equal(calls[2].name, 'usp_publish_sponsor_upload_register');
});

test('cancela el intake si falla el registro', async () => {
  const { calls, engine } = setup();
  const service = createService({ engine, run: async name => {
    if (name.endsWith('_access')) return { output: { can: true } };
    throw new Error('registro fallido');
  } });
  await assert.rejects(service.createUpload('actor', { sponsorId: 'sponsor', publishId, mediaType: 'photo' }), /registro fallido/);
  assert.deepEqual(calls.at(-1).cancelled, [assetId, 'sponsor_publish_registration_failed']);
});

test('el borrador toma las URLs procesadas del motor y no las del cliente', async () => {
  const { service, calls } = setup();
  const result = await service.createDraft('actor', { ...base, assets: [{ ...base.assets[0], mediaUrl: 'https://evil.test/image' }] });
  assert.deepEqual(result, { bizPostId: 'post' });
  const input = calls.find(call => call.name === 'usp_publish_sponsor_borrador').inputs;
  const media = JSON.parse(input.find(row => row[0] === 'media_json')[2]);
  assert.equal(media[0].media_url, 'https://media.example.test/feed.jpg');
  assert.equal(media[0].full_url, 'https://media.example.test/full.jpg');
});

test('recupera un borrador creado sin volver a depender del motor de medios', async () => {
  const calls = [];
  const service = createService({
    run: async name => {
      calls.push(name);
      if (name.endsWith('_access')) return { output: { can: true } };
      return { recordset: [{ biz_post_id: 'draft-existente' }] };
    },
    engine: { getMediaInfo: async () => { throw new Error('el motor no debe consultarse'); } },
  });
  assert.deepEqual(await service.createDraft('actor', base), { bizPostId: 'draft-existente' });
  assert.deepEqual(calls, ['usp_publish_sponsor_access', 'usp_publish_sponsor_recuperar']);
});

test('rechaza otro actor, archivo no listo y video sin variante de video', async () => {
  const { service, calls, info, ready } = setup();
  info.source_actor_id = 'otro';
  await assert.rejects(service.createDraft('actor', base), { status: 403 });
  info.source_actor_id = 'actor';
  ready.ready = false;
  await assert.rejects(service.createDraft('actor', base), { status: 409 });
  ready.ready = true;
  info.media_type = 'video';
  await assert.rejects(service.createDraft('actor', { ...base, assets: [{ assetId, mediaType: 'video' }] }), { status: 409 });
  assert.equal(calls.filter(call => call.name === 'usp_publish_sponsor_borrador').length, 0);
});

test('rechaza medios duplicados y acceso denegado antes de crear una subida', async () => {
  const { calls, engine, service } = setup();
  await assert.rejects(service.createDraft('actor', { ...base, assets: [...base.assets, ...base.assets] }), { status: 400 });
  const denied = createService({ engine, run: async () => ({ output: { can: false } }) });
  await assert.rejects(denied.createUpload('actor', { sponsorId: 'sponsor', publishId, mediaType: 'photo' }), { status: 403 });
  assert.equal(calls.length, 0);
});

test('exige un video único para un short y solo imágenes para un evento', async () => {
  const { calls, service } = setup();
  await assert.rejects(service.createDraft('actor', { ...base, channel: 'arre', formato: 'short' }), { status: 400 });
  await assert.rejects(service.createDraft('actor', { ...base, channel: 'arre', formato: 'evento',
    assets: [{ assetId, mediaType: 'video' }] }), { status: 400 });
  assert.equal(calls.length, 0);
});

test('la consulta privada devuelve medios y los campos del borrador', async () => {
  const service = createService({ run: async (name, inputs) => {
    assert.equal(name, 'usp_publish_sponsor_borradores');
    assert.equal(inputs[0][2], 'actor');
    return { recordset: [{
      id: 'draft', status: 'draft', media_json: '[{"media_type":"photo","media_url":"https://media.example.test/a.jpg"}]',
      campos_detalle: '[{"codigo":"titulo","etiqueta":"Título","tipo":"texto","valor_texto":"Prueba"}]',
      brand_nombre: 'Negocio', brand_giro: null, brand_descripcion: null,
    }] };
  }, engine: {} });
  const result = await service.listDrafts('actor', { sponsorId: 'sponsor', channel: 'vas_ir' });
  assert.equal(result.data[0].status, 'draft');
  assert.equal(result.data[0].media.length, 1);
  assert.equal(result.data[0].campos_detalle[0].valor, 'Prueba');
  assert.deepEqual(JSON.parse(result.data[0].campos_json), { titulo: 'Prueba' });
});

test('el borrador recibe la configuración compartida de Vestuario', async t => {
  const previous = process.env.AMX_SPONSOR_VESTUARIO_ENABLED;
  process.env.AMX_SPONSOR_VESTUARIO_ENABLED = 'true';
  t.after(() => {
    if (previous === undefined) delete process.env.AMX_SPONSOR_VESTUARIO_ENABLED;
    else process.env.AMX_SPONSOR_VESTUARIO_ENABLED = previous;
  });
  const service = createService({ run: async () => ({ recordset: [{
    id: 'draft', media_json: '[]', brand_whatsapp: '521234567890',
    wardrobe_revision: 1, wardrobe_whatsapp: true, wardrobe_maps: true, wardrobe_lat: 19, wardrobe_lng: -99,
  }] }), engine: {} });
  const result = await service.listDrafts('actor', { sponsorId: 'sponsor', channel: 'vas_ir' });
  assert.deepEqual(result.data[0].brand.vestuario, { whatsapp: true, maps: true, coordinates: { lat: 19, lng: -99 } });
  assert.equal(result.data[0].brand.contacto.whatsapp, '521234567890');
  assert.equal('wardrobe_revision' in result.data[0], false);
});
