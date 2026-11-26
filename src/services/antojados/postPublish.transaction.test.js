'use strict';

const assert = require('node:assert/strict');
const { test } = require('node:test');

const sharedPath = require.resolve('./_shared');
const enginePath = require.resolve('./engineClient');
const oldShared = require.cache[sharedPath];
const oldEngine = require.cache[enginePath];
let state;

class Transaction {
  constructor(pool) { assert.equal(pool, poolStub); }
  async begin() { state.steps.push('begin'); }
  async commit() { state.steps.push('commit'); }
  async rollback() { state.steps.push('rollback'); }
}

class Request {
  constructor(transaction) {
    assert.ok(transaction instanceof Transaction);
    this.inputs = {};
  }
  input(key, type, value) { this.inputs[key] = value; return this; }
  async query(query) {
    if (query.includes('usp_publish_')) {
      state.steps.push('create');
      if (state.missingId) return { recordset: [{}] };
      return { recordset: [{ post_id: 'p1', biz_post_id: 'p1' }] };
    }
    if (query.includes('_post_media_attach')) {
      state.steps.push(`attach:${this.inputs.media_url}`);
      if (this.inputs.media_url === state.failUrl) throw new Error('attach failed');
      return {};
    }
    throw new Error('Consulta inesperada');
  }
}

const poolStub = {
  request() {
    return {
      input() { return this; },
      async query() { return { recordset: [{ badge_id: 8, badge: 'EVENTO' }] }; },
    };
  },
};

require.cache[sharedPath] = {
  id: sharedPath, filename: sharedPath, loaded: true,
  exports: {
    sql: { Transaction, Request, NVarChar: () => 'nvarchar', Int: 'int', MAX: 'max' },
    getPool: () => poolStub,
    _emitEvent() { state.steps.push('event'); },
  },
};
require.cache[enginePath] = { id: enginePath, filename: enginePath, loaded: true, exports: {} };
const { publishSocPost } = require('./postsResolver');
const { publishBizPost } = require('./bizResolver');
if (oldShared) require.cache[sharedPath] = oldShared; else delete require.cache[sharedPath];
if (oldEngine) require.cache[enginePath] = oldEngine; else delete require.cache[enginePath];

for (const [label, publish, args] of [
  ['social', publishSocPost, { user_id: 'u1', channel: 'barrio', badge_id: 8 }],
  ['sponsor', publishBizPost, { sponsor_id: 's1', channel: 'vasir', feed_type: 'card', badge_id: 8 }],
]) {
  test(`${label}: confirma post y galería antes del evento`, async () => {
    state = { steps: [] };
    await publish({ ...args, media_gallery: ['first', 'second'] });
    assert.deepEqual(state.steps, ['begin', 'create', 'attach:first', 'attach:second', 'commit', 'event']);
  });

  test(`${label}: revierte si falla el segundo medio`, async () => {
    state = { steps: [], failUrl: 'second' };
    await assert.rejects(publish({ ...args, media_gallery: ['first', 'second'] }), /attach failed/);
    assert.deepEqual(state.steps, ['begin', 'create', 'attach:first', 'attach:second', 'rollback']);
  });

  test(`${label}: rechaza medios incompletos sin crear el post`, async () => {
    state = { steps: [] };
    await assert.rejects(publish({ ...args, media_url: 'fallback', media_gallery: ['first', {}] }), /Falta URL/);
    assert.deepEqual(state.steps, []);
  });

  test(`${label}: revierte si la creación no devuelve ID`, async () => {
    state = { steps: [], missingId: true };
    await assert.rejects(publish(args), /confirmar la creación/);
    assert.deepEqual(state.steps, ['begin', 'create', 'rollback']);
  });

  test(`${label}: conserva el medio legacy sin galería`, async () => {
    state = { steps: [] };
    await publish({ ...args, media_url: 'legacy' });
    assert.deepEqual(state.steps, ['begin', 'create', 'attach:legacy', 'commit', 'event']);
  });
}
