// Настройки приложения: переменные окружения и необязательный файл .env.
'use strict';

const fs = require('node:fs');
const path = require('node:path');

// Корень проекта (папка, где лежит package.json)
const ROOT_DIR = path.resolve(__dirname, '..');
// Всё, что относится к внешнему виду сайта: HTML-шаблоны, стили, картинки
const FRONTEND_DIR = path.join(ROOT_DIR, 'frontend');
const TEMPLATES_DIR = path.join(FRONTEND_DIR, 'templates');

// Путь к файлу SQL-схемы базы данных
const SCHEMA_FILE = process.env.DB_SCHEMA
  ? path.resolve(ROOT_DIR, process.env.DB_SCHEMA)
  : path.join(__dirname, 'schema.sql');

// Читает строки КЛЮЧ=ЗНАЧЕНИЕ из файла .env.
// Переменные, которые уже заданы в системе, не перезаписываются.
function loadEnvFile() {
  const envFile = path.join(ROOT_DIR, '.env');
  if (!fs.existsSync(envFile)) return;

  for (const rawLine of fs.readFileSync(envFile, 'utf8').split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#') || !line.includes('=')) continue;

    const separator = line.indexOf('=');
    const key = line.slice(0, separator).trim();
    const value = line.slice(separator + 1).trim().replace(/^["']|["']$/g, '');
    if (!(key in process.env)) process.env[key] = value;
  }
}

loadEnvFile();

// Путь к файлу базы данных. Относительный путь считается от корня проекта.
// Специальное значение ':memory:' - база только в памяти (для проверок).
function dbFile() {
  const value = process.env.DB_FILE || 'data/ideas.db';
  if (value === ':memory:') return value;
  return path.isAbsolute(value) ? value : path.join(ROOT_DIR, value);
}

// Проверять ли домен почты по DNS при регистрации
function emailCheckEnabled() {
  return (process.env.EMAIL_CHECK || 'on').toLowerCase() !== 'off';
}

module.exports = {
  ROOT_DIR,
  FRONTEND_DIR,
  TEMPLATES_DIR,
  SCHEMA_FILE,
  HOST: process.env.HOST || '127.0.0.1',
  PORT: Number(process.env.PORT || 3000),
  TIMEZONE: process.env.TIMEZONE || 'Europe/Moscow',
  dbFile,
  emailCheckEnabled,
  SMTP: {
    HOST: process.env.SMTP_HOST || 'smtp.yandex.ru',
    PORT: Number(process.env.SMTP_PORT || 465),
    // true для порта 465 (SSL), false для 587 (STARTTLS)
    SECURE: (process.env.SMTP_SECURE || (Number(process.env.SMTP_PORT || 465) === 465 ? 'true' : 'false')).toLowerCase() === 'true',
    USER: process.env.SMTP_USER,
    PASS: process.env.SMTP_PASS,
    // Имя отправителя; адрес всегда равен SMTP_USER, иначе Яндекс отклонит письмо
    FROM_NAME: process.env.SMTP_FROM_NAME || 'Есть идея',
  },
};