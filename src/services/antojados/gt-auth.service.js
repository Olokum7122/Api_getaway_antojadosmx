'use strict';

const { hashPassword, verifyPassword, createToken, hashToken } = require('./gt-auth-credentials');

function authError(status, code, message) {
  return Object.assign(new Error(message), { status, code });
}

function createGtAuthService(repository) {
  let dummyHash;

  async function login({ username, password }) {
    if (typeof username !== 'string' || !username.trim() || username.length > 160 ||
        typeof password !== 'string' || Buffer.byteLength(password, 'utf8') > 256) {
      throw authError(400, 'GT_INVALID_INPUT', 'Ingresa usuario y contraseña válidos.');
    }
    const user = await repository.findUser(username.trim());
    if (!dummyHash) dummyHash = await hashPassword(createToken());
    const valid = await verifyPassword(password, user?.passwordHash || dummyHash);
    if (!user || !user.active || !valid) {
      throw authError(401, 'GT_INVALID_CREDENTIALS', 'Usuario o contraseña incorrectos.');
    }
    const token = createToken();
    const created = await repository.createSession({
      userId: user.userId, passwordHash: user.passwordHash, tokenHash: hashToken(token),
    });
    if (!created) throw authError(401, 'GT_INVALID_CREDENTIALS', 'Usuario o contraseña incorrectos.');
    return { token, user: { userId: user.userId, displayName: user.displayName, instanceId: user.instanceId } };
  }

  async function session(token) {
    const tokenHash = hashToken(token);
    return tokenHash ? repository.findSession(tokenHash) : null;
  }

  async function logout(token) {
    const tokenHash = hashToken(token);
    if (tokenHash) await repository.revokeSession(tokenHash);
  }

  return { login, session, logout };
}

module.exports = { createGtAuthService };
