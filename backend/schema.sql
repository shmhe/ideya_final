-- Включаем проверку внешних ключей и оптимальный режим работы SQLite
PRAGMA foreign_keys = ON;
PRAGMA journal_mode = WAL;
PRAGMA busy_timeout = 5000;

-- Таблица пользователей
CREATE TABLE IF NOT EXISTS users (
  id        INTEGER PRIMARY KEY,
  login     TEXT NOT NULL UNIQUE,
  name      TEXT NOT NULL,
  role      TEXT NOT NULL DEFAULT 'user' CHECK(role IN ('user', 'moderator')),
  pass_hash TEXT NOT NULL,   -- scrypt: «соль:хеш», пароль в открытом виде не хранится
  email     TEXT,            -- в нижнем регистре, уникальна
  avatar    TEXT,            -- фото профиля: data URL (png/jpeg/webp) или NULL
  blocked_at   INTEGER,      -- когда аккаунт заблокирован модератором (NULL - не заблокирован)
  blocked_by   INTEGER REFERENCES users(id),
  block_reason TEXT          -- причина блокировки (её видит сам пользователь при попытке входа)
);

-- Таблица активных сессий
CREATE TABLE IF NOT EXISTS sessions (
  token      TEXT PRIMARY KEY,
  user_id    INTEGER NOT NULL REFERENCES users(id),
  created_at INTEGER NOT NULL
);

-- Таблица предложенных идей
CREATE TABLE IF NOT EXISTS ideas (
  id         INTEGER PRIMARY KEY,
  author_id  INTEGER NOT NULL REFERENCES users(id),
  title      TEXT NOT NULL,
  problem    TEXT NOT NULL,
  solution   TEXT NOT NULL,
  category   TEXT NOT NULL CHECK(category IN ('Учёба', 'Инфраструктура', 'Питание', 'Общежитие', 'Мероприятия', 'Цифровые сервисы')),
  status     TEXT NOT NULL DEFAULT 'Новое' CHECK(status IN ('Новое', 'На рассмотрении', 'Принято', 'Отклонено', 'Реализовано')),
  created_at INTEGER NOT NULL,
  image      TEXT,           -- фото к идее: data URL (png/jpeg/webp) или NULL
  del_reason TEXT,           -- сведения об удалении (запись не стирается, а скрывается)
  del_by     INTEGER REFERENCES users(id),
  del_at     INTEGER
);

-- Таблица голосов за идеи
CREATE TABLE IF NOT EXISTS votes (
  user_id INTEGER NOT NULL REFERENCES users(id),
  idea_id INTEGER NOT NULL REFERENCES ideas(id),
  PRIMARY KEY(user_id, idea_id)   -- не более одного голоса пользователя за идею
);

-- Таблица комментариев
CREATE TABLE IF NOT EXISTS comments (
  id         INTEGER PRIMARY KEY,
  idea_id    INTEGER NOT NULL REFERENCES ideas(id),
  user_id    INTEGER NOT NULL REFERENCES users(id),
  text       TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  del_reason TEXT,
  del_by     INTEGER REFERENCES users(id),
  del_at     INTEGER
);

-- Таблица истории изменения статусов
CREATE TABLE IF NOT EXISTS status_history (
  id          INTEGER PRIMARY KEY,
  idea_id     INTEGER NOT NULL REFERENCES ideas(id),
  from_status TEXT NOT NULL,
  to_status   TEXT NOT NULL,
  note        TEXT NOT NULL CHECK(length(trim(note)) > 0),
  mod_id      INTEGER NOT NULL REFERENCES users(id),
  at          INTEGER NOT NULL
);

-- Индексы для ускорения поиска и уникальности почты
CREATE UNIQUE INDEX IF NOT EXISTS idx_users_email ON users(email);
CREATE INDEX IF NOT EXISTS idx_ideas_status       ON ideas(status);
CREATE INDEX IF NOT EXISTS idx_votes_idea         ON votes(idea_id);
CREATE INDEX IF NOT EXISTS idx_comments_idea      ON comments(idea_id);
CREATE INDEX IF NOT EXISTS idx_history_idea       ON status_history(idea_id);

CREATE TABLE IF NOT EXISTS pending_registrations (
  email      TEXT PRIMARY KEY,
  login      TEXT NOT NULL,
  name       TEXT NOT NULL,
  pass_hash  TEXT NOT NULL,
  code       TEXT NOT NULL,
  expires_at INTEGER NOT NULL,
  attempts   INTEGER NOT NULL DEFAULT 0
);