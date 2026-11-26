'use strict';

const { Router } = require('express');
const { requireGtInternal } = require('./gt-internal-auth');
const { createUserService } = require('../../../services/antojados/gt-configuration-users');

function createUserRouter({ service = createUserService(), guard = requireGtInternal } = {}) {
  const router = Router();
  router.use(guard);
  router.post('/', async (req, res) => {
    res.set('Cache-Control', 'no-store');
    try {
      res.status(201).json({ data: await service.create(req.body) });
    } catch (error) {
      const status = Number(error.status) || 500;
      if (status >= 500) console.error('[gt-users] request failed:', error.message);
      res.status(status).json({ error: {
        code: status < 500 ? (error.code || 'GT_USER_FAILED') : 'GT_USER_UNAVAILABLE',
        message: status < 500 ? error.message : 'No fue posible crear la cuenta GT.',
      } });
    }
  });
  return router;
}

module.exports = { createUserRouter };
