// Пароли, токены сеансов и проверка домена почты.
'use strict';

const crypto = require('node:crypto');
const dns = require('node:dns');

// Параметры scrypt. Совпадают с прежними версиями проекта (Python и первая Node-версия),
// поэтому пароли из старой базы продолжают работать.
const SCRYPT_OPTIONS = { N: 16384, r: 8, p: 1 };
const HASH_LENGTH = 32;

// Хеш пароля в формате «соль:хеш». Соль случайная, поэтому у одинаковых паролей разные хеши.
function hashPassword(password, salt = crypto.randomBytes(16).toString('hex')) {
  const digest = crypto.scryptSync(password, salt, HASH_LENGTH, SCRYPT_OPTIONS);
  return `${salt}:${digest.toString('hex')}`;
}

// Проверяет пароль по сохранённому хешу
function passwordMatches(password, stored) {
  const [salt, expectedHex] = String(stored).split(':');
  if (!salt || !expectedHex) return false;

  const expected = Buffer.from(expectedHex, 'hex');
  const actual = crypto.scryptSync(password, salt, HASH_LENGTH, SCRYPT_OPTIONS);
  return expected.length === actual.length && crypto.timingSafeEqual(expected, actual);
}

// Случайный токен для cookie сеанса
function newToken() {
  return crypto.randomBytes(32).toString('hex');
}

// Проверка домена почты по DNS. Возвращает:
//   'ok'    - у домена есть действующий почтовый сервер (MX);
//   'none'  - домена не существует или у него нет почтовых записей;
//   'error' - проверить не удалось (нет сети, таймаут).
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
