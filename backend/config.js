// Настройки проекта: пути, порт, база и почта (берутся из файла .env).
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const ROOT_DIR = path.resolve(__dirname, '..');
const FRONTEND_DIR = path.join(ROOT_DIR, 'frontend');
const TEMPLATES_DIR = path.join(FRONTEND_DIR, 'templates');
const SCHEMA_FILE = process.env.DB_SCHEMA
  ? path.resolve(ROOT_DIR, process.env.DB_SCHEMA)
  : path.join(__dirname, 'schema.sql');

const envFile = path.join(ROOT_DIR, '.env');
if (fs.existsSync(envFile)) process.loadEnvFile(envFile);

function dbFile() {
  const value = process.env.DB_FILE || 'data/ideas.db';
  if (value === ':memory:') return value;
  return path.isAbsolute(value) ? value : path.join(ROOT_DIR, value);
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
  SMTP: {
    HOST: process.env.SMTP_HOST || 'smtp.yandex.ru',
    PORT: Number(process.env.SMTP_PORT || 465),
    SECURE: Number(process.env.SMTP_PORT || 465) === 465,
    USER: process.env.SMTP_USER,
    PASS: process.env.SMTP_PASS,
    FROM_NAME: process.env.SMTP_FROM_NAME || 'Есть идея',
  },
};
