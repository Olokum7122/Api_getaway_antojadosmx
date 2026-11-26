'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const router = require('./hipercatalogo.routes');

test('exige sesión para consultar el formato publicado', async t => {
  const app = express();
  app.use(router);
  const server = await new Promise(resolve => {
    const listener = app.listen(0, '127.0.0.1', () => resolve(listener));
  });
  t.after(() => new Promise(resolve => server.close(resolve)));
  const response = await fetch(`http://127.0.0.1:${server.address().port}/hipercatalogo/post-sponsor`);
  assert.equal(response.status, 401);
});

test('el borrador está protegido por sesión cuando se habilita', async t => {
  const previous = process.env.AMX_POST_HIPERCAMPOS_ENABLED;
  const previousBadges = process.env.AMX_SPONSOR_BADGE_CATALOG_ENABLED;
  process.env.AMX_POST_HIPERCAMPOS_ENABLED = 'true';
  process.env.AMX_SPONSOR_BADGE_CATALOG_ENABLED = 'true';
  delete require.cache[require.resolve('./hipercatalogo.routes')];
  const enabled = require('./hipercatalogo.routes');
  if (previous === undefined) delete process.env.AMX_POST_HIPERCAMPOS_ENABLED;
  else process.env.AMX_POST_HIPERCAMPOS_ENABLED = previous;
  if (previousBadges === undefined) delete process.env.AMX_SPONSOR_BADGE_CATALOG_ENABLED;
  else process.env.AMX_SPONSOR_BADGE_CATALOG_ENABLED = previousBadges;
  delete require.cache[require.resolve('./hipercatalogo.routes')];
  const app = express();
  app.use(express.json(), enabled);
  const server = await new Promise(resolve => {
    const listener = app.listen(0, '127.0.0.1', () => resolve(listener));
  });
  t.after(() => new Promise(resolve => server.close(resolve)));
  const url = `http://127.0.0.1:${server.address().port}/hipercatalogo/posts/post-1/borrador`;
  assert.equal((await fetch(url)).status, 401);
  assert.equal((await fetch(url.replace('/borrador', '/badges'))).status, 401);
  assert.equal((await fetch(`http://127.0.0.1:${server.address().port}/hipercatalogo/post-sponsor/versiones/11`)).status, 401);
  assert.equal((await fetch(url, { method: 'PUT', headers: { 'content-type': 'application/json' }, body: '{}' })).status, 401);
  assert.equal((await fetch(url.replace('/borrador', '/publicar'), {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}'
  })).status, 401);
});

test('consulta una versión sponsor publicada y rechaza versiones inválidas', async t => {
  const sessions = require('../../../services/antojados/authSession.service');
  const service = require('../../../services/antojados/hipercatalogo.service');
  const previousSession = sessions.requireSession;
  const previousQuery = service.consultarVersion;
  const previousFlag = process.env.AMX_POST_HIPERCAMPOS_ENABLED;
  const calls = [];
  sessions.requireSession = (_req, _res, next) => next();
  service.consultarVersion = async (formato, version) => {
    calls.push({ formato, version });
    return { formato: { version }, campos: [] };
  };
  process.env.AMX_POST_HIPERCAMPOS_ENABLED = 'true';
  delete require.cache[require.resolve('./hipercatalogo.routes')];
  const enabled = require('./hipercatalogo.routes');
  t.after(() => {
    sessions.requireSession = previousSession;
    service.consultarVersion = previousQuery;
    if (previousFlag === undefined) delete process.env.AMX_POST_HIPERCAMPOS_ENABLED;
    else process.env.AMX_POST_HIPERCAMPOS_ENABLED = previousFlag;
    delete require.cache[require.resolve('./hipercatalogo.routes')];
  });

  const app = express();
  app.use(enabled);
  const server = await new Promise(resolve => {
    const listener = app.listen(0, '127.0.0.1', () => resolve(listener));
  });
  t.after(() => new Promise(resolve => server.close(resolve)));
  const url = `http://127.0.0.1:${server.address().port}/hipercatalogo/post-sponsor/versiones`;
  const response = await fetch(`${url}/11`);
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('cache-control'), 'no-store');
  assert.deepEqual(await response.json(), { formato: { version: 11 }, campos: [] });
  for (const version of ['0', '01', '-1', '2147483648']) {
    assert.equal((await fetch(`${url}/${version}`)).status, 400);
  }
  assert.deepEqual(calls, [{ formato: 'post_sponsor', version: 11 }]);
});

test('requiere contraseña confirmada antes de leer o modificar el post', async t => {
  const sessions = require('../../../services/antojados/authSession.service');
  const auth = require('../../../services/antojados/postAdminAuth.service');
  const fields = require('../../../services/antojados/postHipercampos.service');
  const previous = { session: sessions.requireSession, verify: auth.verifyPassword, middleware: auth.requirePostAdmin,
    get: fields.get, save: fields.save, flag: process.env.AMX_POST_HIPERCAMPOS_ENABLED };
  sessions.requireSession = (req, _res, next) => { req.authUserId = 'admin'; next(); };
  auth.verifyPassword = async (_req, _post, password) => {
    if (password !== 'valid') throw Object.assign(new Error('Contraseña incorrecta.'), { status: 403 });
  };
  auth.requirePostAdmin = () => (req, res, next) => req.get('x-confirmed') === 'yes' ? next() : res.status(403).end();
  fields.get = async () => ({ post: {}, instancias: [] });
  fields.save = async () => ({ revision: 1 });
  process.env.AMX_POST_HIPERCAMPOS_ENABLED = 'true';
  delete require.cache[require.resolve('./hipercatalogo.routes')];
  const app = express();
  app.use(express.json(), require('./hipercatalogo.routes'));
  const server = await new Promise(resolve => {
    const listener = app.listen(0, '127.0.0.1', () => resolve(listener));
  });
  t.after(async () => {
    await new Promise(resolve => server.close(resolve));
    sessions.requireSession = previous.session;
    auth.verifyPassword = previous.verify;
    auth.requirePostAdmin = previous.middleware;
    fields.get = previous.get;
    fields.save = previous.save;
    if (previous.flag === undefined) delete process.env.AMX_POST_HIPERCAMPOS_ENABLED;
    else process.env.AMX_POST_HIPERCAMPOS_ENABLED = previous.flag;
    delete require.cache[require.resolve('./hipercatalogo.routes')];
  });
  const root = `http://127.0.0.1:${server.address().port}/hipercatalogo/posts/post`;
  const headers = { 'content-type': 'application/json' };
  assert.equal((await fetch(`${root}/borrador`)).status, 403);
  assert.equal((await fetch(`${root}/borrador`, { method: 'PUT', headers, body: '{}' })).status, 403);
  assert.equal((await fetch(`${root}/autorizar`, { method: 'POST', headers, body: JSON.stringify({ password_secret_ref: 'wrong' }) })).status, 403);
  assert.equal((await fetch(`${root}/autorizar`, { method: 'POST', headers, body: JSON.stringify({ password_secret_ref: 'valid' }) })).status, 200);
  assert.equal((await fetch(`${root}/borrador`, { headers: { 'x-confirmed': 'yes' } })).status, 200);
});
