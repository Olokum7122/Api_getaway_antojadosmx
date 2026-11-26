'use strict';

const { Router } = require('express');
const { requireGtInternal } = require('./gt-internal-auth');
const { createProfileService } = require('../../../services/antojados/gt-configuration-profiles');

function createProfileRouter({ service = createProfileService(), guard = requireGtInternal } = {}) {
  const router = Router();
  router.use(guard);
  const handle = (operation, status = 200) => async (req, res) => {
    try {
      res.status(status).json({ data: await operation(req) });
    } catch (error) {
      const code = Number(error.status) || 500;
      if (code >= 500) console.error('[gt-profiles] request failed:', error.message);
      res.status(code).json({ error: {
        code: code < 500 ? (error.code || 'GT_PROFILE_FAILED') : 'GT_PROFILE_UNAVAILABLE',
        message: code < 500 ? error.message : 'No fue posible procesar los perfiles GT.',
      } });
    }
  };
  router.get('/', handle(() => service.list()));
  router.post('/', handle(req => service.create(req.body), 201));
  router.put('/:id', handle(req => service.update(req.params.id, req.body)));
  return router;
}

module.exports = { createProfileRouter };
