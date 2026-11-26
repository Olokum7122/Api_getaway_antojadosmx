'use strict';

const crypto = require('crypto');

function timingSafeEqual(provided, expected) {
  if (typeof provided !== 'string' || typeof expected !== 'string') return false;
  const a = Buffer.from(provided, 'utf8');
  const b = Buffer.from(expected, 'utf8');
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

function requireGtInternal(req, res, next) {
  const expected = process.env.GT_GATEWAY_KEY;
  if (!expected) {
    return res.status(503).json({
      error: { code: 'GT_INTERNAL_AUTH_NOT_CONFIGURED', message: 'Servicio administrativo no configurado.' },
    });
  }
  if (!timingSafeEqual(req.get('x-atlx-gateway-key'), expected)) {
    return res.status(401).json({
      error: { code: 'GT_INTERNAL_AUTH_REQUIRED', message: 'Autenticación administrativa requerida.' },
    });
  }
  return next();
}

module.exports = { requireGtInternal };
