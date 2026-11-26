'use strict';

const assert = require('node:assert/strict');
const { test } = require('node:test');
const { deliverRecoveryCode, describeDeliveryConfiguration } = require('./passwordRecoveryDelivery');

test('sends the code and request identity to the configured email webhook', async () => {
  const oldUrl = process.env.PASSWORD_RECOVERY_EMAIL_WEBHOOK_URL;
  const oldFetch = global.fetch;
  process.env.PASSWORD_RECOVERY_EMAIL_WEBHOOK_URL = 'https://mail.example.test/recovery';
  let sent;
  global.fetch = async (url, options) => {
    sent = { url, body: JSON.parse(options.body) };
    return { ok: true, text: async () => '{"id":"message-1"}' };
  };
  try {
    const result = await deliverRecoveryCode({
      channel: 'email', target: 'user@example.test', code: '123456',
      recoveryRequestId: 'request-1', userId: 'user-1',
    });

    assert.equal(result.status, 'sent');
    assert.equal(result.providerMessageId, 'message-1');
    assert.equal(sent.body.to, 'user@example.test');
    assert.equal(sent.body.code, '123456');
    assert.equal(sent.body.recovery_request_id, 'request-1');
    assert.equal(sent.body.user_id, 'user-1');
  } finally {
    global.fetch = oldFetch;
    if (oldUrl === undefined) delete process.env.PASSWORD_RECOVERY_EMAIL_WEBHOOK_URL;
    else process.env.PASSWORD_RECOVERY_EMAIL_WEBHOOK_URL = oldUrl;
  }
});

test('Gmail OAuth sends a MIME message and does not expose credentials or codes in the result', async () => {
      const keys = [
        'PASSWORD_RECOVERY_EMAIL_WEBHOOK_URL', 'PASSWORD_RECOVERY_RESEND_API_KEY',
        'PASSWORD_RECOVERY_GOOGLE_CLIENT_ID', 'PASSWORD_RECOVERY_GOOGLE_CLIENT_SECRET',
        'PASSWORD_RECOVERY_GOOGLE_REFRESH_TOKEN',
      ];
      const oldEnv = Object.fromEntries(keys.map(key => [key, process.env[key]]));
      const oldFetch = global.fetch;
      keys.forEach(key => delete process.env[key]);
      process.env.PASSWORD_RECOVERY_GOOGLE_CLIENT_ID = 'client';
      process.env.PASSWORD_RECOVERY_GOOGLE_CLIENT_SECRET = 'secret';
      process.env.PASSWORD_RECOVERY_GOOGLE_REFRESH_TOKEN = 'refresh';
      const calls = [];
      global.fetch = async (url, options) => {
        calls.push({ url, options });
        if (calls.length === 1) return { ok: true, json: async () => ({ access_token: 'access' }) };
        return { ok: true, json: async () => ({ id: 'gmail-message' }) };
      };
      try {
        assert.equal(describeDeliveryConfiguration().email.provider, 'gmail');
        const result = await deliverRecoveryCode({ channel: 'email', target: 'user@example.test', code: '123456' });
        assert.equal(result.status, 'sent');
        assert.equal(result.providerMessageId, 'gmail-message');
        assert.equal(calls[0].url, 'https://oauth2.googleapis.com/token');
        assert.equal(calls[0].options.body.get('grant_type'), 'refresh_token');
        assert.equal(calls[1].url, 'https://gmail.googleapis.com/gmail/v1/users/me/messages/send');
        const raw = JSON.parse(calls[1].options.body).raw;
        const message = Buffer.from(raw, 'base64url').toString('utf8');
        assert.match(message, /To: user@example\.test\r\n/);
        assert.match(message, /123456/);
        assert.doesNotMatch(JSON.stringify(result), /secret|refresh|access|123456/);

        global.fetch = async () => ({ ok: false, status: 401 });
        const failure = await deliverRecoveryCode({ channel: 'email', target: 'user@example.test', code: '123456' });
        assert.equal(failure.status, 'failed');
        assert.equal(failure.error, 'OAuth de Google HTTP 401');
        assert.equal(failure.rawResponse, null);

        delete process.env.PASSWORD_RECOVERY_GOOGLE_REFRESH_TOKEN;
        assert.equal(describeDeliveryConfiguration().email.configured, false);
      } finally {
        global.fetch = oldFetch;
        for (const key of keys) {
          if (oldEnv[key] === undefined) delete process.env[key];
          else process.env[key] = oldEnv[key];
        }
      }
});
