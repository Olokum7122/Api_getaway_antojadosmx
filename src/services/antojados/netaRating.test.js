'use strict';
const assert = require('node:assert/strict');
const { test } = require('node:test');
const { validateRating } = require('./netaRating.service');

const valid = {
  request_id: 'df7517db-fdcb-4092-8833-30da1bdf26b1',
  place_id: 'place',
  ratings: { taste: 5 },
  position: null,
};

test('requires a valid post, local and at least one valid criterion', () => {
  assert.doesNotThrow(() => validateRating(valid, 'post'));
  for (const ratings of [{}, { taste: 0 }, { taste: 6 }, { unknown: 5 }]) {
    assert.throws(() => validateRating({ ...valid, ratings }, 'post'), { status: 400 });
  }
  assert.throws(() => validateRating(valid, ''), { status: 400 });
  assert.throws(() => validateRating({ ...valid, place_id: '' }, 'post'), { status: 400 });
});
