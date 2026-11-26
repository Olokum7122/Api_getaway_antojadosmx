'use strict';

const { Router } = require('express');
const sessions = require('../../../services/antojados/authSession.service');
const service = require('../../../services/antojados/sponsorSaves.service');
const { send } = require('./_helpers');

const router = Router();
router.use('/me/sponsor-saves', sessions.requireSession, (req, res, next) => {
  res.set('Cache-Control', 'no-store');
  next();
});

router.get('/me/sponsor-saves', (req, res) => {
  const limit = Number(req.query.limit ?? 30);
  const offset = Number(req.query.offset ?? 0);
  if (!Number.isInteger(limit) || limit < 1 || limit > 100 || !Number.isSafeInteger(offset) || offset < 0 || offset > 2147483647)
    return res.status(400).json({ error: 'Paginación inválida.' });
  return send(res, service.list(req.authUserId, limit, offset));
});

function validInstance(req, res, next) {
  const instanceId = req.params.instanceId;
  if (!instanceId.trim() || instanceId.length > 64)
    return res.status(400).json({ error: 'Instancia sponsor inválida.' });
  return next();
}

router.get('/me/sponsor-saves/:instanceId', validInstance, (req, res) =>
  send(res, service.getStatus(req.authUserId, req.params.instanceId)));

router.put('/me/sponsor-saves/:instanceId', validInstance, (req, res) => {
  if (typeof req.body?.saved !== 'boolean')
    return res.status(400).json({ error: 'saved debe ser booleano.' });
  return send(res, service.setSaved(req.authUserId, req.params.instanceId, req.body.saved));
});

module.exports = router;
