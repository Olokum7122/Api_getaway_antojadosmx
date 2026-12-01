'use strict';

const { Router } = require('express');
const sessions = require('../../../services/antojados/authSession.service');
const service = require('../../../services/antojados/tribes.service');

const router = Router();
router.use(['/tribes', '/tribe-transfers', '/tribe-contact-invites'], sessions.requireSession, (req, res, next) => {
  res.set('Cache-Control', 'no-store');
  next();
});

const text = (value, max) => typeof value === 'string' && value.trim().length > 0 && value.length <= max;
const validId = value => text(value, 64);
function pagination(query) {
  const limit = Number(query.limit ?? 30), offset = Number(query.offset ?? 0);
  if (!Number.isInteger(limit) || limit < 1 || limit > 100 || !Number.isInteger(offset) || offset < 0 || offset > 2147483647)
    return null;
  return { limit, offset };
}
function send(res, promise, status = 200, meta = null) {
  promise.then(data => res.status(status).json(meta ? { data, meta } : { data })).catch(error => {
    const code = error.number;
    const statusCode = [52600, 52800, 53101, 53404, 53702].includes(code) ? 400
      : code === 53703 ? 401
      : [52601, 52603, 52803, 53103, 53405].includes(code) ? 403
        : [52604, 52804, 53104, 53408].includes(code) ? 404
          : [52609, 52809, 53109, 53406, 53407].includes(code) ? 409 : 500;
    if (statusCode === 500) console.error('[tribes] Error de servicio:', error);
    res.status(statusCode).json({ error: statusCode === 500 ? 'No se pudo completar la operación de tribus.' : error.message });
  });
}
function bad(res) { return res.status(400).json({ error: 'Datos de tribu inválidos.' }); }
function validDetails(body) {
  return text(body?.name, 120) && (body.description == null || (typeof body.description === 'string' && body.description.length <= 500));
}

