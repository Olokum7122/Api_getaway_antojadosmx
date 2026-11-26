'use strict';

const crypto = require('node:crypto');
const { getPool, sql } = require('../../db');
const sessions = require('./authSession.service');

async function execute(name, actor, post, token, password) {
  const request = getPool('antojados').request()
    .input('actor_user_id', sql.NVarChar(64), actor)
    .input('post_id', sql.NVarChar(64), post)
    .input('token_hash', sql.Binary(32), crypto.createHash('sha256').update(token, 'utf8').digest());
  if (password !== undefined) request.input('password_secret_ref', sql.NVarChar(200), password);
  try {
    await request.execute(`antojados_core.${name}`);
  } catch (error) {
    const messages = {
      51902: 'No tienes permiso para administrar este post.',
      51903: 'La contraseña no es correcta.',
      51904: 'Confirma tu contraseña para administrar este post.',
    };
    if (messages[error.number]) throw Object.assign(new Error(messages[error.number]), { status: 403 });
    throw error;
  }
}

async function verifyPassword(req, post, password) {
  if (typeof password !== 'string' || !/^sha256:[a-f0-9]{64}$/i.test(password)) {
    throw Object.assign(new Error('Introduce tu contraseña.'), { status: 400 });
  }
  await execute('usp_post_admin_reautenticar', req.authUserId, post, sessions.bearer(req.get('Authorization')), password);
}

function requirePostAdmin(resolvePost) {
  return async (req, res, next) => {
    const post = resolvePost(req);
    if (typeof post !== 'string' || !post.trim() || post.length > 64) {
      return res.status(400).json({ error: 'El identificador del post es inválido.' });
    }
    try {
      await execute('usp_post_admin_sesion_verificar', req.authUserId, post, sessions.bearer(req.get('Authorization')));
      return next();
    } catch (error) {
      if (!error.status) console.error('[post-admin] No se pudo verificar el acceso:', error.message);
      return res.status(error.status || 503).json({ error: error.status ? error.message : 'No se pudo verificar el acceso a Administrar.' });
    }
  };
}

module.exports = { verifyPassword, requirePostAdmin };
