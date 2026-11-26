'use strict';

const { Router } = require('express');
const service = require('../../../services/antojados/amx-public-notices.service');
const { requireGtInternal } = require('./gt-internal-auth');
const { createConfigurationAuthorizer } = require('../../../services/antojados/gt-location-authorization');

const router = Router();
const authorize = createConfigurationAuthorizer();
const admin = '/gt-avisos-publicos';
const validText = (value, max) => typeof value === 'string' && value.trim().length > 0 && value.length <= max;
const validUtc = value => {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{3})?Z$/.test(value)) return false;
  const date = new Date(value);
  return Number.isFinite(date.getTime()) && date.toISOString() === value.replace(/Z$/, value.includes('.') ? 'Z' : '.000Z');
};

function pagination(query) {
  const parse = (value, fallback) => value === undefined ? fallback : typeof value === 'string' && /^\d+$/.test(value) ? Number(value) : NaN;
  const limit = parse(query.limit, 20);
  const offset = parse(query.offset, 0);
  return Number.isSafeInteger(limit) && limit >= 1 && limit <= 100
    && Number.isSafeInteger(offset) && offset >= 0 && offset <= 2147483647 ? { limit, offset } : null;
}

function invalid(res) {
  return res.status(400).json({ error: { code: 'VALIDATION_ERROR', message: 'Datos del aviso inválidos.' } });
}

function respond(res, operation, status = 200) {
  Promise.resolve(operation).then(data => res.status(status).json(data)).catch(error => {
    const responseStatus = Number(error.status) || 500;
    if (responseStatus >= 500) console.error('[amx-avisos]', error.message);
    res.status(responseStatus).json({ error: {
      code: responseStatus < 500 ? (error.code || 'VALIDATION_ERROR') : 'AMX_NOTICES_UNAVAILABLE',
      message: responseStatus < 500 ? error.message : 'No fue posible procesar los avisos.',
    } });
  });
}

router.get('/avisos-publicos', (req, res) => {
  res.set('Cache-Control', 'no-store');
  const page = pagination(req.query);
  if (!page || !['concurso', 'informa'].includes(req.query.type) || !['pata', 'pachanga'].includes(req.query.feed)) return invalid(res);
  return respond(res, service.listPublic(req.query.type, req.query.feed, page.limit, page.offset));
});

router.use(admin, requireGtInternal, async (req, res, next) => {
  res.set('Cache-Control', 'no-store');
  try {
    const identity = await authorize({
      token: req.get('x-gt-employee-session'),
      action: ['GET', 'HEAD'].includes(req.method) ? 'PERMISO.CONSULTAR' : 'PERMISO.EDITAR',
      area: 'operaciones_atencion_operativa',
    });
    req.noticeActor = identity.userId;
    return next();
  } catch (error) {
    const status = Number(error.status) || 500;
    if (status >= 500) console.error('[amx-avisos] authorization:', error.message);
    return res.status(status).json({ error: {
      code: status < 500 ? error.code : 'AMX_NOTICE_AUTH_UNAVAILABLE',
      message: status < 500 ? error.message : 'No fue posible verificar el acceso.',
    } });
  }
});

router.post(`${admin}/cuenta`, (req, res) => {
  if (!validText(req.body?.user_id, 64)) return invalid(res);
  return respond(res, service.setAccount(req.body.user_id, req.noticeActor));
});

router.get(`${admin}/publicaciones`, (req, res) => {
  const page = pagination(req.query);
  const { q = null, feed = null } = req.query;
  if (!page || (q !== null && !validText(q, 120)) || (feed !== null && !['barrio', 'pachanga', 'que_pex'].includes(feed))) return invalid(res);
  return respond(res, service.posts(q, feed, page.limit, page.offset));
});

router.get(`${admin}/avisos`, (req, res) => {
  const page = pagination(req.query);
  if (!page) return invalid(res);
  return respond(res, service.history(page.limit, page.offset));
});

function save(req, res) {
  const b = req.body || {};
  const id = req.params.id || null;
  if ((id !== null && !validText(id, 64))
    || !['concurso', 'informa'].includes(b.notice_type) || !validText(b.title, 120) || !validText(b.body, 1000)
    || !validUtc(b.starts_at) || !validUtc(b.ends_at) || new Date(b.ends_at) <= new Date(b.starts_at)
    || !['draft', 'published', 'archived'].includes(b.status)
    || typeof b.show_pata !== 'boolean' || typeof b.show_pachanga !== 'boolean' || (!b.show_pata && !b.show_pachanga)
    || !['barrio', 'pachanga', 'que_pex'].includes(b.destination_feed)
    || !((b.destination_type === 'account' && b.destination_post_id == null)
      || (b.destination_type === 'post' && validText(b.destination_post_id, 64)))) return invalid(res);
  return respond(res, service.save(id, req.noticeActor, b), id ? 200 : 201);
}
router.post(`${admin}/avisos`, save);
router.put(`${admin}/avisos/:id`, save);
router.post(`${admin}/avisos/:id/archivar`, (req, res) => {
  if (!validText(req.params.id, 64)) return invalid(res);
  return respond(res, service.archive(req.params.id, req.noticeActor));
});

module.exports = router;