router.patch('/posts/:postId/chat-visibility', sessions.requireSession, (req, res) => {
  res.set('Cache-Control', 'no-store');
  if (!validId(req.params.postId) || typeof req.body?.visible !== 'boolean') return bad(res);
  return send(res, service.setPostChatVisibility(req.authUserId, req.params.postId, req.body.visible));
});
router.get('/tribes', (req, res) => {
  const p = pagination(req.query); if (!p) return bad(res);
  return send(res, service.list(req.authUserId, p.limit, p.offset));
});
router.get('/tribes/unread', (req, res) => {
  return send(res, service.unread(req.authUserId));
});
router.get('/tribes/own-posts', (req, res) => {
  const p = pagination(req.query);
  if (!p || !['barrio', 'pachanga'].includes(req.query.scope) ||
      !['public', 'private'].includes(req.query.visibility)) return bad(res);
  return send(res, service.ownPosts(req.authUserId, req.query.scope, req.query.visibility, p.limit, p.offset));
});
router.post('/tribes/push-devices', (req, res) => {
  if (!text(req.body?.token, 2048) || !['android', 'ios'].includes(req.body?.platform)) return bad(res);
  return send(res, service.registerPushDevice(req.authUserId, req.authSessionHash, req.body.token, req.body.platform));
});
router.get('/tribes/by-post/:postId', (req, res) => {
  const p = pagination(req.query); if (!validId(req.params.postId) || !p) return bad(res);
  return send(res, service.publicForPost(req.authUserId, req.params.postId, p.limit, p.offset));
});
router.post('/tribes', (req, res) => {
  if (!validDetails(req.body) || !['public', 'private'].includes(req.body.visibility)) return bad(res);
  return send(res, service.create(req.authUserId, req.body), 201);
});
router.patch('/tribes/:id', (req, res) => {
  if (!validId(req.params.id) || !validDetails(req.body)) return bad(res);
  return send(res, service.update(req.authUserId, req.params.id, req.body));
});
router.get('/tribes/:id/members', (req, res) => {
  const p = pagination(req.query); if (!validId(req.params.id) || !p) return bad(res);
  return send(res, service.members(req.authUserId, req.params.id, p.limit, p.offset));
});
router.get('/tribes/:id/posts', (req, res) => {
  const p = pagination(req.query);
  if (!validId(req.params.id) || !p || !['barrio', 'pachanga'].includes(req.query.scope)) return bad(res);
  const { post_channel: postChannel, interes_id: interesId, clase_id: claseId } = req.query;
  const channels = req.query.scope === 'barrio' ? ['barrio', 'desma'] : ['pachanga', 'neta', 'desma'];
  const positiveId = value => typeof value === 'string' && /^[1-9]\d*$/.test(value) && Number(value) <= 2147483647;
  if ((postChannel != null && !channels.includes(postChannel)) ||
      (interesId != null && !positiveId(interesId)) || (claseId != null && !positiveId(claseId)) ||
      (interesId != null && claseId != null)) return bad(res);
  return send(res, service.publicContent(req.authUserId, req.params.id, req.query.scope, p.limit, p.offset, {
    postChannel: postChannel ?? null, interesId: interesId == null ? null : Number(interesId),
    claseId: claseId == null ? null : Number(claseId),
  }), 200, { filtersApplied: true });
});
router.post('/tribes/:id/post-selections', (req, res) => {
  const ids = req.body?.post_ids;
  if (!validId(req.params.id) || !Array.isArray(ids) || ids.length > 30 ||
      ids.some(id => !validId(id)) || new Set(ids).size !== ids.length) return bad(res);
  return send(res, service.publicPostSelections(req.authUserId, req.params.id, ids));
});
router.post('/tribes/:id/posts/:postId', (req, res) => {
  if (!validId(req.params.id) || !validId(req.params.postId) || !['add', 'remove'].includes(req.body?.action) ||
      (req.body?.confirm_public != null && typeof req.body.confirm_public !== 'boolean') ||
      (req.body?.confirm_public === true && req.body.action !== 'add')) return bad(res);
  return send(res, service.publicContentSet(req.authUserId, req.params.id, req.params.postId, req.body.action, req.body.confirm_public === true));
});
router.post('/tribes/:id/membership', (req, res) => {
  const { action, target_user_id: target } = req.body || {};
  const self = ['request', 'accept', 'decline', 'leave'];
  const admin = ['invite', 'approve', 'reject', 'cancel_invite', 'remove'];
  if (!validId(req.params.id) || (!self.includes(action) && !admin.includes(action)) ||
      (self.includes(action) && target != null) || (admin.includes(action) && !validId(target))) return bad(res);
  return send(res, service.membership(req.authUserId, req.params.id, action, target));
});
router.post('/tribes/:id/invite-nickname', (req, res) => {
  const nickname = req.body?.nickname;
  if (!validId(req.params.id) || typeof nickname !== 'string' || !/^[A-Za-z0-9._]{3,30}$/.test(nickname.trim())) return bad(res);
  return send(res, service.inviteNickname(req.authUserId, req.params.id, nickname.trim()), 201);
});
router.get('/tribes/:id/messages', (req, res) => {
  const p = pagination(req.query), before = req.query.before_message_id;
  if (!validId(req.params.id) || !p || (before != null && (!validId(before) || p.offset !== 0))) return bad(res);
  return send(res, service.chatList(req.authUserId, req.params.id, p.limit, p.offset, before), 200, { cursorSupported: true });
});
router.post('/tribes/:id/messages', (req, res) => {
  if (!validId(req.params.id) || !validId(req.body?.client_message_id) || !text(req.body?.body, 4000)) return bad(res);
  return send(res, service.chatSend(req.authUserId, req.params.id, req.body.client_message_id, req.body.body), 201);
});
router.post('/tribes/:id/read-through', (req, res) => {
  if (!validId(req.params.id) || !validId(req.body?.message_id)) return bad(res);
  return send(res, service.readThrough(req.authUserId, req.params.id, req.body.message_id));
});
router.post('/tribes/:id/close', (req, res) => {
  if (!validId(req.params.id)) return bad(res);
  return send(res, service.close(req.authUserId, req.params.id));
});
router.get('/tribe-transfers', (req, res) => send(res, service.transfers(req.authUserId)));
router.post('/tribes/:id/transfers', (req, res) => {
  if (!validId(req.params.id) || !validId(req.body?.target_user_id)) return bad(res);
  return send(res, service.proposeTransfer(req.authUserId, req.params.id, req.body.target_user_id), 201);
});
router.post('/tribe-transfers/:id/resolve', (req, res) => {
  if (!validId(req.params.id) || !['accept', 'reject', 'cancel'].includes(req.body?.action)) return bad(res);
  return send(res, service.resolveTransfer(req.authUserId, req.params.id, req.body.action));
});
router.post('/tribes/:id/contact-invites', (req, res) => {
  const expiresAt = new Date(req.body?.expires_at);
  if (!validId(req.params.id) || typeof req.body?.expires_at !== 'string' || Number.isNaN(expiresAt.getTime()) || expiresAt <= new Date()) return bad(res);
  return send(res, service.contactInviteCreate(req.authUserId, req.params.id, expiresAt), 201);
});
router.get('/tribes/:id/contact-invites', (req, res) => {
  const p = pagination(req.query); if (!validId(req.params.id) || !p) return bad(res);
  return send(res, service.contactInviteList(req.authUserId, req.params.id, p.limit, p.offset));
});
router.post('/tribe-contact-invites/request', (req, res) => {
  if (typeof req.body?.token !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(req.body.token)) return bad(res);
  return send(res, service.contactInviteRequest(req.authUserId, req.body.token));
});
router.post('/tribe-contact-invites/:id/review', (req, res) => {
  if (!validId(req.params.id) || !['approve', 'reject', 'cancel', 'withdraw'].includes(req.body?.action)) return bad(res);
  return send(res, service.contactInviteReview(req.authUserId, req.params.id, req.body.action));
});

module.exports = router;
