'use strict';

const assert = require('node:assert/strict');
const { test } = require('node:test');

const sharedPath = require.resolve('./_shared');
const original = require.cache[sharedPath];
let calls = [];
let kind = 'user';
let surveyAvailable = false;
let sqlError = null;
class Request {
  constructor() { this.params = {}; }
  input(name, _type, value) { this.params[name] = value; return this; }
  async execute(name) {
    calls.push({ procedure: name, params: this.params });
    if (sqlError) throw sqlError;
    return { recordset: name.endsWith('request_create') ? [{ account_kind: kind, survey_available: surveyAvailable }] : [] };
  }
}
require.cache[sharedPath] = {
  id: sharedPath, filename: sharedPath, loaded: true,
  exports: { getPool: () => ({ request: () => new Request() }), sql: { NVarChar: () => 'text', Binary: () => 'binary' } },
};
const { requestDeletion, submitDeletionSurvey } = require('./accountDeletion.service');
if (original) require.cache[sharedPath] = original;
else delete require.cache[sharedPath];

test('solicita al procedimiento registrar la baja y vincular el enlace de encuesta', async () => {
  calls = []; sqlError = null; kind = 'user';
  const result = await requestDeletion('u1');
  assert.equal(result.requested, true);
  assert.match(result.survey_token, /^[A-Za-z0-9_-]{43}$/);
  assert.equal(calls[0].procedure, 'antojados_core.sp_account_deletion_request_create');
  assert.equal(calls[0].params.user_id, 'u1');
  assert.deepEqual(calls[0].params.survey_token_hash, require('node:crypto').createHash('sha256').update(result.survey_token).digest());
});

test('entrega encuesta sponsor solo si el procedimiento confirma que no hay adeudos', async () => {
  calls = []; sqlError = null; kind = 'sponsor';
  assert.deepEqual(await requestDeletion('u1'), { requested: true });
  surveyAvailable = true;
  const result = await requestDeletion('u1');
  assert.equal(result.survey_kind, 'sponsor');
  assert.match(result.survey_token, /^[A-Za-z0-9_-]{43}$/);
  kind = 'employee';
  assert.deepEqual(await requestDeletion('u1'), { requested: true });
  kind = 'user'; surveyAvailable = false;
});

test('registra encuesta con hash del enlace y comunica enlace vencido', async () => {
  calls = []; sqlError = null;
  const token = 'A'.repeat(43);
  await submitDeletionSurvey({ token, reason: 'cuenta_comprometida', comments: ' Ejemplo ' });
  assert.equal(calls[0].procedure, 'antojados_core.sp_account_deletion_survey_submit');
  assert.deepEqual(calls[0].params.token_hash, require('node:crypto').createHash('sha256').update(token).digest());
  assert.equal(calls[0].params.comments, 'Ejemplo');
  await assert.rejects(submitDeletionSurvey({ token: 'inválido', reason: 'otro' }), { status: 400 });
  sqlError = { number: 53504 };
  await assert.rejects(submitDeletionSurvey({ token, reason: 'otro' }), { status: 410 });
  sqlError = null;
});

test('comunica errores de cuenta inactiva o de base de datos', async () => {
  calls = []; sqlError = Object.assign(new Error('La cuenta ya no está activa.'), { number: 50409 });
  await assert.rejects(requestDeletion('u1'), { status: 409 });
  calls = []; sqlError = new Error('database unavailable');
  await assert.rejects(requestDeletion('u1'), /database unavailable/);
  sqlError = null;
});
