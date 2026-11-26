'use strict';

const { timingSafeEqual } = require('node:crypto');

// Token compartido GT -> Antojados API para operaciones de Operaciones (bandeja de eliminación, moderación).
function requireGtServiceToken(req, res, next) {
  res.set('Cache-Control', 'no-store');
  const expected = process.env.SOCIAL_DELETION_GT_TOKEN || '';
  if (!expected) {
    console.error('[gtServiceAuth] SOCIAL_DELETION_GT_TOKEN no configurado');
    return res.status(503).json({ error: 'Servicio de Operaciones no configurado.' });
  }
  const expectedBytes = Buffer.from(expected);
  const receivedBytes = Buffer.from(req.get('x-social-deletion-token') || '');
  if (receivedBytes.length !== expectedBytes.length || !timingSafeEqual(receivedBytes, expectedBytes)) {
    return res.status(401).json({ error: 'No autorizado.' });
  }
  return next();
}

module.exports = { requireGtServiceToken };
