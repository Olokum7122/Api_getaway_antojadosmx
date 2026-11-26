'use strict';

const { Router } = require('express');
const svc = require('../../../services/antojados/netaRead.service');
const { requireSession } = require('../../../services/antojados/authSession.service');
const rating = require('../../../services/antojados/netaRating.service');

const router = Router();

function respond(res, operation) {
  operation.then(result => {
    if (result === null) return res.status(404).json({ error: 'not_found' });
    return res.json(result);
  }).catch(error => {
    console.error('[neta] read failed:', error);
    res.status(500).json({ error: 'No se pudo consultar Califica.' });
  });
}

router.get('/neta/places', (req, res) => {
  const query = typeof req.query.q === 'string' ? req.query.q.trim() : '';
  const limit = Number(req.query.limit ?? 20);
  const offset = Number(req.query.offset ?? 0);
  if (query.length > 100 || !Number.isInteger(limit) || limit < 1 || limit > 100 ||
      !Number.isSafeInteger(offset) || offset < 0 || offset > 2147483647) {
    return res.status(400).json({ error: 'Parámetros de búsqueda inválidos.' });
  }
  respond(res, svc.listPlaces({ query, limit, offset }).then(data => ({ data, limit, offset })));
});

router.post('/neta/places/nearby', requireSession, (req, res) => {
  const { lat, lng, accuracy_m: accuracy, limit = 30, offset = 0 } = req.body || {};
  if (!Number.isFinite(lat) || lat < -90 || lat > 90 ||
      !Number.isFinite(lng) || lng < -180 || lng > 180 ||
      !Number.isFinite(accuracy) || accuracy < 0 ||
      !Number.isInteger(limit) || limit < 1 || limit > 100 ||
      !Number.isSafeInteger(offset) || offset < 0 || offset > 2147483647) {
    return res.status(400).json({ error: 'Ubicación o paginación inválidas.' });
  }
  respond(res, svc.nearbyPlaces({ lat, lng, accuracy, limit, offset }).then(data => ({ data, limit, offset })));
});

router.get('/neta/reviews/:postId', (req, res) => {
  if (req.params.postId.length > 64) return res.status(400).json({ error: 'Post inválido.' });
  respond(res, svc.getReview(req.params.postId));
});

router.get('/neta/places/:placeId/summary', (req, res) => {
  if (req.params.placeId.length > 64) return res.status(400).json({ error: 'Local inválido.' });
  respond(res, svc.getPlaceSummary(req.params.placeId));
});

router.get('/neta/tenants/:tenantId/summary', requireSession, (req, res) => {
  if (req.params.tenantId.length > 64) return res.status(400).json({ error: 'Tenant inválido.' });
  respond(res, svc.getTenantSummary(req.params.tenantId, req.authUserId));
});

router.post('/neta/reviews/:postId/rating', requireSession, async (req, res) => {
  try {
    const result = await rating.ratePost(req.body, req.params.postId, req.authUserId);
    return res.status(201).json(result);
  } catch (error) {
    console.error('[neta] rating failed:', error);
    const number = error.number || error.originalError?.info?.number;
    const status = error.status || ([51200, 51201, 51204, 51206].includes(number) ? 400 : number === 51203 ? 403 : number === 51205 ? 409 : 500);
    return res.status(status).json({ error: status === 500 ? 'No se pudo guardar la calificación. Inténtalo de nuevo.' : error.message });
  }
});

module.exports = router;
