// Защита: хеширование паролей, токены входа и MX-проверка домена почты.
'use strict';

const crypto = require('node:crypto');
const dns = require('node:dns');

const SCRYPT_OPTIONS = { N: 16384, r: 8, p: 1 };
const HASH_LENGTH = 32;

function hashPassword(password, salt = crypto.randomBytes(16).toString('hex')) {
  const digest = crypto.scryptSync(password, salt, HASH_LENGTH, SCRYPT_OPTIONS);
  return `${salt}:${digest.toString('hex')}`;
}

function passwordMatches(password, stored) {
  const [salt, expectedHex] = String(stored).split(':');
  if (!salt || !expectedHex) return false;
  const expected = Buffer.from(expectedHex, 'hex');
  const actual = crypto.scryptSync(password, salt, HASH_LENGTH, SCRYPT_OPTIONS);
  return expected.length === actual.length && crypto.timingSafeEqual(expected, actual);
}

function newToken() {
  return crypto.randomBytes(32).toString('hex');
}

async function verifyEmailDomain(domain) {
  const resolver = new dns.promises.Resolver({ timeout: 5000, tries: 1 });
  const isMissing = error => error.code === 'ENOTFOUND' || error.code === 'ENODATA';
  try {
    const records = await resolver.resolveMx(domain);
    const hasValidMx = records.some(record => record.exchange && record.exchange !== '.');
    return hasValidMx ? 'ok' : 'none';
  } catch (error) {
    return isMissing(error) ? 'none' : 'error';
  }
}

module.exports = { hashPassword, passwordMatches, newToken, verifyEmailDomain };
