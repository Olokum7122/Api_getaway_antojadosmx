'use strict';

const { createHash } = require('node:crypto');
const { Router } = require('express');
const { requireGtInternal } = require('./gt-internal-auth');

function createGtAuthInternalRouter({ service, guard = requireGtInternal, now = Date.now }) {
  const router = Router();
  const attempts = new Map();
  const windowMs = 15 * 60 * 1000;
  const maxAttempts = 10;
  const maxAccounts = 10000;
  router.use(guard);
  router.use((_req, res, next) => {
    res.set('Cache-Control', 'no-store');
    next();
  });

  function sendError(res, error) {
    const status = Number(error.status) || 500;
    if (status >= 500) console.error('[gt-auth-internal] request failed:', error.message);
    return res.status(status).json({
      error: {
        code: status < 500 ? (error.code || 'GT_AUTH_FAILED') : 'GT_AUTH_UNAVAILABLE',
        message: status < 500 ? error.message : 'El servicio de autenticación GT no está disponible.',
      },
    });
  }

  router.post('/login', async (req, res) => {
    const username = req.body?.username;
    const validUsername = typeof username === 'string' && username.trim() && username.length <= 160;
    let key;
    let entry;
    if (validUsername) {
      const currentTime = now();
      for (const [account, item] of attempts) {
        if (item.resetAt <= currentTime && item.inFlight === 0) attempts.delete(account);
      }
      key = createHash('sha256').update(username.trim().toLowerCase(), 'utf8').digest('hex');
      entry = attempts.get(key);
      if (!entry && attempts.size < maxAccounts) {
        entry = { failures: 0, inFlight: 0, resetAt: currentTime + windowMs };
        attempts.set(key, entry);
      }
      if (!entry || entry.failures + entry.inFlight >= maxAttempts) {
        return res.status(429).json({ error: { code: 'GT_RATE_LIMITED', message: 'Demasiados intentos. Espera 15 minutos.' } });
      }
      entry.inFlight += 1;
    }
    try {
      const result = await service.login(req.body || {});
      if (entry) entry.failures = 0;
      return res.json(result);
    } catch (error) {
      if (entry && Number(error.status) === 401) entry.failures += 1;
      return sendError(res, error);
    } finally {
      if (entry) {
        entry.inFlight -= 1;
        if (entry.failures === 0 && entry.inFlight === 0) attempts.delete(key);
      }
    }
  });

  router.post('/session', async (req, res) => {
    try {
      const user = await service.session(req.body?.token);
      if (!user) return res.status(401).json({ error: { code: 'GT_SESSION_REQUIRED', message: 'Se requiere una sesión GT válida.' } });
      return res.json({ user });
    } catch (error) {
      return sendError(res, error);
    }
  });

  router.post('/logout', async (req, res) => {
    try {
      await service.logout(req.body?.token);
      return res.status(204).end();
    } catch (error) {
      return sendError(res, error);
    }
  });

  return router;
}

module.exports = { createGtAuthInternalRouter };
