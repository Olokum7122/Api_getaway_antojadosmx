'use strict';
const { Router } = require('express');
const { requireGtInternal } = require('./gt-internal-auth');
const { createAccessService } = require('../../../services/antojados/gt-configuration-access');

function createAccessRouter({ service = createAccessService(), guard = requireGtInternal } = {}) {
  const router = Router();
  router.use(guard);
  const handle = (operation, status = 200) => async (req, res) => {
    try { res.status(status).json({ data: await operation(req) }); }
    catch (error) {
      const code = Number(error.status) || 500;
      if (code >= 500) console.error('[gt-access] request failed:', error.message);
      res.status(code).json({ error: {
        code: code < 500 ? (error.code || 'GT_ACCESS_FAILED') : 'GT_ACCESS_UNAVAILABLE',
        message: code < 500 ? error.message : 'No fue posible procesar los accesos GT.',
      } });
    }
  };
  router.get('/:instance/accesses', handle(req => service.list(req.params.instance)));
  router.post('/:instance/accesses', handle(req => service.create(req.params.instance, req.body), 201));
  router.put('/:instance/accesses/:id', handle(req => service.update(req.params.instance, req.params.id, req.body)));
  router.get('/:instance/accesses/:id/areas', handle(req => service.areas(req.params.instance, req.params.id)));
  return router;
}
module.exports = { createAccessRouter };
