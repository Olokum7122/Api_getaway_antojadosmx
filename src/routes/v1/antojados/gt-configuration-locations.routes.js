'use strict';

const { Router } = require('express');
const { requireGtInternal } = require('./gt-internal-auth');
const { createLocationService } = require('../../../services/antojados/gt-configuration-locations');

function createLocationRouter({ service = createLocationService(), guard = requireGtInternal } = {}) {
  const router = Router();
  router.use(guard);
  const handle = (operation, status = 200) => async (req, res) => {
    try { res.status(status).json({ data: await operation(req) }); }
    catch (error) {
      const code = Number(error.status) || 500;
      if (code >= 500) console.error('[gt-locations] request failed:', error.message);
      res.status(code).json({ error: {
        code: code < 500 ? (error.code || 'GT_LOCATION_FAILED') : 'GT_LOCATION_UNAVAILABLE',
        message: code < 500 ? error.message : 'No fue posible procesar las locaciones GT.',
      } });
    }
  };
  router.get('/instances', handle(() => service.listInstances()));
  router.post('/instances', handle(req => service.createInstance(req.body), 201));
  router.put('/instances/:id', handle(req => service.updateInstance(req.params.id, req.body)));
  router.get('/instances/:id/areas', handle(req => service.listAreas(req.params.id)));
  router.put('/instances/:id/areas', handle(req => service.saveAreas(req.params.id, req.body?.areas)));
  router.put('/instances/:id/areas/:areaId', handle(req => service.updateArea(req.params.id, req.params.areaId, req.body)));
  return router;
}

module.exports = { createLocationRouter };
