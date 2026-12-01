'use strict';

const { timingSafeEqual } = require('node:crypto');
const { Router } = require('express');
const queue = require('../../../services/antojados/socialDeletionQueue.service');
const { requireGtServiceToken } = require('./_gtServiceAuth');

const router = Router();

router.get('/equipo/social-deletion-requests', async (req, res) => {
  res.set('Cache-Control', 'no-store');
  const expected = process.env.SOCIAL_DELETION_GT_TOKEN || '';
  if (!expected) {
    console.error('[socialDeletionQueue] SOCIAL_DELETION_GT_TOKEN no configurado');
    return res.status(503).json({ error: 'Bandeja de eliminación no configurada.' });
  }
  const received = req.get('x-social-deletion-token') || '';
  const expectedBytes = Buffer.from(expected);
  const receivedBytes = Buffer.from(received);
  if (receivedBytes.length !== expectedBytes.length || !timingSafeEqual(receivedBytes, expectedBytes)) {
    return res.status(401).json({ error: 'No autorizado.' });
  }
  const limit = Number(req.query.limit ?? 50);
  const offset = Number(req.query.offset ?? 0);
  const scope = req.query.scope;
  if (scope !== undefined && !['open', 'closed'].includes(scope)) {
    return res.status(400).json({ error: 'Ámbito inválido.' });
  }
  if (!Number.isInteger(limit) || limit < 1 || limit > 100 || !Number.isInteger(offset) || offset < 0 || offset > 2147483647) {
    return res.status(400).json({ error: 'Paginación inválida.' });
  }
  try {
    return res.json(await queue.listPending({ limit, offset, ...(scope ? { scope } : {}) }));
  } catch (error) {
    console.error('[socialDeletionQueue] Error al consultar solicitudes:', error);
    return res.status(500).json({ error: 'No fue posible consultar las solicitudes.' });
  }
});

router.post('/equipo/social-deletion-requests/:id/review', requireGtServiceToken, async (req, res) => {
  const { actor, action, notes } = req.body || {};
  if (!actor) return res.status(400).json({ error: 'actor es requerido' });
  try {
    return res.json(await queue.reviewRequest(req.params.id, { actor, action, notes }));
  } catch (error) {
    if (!error.status) console.error('[socialDeletionQueue] Error al revisar solicitud:', error);
    return res.status(error.status || 500).json({ error: error.status ? error.message : 'No fue posible procesar la solicitud.' });
  }
});

router.get('/equipo/social-deletion-requests/:id/obligations', requireGtServiceToken, async (req, res) => {
  try {
    return res.json(await queue.listObligations(req.params.id));
  } catch (error) {
    if (!error.status) console.error('[socialDeletionQueue] Error al consultar obligaciones:', error);
    return res.status(error.status || 500).json({ error: error.status ? error.message : 'No fue posible consultar las obligaciones.' });
  }
});

module.exports = router;
