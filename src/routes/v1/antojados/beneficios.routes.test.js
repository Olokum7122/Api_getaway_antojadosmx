'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const sessions = require('../../../services/antojados/authSession.service');
const service = require('../../../services/antojados/beneficios.service');
const postAdminAuth = require('../../../services/antojados/postAdminAuth.service');

test('separa consulta pública de administración autenticada y valida escritura', async t => {
  const previous = { session: sessions.requireSession, public: service.listPublic, admin: service.listAdmin, save: service.save, postAdmin: postAdminAuth.requirePostAdmin };
  sessions.requireSession = (req, res, next) => {
    if (!req.get('x-test-session')) return res.status(401).end();
    req.authUserId = 'admin'; next();
  };
  const calls = [];
  postAdminAuth.requirePostAdmin = getPost => (req, res, next) => {
    if (!getPost(req)) return res.status(400).end();
    if (!req.get('x-test-post-auth')) return res.status(403).end();
    next();
  };
  service.listPublic = async city => ({ data: [{ city }] });
  service.listAdmin = async (actor, instance, post) => ({ data: [{ actor, instance, post }] });
  service.save = async (...args) => { calls.push(args); return { beneficio_id: 'saved' }; };
  delete require.cache[require.resolve('./beneficios.routes')];
  const app = express();
  app.use(express.json(), require('./beneficios.routes'));
  const server = await new Promise(resolve => {
    const listener = app.listen(0, '127.0.0.1', () => resolve(listener));
  });
  t.after(async () => {
    await new Promise(resolve => server.close(resolve));
    sessions.requireSession = previous.session;
    service.listPublic = previous.public;
    service.listAdmin = previous.admin;
    service.save = previous.save;
    postAdminAuth.requirePostAdmin = previous.postAdmin;
    delete require.cache[require.resolve('./beneficios.routes')];
  });
  const root = `http://127.0.0.1:${server.address().port}`;
  const base = `${root}/sponsors/instancia/beneficios`;
  assert.equal((await fetch(`${root}/beneficios`)).status, 400);
  assert.deepEqual(await (await fetch(`${root}/beneficios?city=123`)).json(), { data: [{ city: '123' }] });
  assert.equal((await fetch(`${base}/admin`)).status, 401);
  const headers = { 'content-type': 'application/json', 'x-test-session': 'yes', 'x-test-post-auth': 'yes' };
  assert.equal((await fetch(`${base}/admin?postId=post`, { headers: { 'x-test-session': 'yes' } })).status, 403);
  assert.equal((await fetch(`${base}/admin`, { headers })).status, 400);
  assert.deepEqual(await (await fetch(`${base}/admin?postId=post`, { headers })).json(), { data: [{ actor: 'admin', instance: 'instancia', post: 'post' }] });
  const input = { post_id: 'post', tipo: 'visita', titulo: 'Tacos', descripcion: 'Condiciones',
    desde: '2026-11-24T12:00:00.000Z', hasta: '2026-11-25T12:00:00.000Z', publicar: true };
  const response = await fetch(`${base}/admin`, { method: 'PUT', headers, body: JSON.stringify(input) });
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('cache-control'), 'no-store');
  assert.equal(calls[0][0], 'admin');
  assert.equal(calls[0][1], 'instancia');
  assert.equal(calls[0][2], null);
  assert.equal(calls[0][3].post_id, 'post');
  assert.equal((await fetch(`${base}/admin`, { method: 'PUT', headers, body: JSON.stringify({ ...input, post_id: '' }) })).status, 400);
  assert.equal((await fetch(`${base}/admin`, { method: 'PUT', headers, body: JSON.stringify({ ...input, desde: '2026-02-31T12:00:00.000Z' }) })).status, 400);
  assert.equal((await fetch(`${base}/admin`, { method: 'PUT', headers, body: JSON.stringify({ ...input, titulo: 'x'.repeat(121) }) })).status, 400);
  assert.equal(calls.length, 1);
});
