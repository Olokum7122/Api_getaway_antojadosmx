'use strict';

const crypto = require('node:crypto');
const { getPool, sql } = require('../../db');

const TOKEN_PATTERN = /^[A-Za-z0-9_-]{43}$/;
function digest(token) {
  return crypto.createHash('sha256').update(token, 'utf8').digest();
}

async function issue(userId, passwordSecretRef) {
  const token = crypto.randomBytes(32).toString('base64url');
  const result = await getPool('antojados').request()
    .input('user_id', sql.NVarChar(64), userId)
    .input('secret', sql.NVarChar(200), passwordSecretRef)
    .input('token_hash', sql.Binary(32), digest(token))
    .query(`
      INSERT INTO antojados_core.auth_sessions (token_hash, user_id, credential_hash, expires_at)
      OUTPUT INSERTED.expires_at
      SELECT @token_hash, user_id, HASHBYTES('SHA2_256', password_secret_ref), DATEADD(DAY, 30, SYSUTCDATETIME())
      FROM antojados_core.auth_identities
      WHERE user_id = @user_id AND status = 'active' AND password_secret_ref = @secret
    `);
  if (!result.recordset.length) {
    throw Object.assign(new Error('No se pudo verificar la sesión. Inicia sesión de nuevo.'), { status: 401 });
  }
  return { access_token: token, expires_at: result.recordset[0].expires_at };
}

async function find(token) {
  if (typeof token !== 'string' || !TOKEN_PATTERN.test(token)) return null;
  const result = await getPool('antojados').request()
    .input('token_hash', sql.Binary(32), digest(token))
    .query(`
      SELECT s.user_id FROM antojados_core.auth_sessions s
      JOIN antojados_core.auth_identities u ON u.user_id = s.user_id
      WHERE s.token_hash = @token_hash AND s.revoked_at IS NULL
        AND s.expires_at > SYSUTCDATETIME() AND u.status = 'active'
        AND s.credential_hash = HASHBYTES('SHA2_256', u.password_secret_ref)
    `);
  return result.recordset[0]?.user_id || null;
}

async function revoke(token) {
  if (typeof token !== 'string' || !TOKEN_PATTERN.test(token)) return;
  await getPool('antojados').request()
    .input('token_hash', sql.Binary(32), digest(token))
    .query(`
      UPDATE antojados_core.auth_sessions
      SET revoked_at = SYSUTCDATETIME()
      WHERE token_hash = @token_hash AND revoked_at IS NULL
    `);
}

function bearer(header) {
  const match = typeof header === 'string' && /^Bearer ([A-Za-z0-9_-]{43})$/i.exec(header);
  return match ? match[1] : null;
}

async function requireSession(req, res, next) {
  const token = bearer(req.get('Authorization'));
  if (!token) return res.status(401).json({ error: 'Inicia sesión para continuar.' });
  try {
    const userId = await find(token);
    if (!userId) return res.status(401).json({ error: 'Tu sesión expiró. Inicia sesión de nuevo.' });
    req.authUserId = userId;
    req.authSessionHash = digest(token);
    return next();
  } catch (error) {
    console.error('[authSession] No se pudo verificar la sesión:', error);
    return res.status(503).json({ error: 'No se pudo verificar la sesión. Inténtalo de nuevo.' });
  }
}

module.exports = { issue, find, revoke, bearer, requireSession };
