'use strict';

const { Router } = require('express');
const sessions = require('../../../services/antojados/authSession.service');
const service = require('../../../services/antojados/beneficios.service');
const postAdminAuth = require('../../../services/antojados/postAdminAuth.service');

const router = Router();
const validId = value => typeof value === 'string' && value.trim().length > 0 && value.length <= 64;
const uuid = value => typeof value === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value);
const validText = (value, max) => value == null || (typeof value === 'string' && value.length <= max);
const validDate = value => {
  if (value == null || value === '') return true;
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(value)) return false;
  const date = new Date(value);
  return Number.isFinite(date.getTime()) && date.toISOString() === value;
};

async function respond(res, operation) {
  res.set('Cache-Control', 'no-store');
  try {
    return res.json(await operation());
  } catch (error) {
    const status = error.status || 500;
    if (status >= 500) console.error('[beneficios]', error.message);
    return res.status(status).json({ error: status < 500 ? error.message : 'No se pudieron consultar o guardar los beneficios.' });
  }
}

router.get('/beneficios', (req, res) => {
  if (!validId(req.query.city) || req.query.city.length > 20) return res.status(400).json({ error: 'Selecciona una ciudad válida.' });
  return respond(res, () => service.listPublic(req.query.city));
});
router.get('/sponsors/:instanceId/beneficios/admin', sessions.requireSession, postAdminAuth.requirePostAdmin(req => req.query.postId), (req, res) => {
  if (!validId(req.params.instanceId) || !validId(req.query.postId)) return res.status(400).json({ error: 'Instancia o post inválido.' });
  return respond(res, () => service.listAdmin(req.authUserId, req.params.instanceId, req.query.postId));
});
router.put('/sponsors/:instanceId/beneficios/admin', sessions.requireSession, postAdminAuth.requirePostAdmin(req => req.body?.post_id), (req, res) => {
  const body = req.body || {};
  if (!validId(req.params.instanceId) || !validId(body.post_id) || (body.beneficio_id != null && !uuid(body.beneficio_id)) ||
      ![null, undefined, '', 'cupon', 'reto', 'visita', 'otro'].includes(body.tipo) ||
      !validText(body.otro_tipo, 120) || !validText(body.titulo, 120) || !validText(body.descripcion, 2000) ||
      !validDate(body.desde) || !validDate(body.hasta) || typeof body.publicar !== 'boolean') {
    return res.status(400).json({ error: 'Datos del beneficio inválidos.' });
  }
  return respond(res, () => service.save(req.authUserId, req.params.instanceId, body.beneficio_id || null, body));
});

module.exports = router;
