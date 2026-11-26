'use strict';

const { randomBytes, scrypt: scryptCallback, createHash, timingSafeEqual } = require('node:crypto');
const { promisify } = require('node:util');

const scrypt = promisify(scryptCallback);
const options = { N: 32768, r: 8, p: 1, maxmem: 64 * 1024 * 1024 };
const hashPattern = /^scrypt\$32768\$8\$1\$([a-f0-9]{32})\$([a-f0-9]{64})$/;
const tokenPattern = /^[A-Za-z0-9_-]{43}$/;

async function hashPassword(password) {
  if (typeof password !== 'string' || password.length < 12 || Buffer.byteLength(password, 'utf8') > 256) {
    throw new Error('La contraseña debe tener al menos 12 caracteres y no superar 256 bytes.');
  }
  const salt = randomBytes(16);
  const hash = await scrypt(password, salt, 32, options);
  return `scrypt$32768$8$1$${salt.toString('hex')}$${hash.toString('hex')}`;
}

async function verifyPassword(password, encoded) {
  if (typeof password !== 'string' || Buffer.byteLength(password, 'utf8') > 256 || typeof encoded !== 'string') return false;
  const match = hashPattern.exec(encoded);
  if (!match) return false;
  const expected = Buffer.from(match[2], 'hex');
  const actual = await scrypt(password, Buffer.from(match[1], 'hex'), expected.length, options);
  return timingSafeEqual(actual, expected);
}

function createToken() {
  return randomBytes(32).toString('base64url');
}

function hashToken(token) {
  return typeof token === 'string' && tokenPattern.test(token)
    ? createHash('sha256').update(token, 'utf8').digest('hex') : null;
}

module.exports = { hashPassword, verifyPassword, createToken, hashToken };
