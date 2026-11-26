'use strict';
const assert = require('node:assert/strict');
const { test } = require('node:test');
const express = require('express');
function stub(moduleName, exports) {
  const filename = require.resolve(moduleName);
  require.cache[filename] = { id: filename, filename, loaded: true, exports };
}
let received;
stub('../../../services/antojados/authSession.service', {
  requireSession(req, res, next) {
    if (req.get('Authorization') !== 'Bearer test-token') return res.status(401).json({ error: 'unauthorized' });
    req.authUserId = 'real-user';
    next();
  },
});
stub('../../../services/antojados/netaRead.service', {});
stub('../../../services/antojados/netaRating.service', {
  async ratePost(input, postId, userId) {
    received = { input, postId, userId };
    return { post_id: postId, proximity_status: 'excluded', proximity_reason: 'no_position' };
  },
});
const router = require('./neta.routes');
test('rating is a separate authenticated action on an existing post', async t => {
  const app = express(); app.use(express.json(), router);
  const server = app.listen(0, '127.0.0.1');
  t.after(() => new Promise(resolve => server.close(resolve)));
  await new Promise(resolve => server.once('listening', resolve));
  const url = `http://127.0.0.1:${server.address().port}/neta/reviews/post-1/rating`;
  const body = JSON.stringify({ user_id: 'forged', place_id: 'place-1', ratings: { taste: 5 }, position: null });
  let response = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body });
  assert.equal(response.status, 401);
  response = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer test-token' }, body });
  assert.equal(response.status, 201);
  assert.equal(received.postId, 'post-1');
  assert.equal(received.userId, 'real-user');
  assert.equal(received.input.position, null);
});
