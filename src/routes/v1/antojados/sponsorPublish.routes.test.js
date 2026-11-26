'use strict';

const assert = require('node:assert/strict');
const { test } = require('node:test');
const express = require('express');

test('las nuevas rutas de borrador exigen sesión y usan la identidad autenticada', async t => {
  const sessions = require('../../../services/antojados/authSession.service');
  const service = require('../../../services/antojados/sponsorPublish.service');
  const previous = { session: sessions.requireSession, create: service.createDraft, flag: process.env.AMX_SPONSOR_DRAFT_ENABLED };
  sessions.requireSession = (req, res, next) => {
    if (!req.get('authorization')) return res.status(401).end();
    req.authUserId = 'actor-de-sesion';
    next();
  };
  let received;
  service.createDraft = async (actor, body) => { received = { actor, body }; return { bizPostId: 'draft' }; };
  process.env.AMX_SPONSOR_DRAFT_ENABLED = 'true';
  delete require.cache[require.resolve('./biz.routes')];
  const app = express();
  app.use(express.json(), require('./biz.routes'));
  const server = await new Promise(resolve => {
    const listener = app.listen(0, '127.0.0.1', () => resolve(listener));
  });
  t.after(async () => {
    await new Promise(resolve => server.close(resolve));
    sessions.requireSession = previous.session;
    service.createDraft = previous.create;
    if (previous.flag === undefined) delete process.env.AMX_SPONSOR_DRAFT_ENABLED;
    else process.env.AMX_SPONSOR_DRAFT_ENABLED = previous.flag;
    delete require.cache[require.resolve('./biz.routes')];
  });
  const url = `http://127.0.0.1:${server.address().port}/biz/publish/borradores`;
  const body = JSON.stringify({ actor: 'actor-del-cliente' });
  assert.equal((await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body })).status, 401);
  const response = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer test' }, body });
  assert.equal(response.status, 201);
  assert.equal(response.headers.get('cache-control'), 'no-store');
  assert.equal(received.actor, 'actor-de-sesion');
});
