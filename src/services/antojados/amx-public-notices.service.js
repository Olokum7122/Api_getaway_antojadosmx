'use strict';

const resolver = require('./amx-public-noticesResolver');

module.exports = {
  setAccount: (userId, actorId) => resolver.setAccount(userId, actorId),
  save: (noticeId, actorId, input) => resolver.save(noticeId, actorId, input),
  archive: (noticeId, actorId) => resolver.archive(noticeId, actorId),
  listPublic: (type, feed, limit, offset) => resolver.listPublic(type, feed, limit, offset),
  history: (limit, offset) => resolver.history(limit, offset),
  posts: (q, feed, limit, offset) => resolver.posts(q, feed, limit, offset),
};
