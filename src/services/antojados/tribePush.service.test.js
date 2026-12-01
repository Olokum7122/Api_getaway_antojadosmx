'use strict';

const assert = require('node:assert/strict');
const { test } = require('node:test');
const authPath = require.resolve('google-auth-library');
const previous = require.cache[authPath];
require.cache[authPath] = {
  id: authPath, filename: authPath, loaded: true,
  exports: { GoogleAuth: class {
    async getClient() { return { getAccessToken: async () => ({ token: 'access' }) }; }
  } },
};
const { send } = require('./tribePush.service');
if (previous) require.cache[authPath] = previous; else delete require.cache[authPath];

test('FCM envía aviso genérico y distingue token inválido de errores temporales', async () => {
  const originalFetch = global.fetch;
  const originalError = console.error;
  const requests = [];
  let status = 200;
  let errorCode = '';
  console.error = () => {};
  global.fetch = async (url, options) => {
    requests.push({ url, options });
    return {
      ok: status === 200, status,
      json: async () => ({ error: { details: [
        { '@type': 'type.googleapis.com/google.firebase.fcm.v1.FcmError', errorCode },
      ] } }),
    };
  };
  try {
    assert.equal(await send('test-project', 'device-token'), 'sent');
    const body = JSON.parse(requests[0].options.body);
    assert.deepEqual(body.message.notification, { title: 'AntojadosMX', body: 'Tienes un mensaje nuevo.' });
    assert.equal(body.message.token, 'device-token');
    assert.equal(body.message.data, undefined);
    status = 404; errorCode = 'UNREGISTERED';
    assert.equal(await send('test-project', 'device-token'), 'invalid');
    status = 503; errorCode = 'UNAVAILABLE';
    assert.equal(await send('test-project', 'device-token'), 'retry');
    status = 403; errorCode = 'SENDER_ID_MISMATCH';
    assert.equal(await send('test-project', 'device-token'), 'retry');
    status = 400; errorCode = 'INVALID_ARGUMENT';
    assert.equal(await send('test-project', 'device-token'), 'failed');
  } finally {
    global.fetch = originalFetch;
    console.error = originalError;
  }
});
