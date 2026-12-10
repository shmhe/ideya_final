// Подключение к базе данных SQLite и загрузка схемы из schema.sql.
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');

const config = require('./config');

// Открывает файл базы данных (или ':memory:') и настраивает режимы работы SQLite
function openDatabase(file) {
  if (file !== ':memory:') {
    fs.mkdirSync(path.dirname(file), { recursive: true });
  }
  const db = new DatabaseSync(file);
  db.exec('PRAGMA foreign_keys = ON');
  db.exec('PRAGMA journal_mode = WAL');
  db.exec('PRAGMA busy_timeout = 5000');
  return db;
}

// Проверяет наличие колонки в таблице и добавляет её при необходимости
function addColumnIfMissing(db, table, column, type) {
  const columns = db.prepare(`PRAGMA table_info(${table})`).all();
  if (!columns.some(col => col.name === column)) {
    db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${type}`);
  }
}

// Читает SQL-инструкции из файла backend/schema.sql и создаёт таблицы
function createSchema(db) {
  const sql = fs.readFileSync(config.SCHEMA_FILE, 'utf8');
  db.exec(sql);
  addColumnIfMissing(db, 'users', 'avatar', 'TEXT');
  addColumnIfMissing(db, 'users', 'email', 'TEXT');
  addColumnIfMissing(db, 'ideas', 'image', 'TEXT');
  addColumnIfMissing(db, 'users', 'blocked_at', 'INTEGER');
  addColumnIfMissing(db, 'users', 'blocked_by', 'INTEGER REFERENCES users(id)');
  addColumnIfMissing(db, 'users', 'block_reason', 'TEXT');
  db.exec('CREATE UNIQUE INDEX IF NOT EXISTS idx_users_email ON users(email)');
}

module.exports = {
  openDatabase,
  createSchema,
};
