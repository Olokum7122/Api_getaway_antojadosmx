'use strict';

const crypto = require('node:crypto');
const { getPool, sql } = require('../../db');

async function call(name, inputs) {
  const request = getPool('antojados').request();
  for (const [key, type, value] of inputs) request.input(key, type, value);
  const result = await request.execute(`antojados_core.${name}`);
  return result.recordset;
}

const actor = id => ['actor_user_id', sql.NVarChar(64), id];
const tribe = id => ['tribe_id', sql.NVarChar(64), id];
const page = (limit, offset) => [['limit', sql.Int, limit], ['offset', sql.Int, offset]];

module.exports = {
  registerPushDevice: async (user, sessionHash, token, platform) => (await call('sp_push_device_register', [
    actor(user), ['session_hash', sql.Binary(32), sessionHash],
    ['token', sql.NVarChar(2048), token], ['platform', sql.NVarChar(10), platform],
  ]))[0],
  list: (user, limit, offset) => call('sp_tribe_list_mine', [actor(user), ...page(limit, offset)]),
  publicForPost: (user, postId, limit, offset) => call('sp_tribe_public_post_list', [
    actor(user), ['post_id', sql.NVarChar(64), postId], ...page(limit, offset),
  ]),
  publicContent: async (user, id, scope, limit, offset, filters = {}) => {
    const rows = await call('sp_tribe_public_content_list', [
      actor(user), tribe(id), ['scope', sql.NVarChar(20), scope], ...page(limit, offset),
      ['post_channel', sql.NVarChar(30), filters.postChannel ?? null],
      ['interes_id', sql.Int, filters.interesId ?? null],
      ['clase_id', sql.Int, filters.claseId ?? null],
    ]);
    return rows.map(({ media_json, author_username, author_display_name, author_avatar_url, ...row }) => ({
      ...row,
      author: { username: author_username, display_name: author_display_name, avatar_url: author_avatar_url },
      media: JSON.parse(media_json),
    }));
  },
  publicContentSet: async (user, id, postId, action, confirmPublic = false) => (await call('sp_tribe_public_content_set', [
    actor(user), tribe(id), ['post_id', sql.NVarChar(64), postId], ['action', sql.NVarChar(10), action],
    ['confirm_public', sql.Bit, confirmPublic],
  ]))[0],
  publicPostSelections: (user, id, postIds) => call('sp_tribe_public_post_selections', [
    actor(user), tribe(id), ['post_ids_json', sql.NVarChar(sql.MAX), JSON.stringify(postIds)],
  ]),
  ownPosts: async (user, scope, visibility, limit, offset) => (await call('sp_soc_own_posts_list', [
    actor(user), ['scope', sql.NVarChar(20), scope], ['visibility', sql.NVarChar(10), visibility],
    ...page(limit, offset),
  ])).map(({ media_json, author_username, author_display_name, author_avatar_url, ...row }) => ({
    ...row,
    author: { username: author_username, display_name: author_display_name, avatar_url: author_avatar_url },
    media: JSON.parse(media_json),
  })),
  setPostChatVisibility: async (user, postId, visible) => (await call('sp_soc_post_chat_visibility_set', [
    actor(user), ['post_id', sql.NVarChar(64), postId], ['chat_visible', sql.Bit, visible],
  ]))[0],
  create: async (user, body) => (await call('sp_tribe_create', [
    actor(user), ['name', sql.NVarChar(120), body.name],
    ['description', sql.NVarChar(500), body.description ?? null], ['visibility', sql.NVarChar(10), body.visibility],
  ]))[0],
  update: async (user, id, body) => (await call('sp_tribe_update', [
    actor(user), tribe(id), ['name', sql.NVarChar(120), body.name], ['description', sql.NVarChar(500), body.description ?? null],
  ]))[0],
  members: (user, id, limit, offset) => call('sp_tribe_members_list', [actor(user), tribe(id), ...page(limit, offset)]),
  membership: async (user, id, action, target) => (await call('sp_tribe_membership_change', [
    actor(user), tribe(id), ['action', sql.NVarChar(20), action], ['target_user_id', sql.NVarChar(64), target ?? null],
  ]))[0],
  inviteNickname: async (user, id, nickname) => (await call('sp_tribe_invite_nickname', [
    actor(user), tribe(id), ['nickname', sql.NVarChar(80), nickname],
  ]))[0],
  chatList: (user, id, limit, offset, before) => call('sp_tribe_chat_list', [
    actor(user), tribe(id), ...page(limit, offset),
    ...(before == null ? [] : [['before_message_id', sql.NVarChar(64), before]]),
  ]),
  chatSend: async (user, id, clientId, body) => (await call('sp_tribe_chat_send', [
    actor(user), tribe(id), ['client_message_id', sql.NVarChar(64), clientId], ['body', sql.NVarChar(4000), body],
  ]))[0],
  unread: async user => (await call('sp_tribe_unread_list', [actor(user)])).map(row => {
    const count = Number(row.unread_count);
    if (!Number.isSafeInteger(count) || count < 0) throw new Error('Conteo de mensajes no válido.');
    return { tribe_id: row.tribe_id, unread_count: count };
  }),
  readThrough: async (user, id, messageId) => (await call('sp_tribe_read_through', [
    actor(user), tribe(id), ['message_id', sql.NVarChar(64), messageId],
  ]))[0],
  close: async (user, id) => (await call('sp_tribe_close', [actor(user), tribe(id), ['scope', sql.NVarChar(10), 'tribe']]))[0],
  transfers: user => call('sp_tribe_transfer_list', [actor(user)]),
  proposeTransfer: async (user, id, target) => (await call('sp_tribe_transfer_propose', [
    actor(user), tribe(id), ['target_user_id', sql.NVarChar(64), target],
  ]))[0],
  resolveTransfer: async (user, id, action) => (await call('sp_tribe_transfer_resolve', [
    actor(user), ['transfer_id', sql.NVarChar(64), id], ['action', sql.NVarChar(10), action],
  ]))[0],
  contactInviteCreate: async (user, id, expiresAt) => {
    const token = crypto.randomBytes(32);
    const rows = await call('sp_tribe_contact_invite_create', [
      actor(user), tribe(id), ['token', sql.VarBinary(sql.MAX), token], ['expires_at', sql.DateTime2(3), expiresAt],
    ]);
    return { ...rows[0], token: token.toString('base64url') };
  },
  contactInviteRequest: async (user, token) => (await call('sp_tribe_contact_invite_request', [
    actor(user), ['token', sql.VarBinary(sql.MAX), Buffer.from(token, 'base64url')],
  ]))[0],
  contactInviteList: (user, id, limit, offset) => call('sp_tribe_contact_invite_list', [actor(user), tribe(id), ...page(limit, offset)]),
  contactInviteReview: async (user, id, action) => (await call('sp_tribe_contact_invite_review', [
    actor(user), ['invitation_id', sql.NVarChar(64), id], ['action', sql.NVarChar(10), action],
  ]))[0],
};
