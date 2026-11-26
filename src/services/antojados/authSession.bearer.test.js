'use strict';
const assert = require('node:assert/strict');
const { test } = require('node:test');
const { bearer } = require('./authSession.service');

test('authorization extracts only a bearer token', () => {
  const token = 'a'.repeat(43);
  assert.equal(bearer(`Bearer ${token}`), token);
  assert.equal(bearer(`bearer ${token}`), token);
  assert.equal(bearer(`Basic ${token}`), null);
  assert.equal(bearer(''), null);
  assert.equal(bearer(undefined), null);
});
