// Бизнес-логика: все проверки прав, значений и переходов статусов выполняются здесь, на сервере.
// Скрытие кнопок на странице права не заменяет.
'use strict';

const crypto = require('node:crypto');

const { sendVerificationCode } = require('./mailer');
const { HttpError, badRequest, unauthorized, forbidden, notFound } = require('./errors');
const { hashPassword, passwordMatches, newToken, verifyEmailDomain } = require('./security');
const {
  CATEGORIES, STATUSES, TRANSITIONS, LOGIN_PATTERN, EMAIL_PATTERN,
  AVATAR_MAX_BYTES, IDEA_IMAGE_MAX_BYTES,
  toStr, charCount, cleanText, cleanName, cleanNewPassword, cleanIdeaFields, imageToDataUrl,
} = require('./validation');

// Столбцы идеи без самого фото: тяжёлое поле не нужно ни в ленте, ни при проверках
const IDEA_COLUMNS = `i.id, i.author_id, i.title, i.problem, i.solution, i.category, i.status, i.created_at,
  i.del_reason, i.del_by, i.del_at, (i.image IS NOT NULL) AS has_image`;

// Запрос идей вместе с именем автора, числом голосов и числом (неудалённых) комментариев
const IDEA_SELECT = `SELECT ${IDEA_COLUMNS}, a.name AS author, d.name AS del_name,
  (SELECT COUNT(*) FROM votes v WHERE v.idea_id = i.id) AS votes,
  (SELECT COUNT(*) FROM comments c WHERE c.idea_id = i.id AND c.del_at IS NULL) AS comments
  FROM ideas i
  JOIN users a ON a.id = i.author_id
  LEFT JOIN users d ON d.id = i.del_by`;

const now = () => Date.now();

class Service {
  // db - открытая база; checkEmailDomain - функция проверки домена почты (можно подменить)
  constructor(db, checkEmailDomain = verifyEmailDomain) {
    this.db = db;
    this.checkEmailDomain = checkEmailDomain;
  }

  // ---------- короткие обёртки над SQL ----------

  // Все найденные строки (список)
  all(sql, ...args) {
    return this.db.prepare(sql).all(...args).map(row => ({ ...row }));
  }

  // Одна строка или null
  one(sql, ...args) {
    const row = this.db.prepare(sql).get(...args);
    return row ? { ...row } : null;
  }

  // Изменение данных (INSERT / UPDATE / DELETE)
  run(sql, ...args) {
    return this.db.prepare(sql).run(...args);
  }

  // Всё внутри функции выполняется одной транзакцией; при любой ошибке все изменения откатываются
  transaction(action) {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const result = action();
      this.db.exec('COMMIT');
      return result;
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
  }

  // ---------- пользователи и права ----------

  // Пользователь по токену сеанса (из cookie) или null. Само фото профиля не загружается: только отметка hasAvatar.
  findUser(token) {
    if (!token) return null;
    const row = this.one(
      `SELECT u.id, u.login, u.name, u.role, u.email, u.pass_hash, u.blocked_at, (u.avatar IS NOT NULL) AS has_avatar
       FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token = ?`, token);
    if (!row) return null;
    // Заблокированный аккаунт больше не считается вошедшим, даже если сеанс остался
    if (row.blocked_at !== null) {
      this.run('DELETE FROM sessions WHERE user_id = ?', row.id);
      return null;
    }
    return {
      id: row.id, login: row.login, name: row.name, role: row.role, email: row.email,
      passHash: row.pass_hash, hasAvatar: Boolean(row.has_avatar),
    };
  }

  isModerator(user) {
    return Boolean(user) && user.role === 'moderator';
  }

  requireUser(user) {
    if (!user) throw unauthorized();
    return user;
  }

  requireModerator(user) {
    this.requireUser(user);
    if (!this.isModerator(user)) throw forbidden('Нужны права модератора');
    return user;
  }

  createSession(userId) {
    const token = newToken();
    this.run('INSERT INTO sessions(token, user_id, created_at) VALUES(?, ?, ?)', token, userId, now());
    return token;
  }

  // ---------- регистрация, вход, выход ----------

  // Шаг 1 регистрации: проверяет поля, сохраняет черновик и отправляет 6-значный код на почту
  async startRegistration(data) {
    const login = toStr(data.login).trim().toLowerCase();
    const email = toStr(data.email).trim().toLowerCase();
    const name = toStr(data.name).trim();
    const password = toStr(data.password);

    if (!LOGIN_PATTERN.test(login)) throw badRequest('Логин: 3–30 символов, латиница, цифры и _ . -', 'login');
    if (!email) throw badRequest('Укажите электронную почту', 'email');
    if (email.length > 254 || email.includes('..') || !EMAIL_PATTERN.test(email)) {
      throw badRequest('Введите адрес почты в формате name@example.com', 'email');
    }
    if (charCount(name) < 2 || charCount(name) > 40) throw badRequest('Имя: от 2 до 40 символов', 'name');
    if (charCount(password) < 6 || charCount(password) > 72) throw badRequest('Пароль: от 6 до 72 символов', 'password');

    if (this.one('SELECT 1 FROM users WHERE login = ?', login)) {
      throw new HttpError(409, 'Этот логин уже занят', 'login');
    }
    if (this.one('SELECT 1 FROM users WHERE email = ?', email)) {
      throw new HttpError(409, 'Эта почта уже зарегистрирована', 'email');
    }

    // Запрос к DNS может быть долгим, поэтому выполняется вне транзакции (если EMAIL_CHECK !== 'off')
    const domainState = await this.checkEmailDomain(email.split('@')[1]);
    if (domainState === 'none') throw badRequest('Такой почты не существует: у домена нет почтового сервера', 'email');
    if (domainState !== 'ok') throw badRequest('Не удалось проверить почту. Проверьте подключение к интернету и повторите', 'email');

    const passHash = hashPassword(password);
    const code = String(crypto.randomInt(100000, 1000000)); // 6 цифр
    const expiresAt = now() + 10 * 60 * 1000; // код действует 10 минут

    this.run(
      `INSERT OR REPLACE INTO pending_registrations(email, login, name, pass_hash, code, expires_at, attempts)
       VALUES(?, ?, ?, ?, ?, ?, 0)`,
      email, login, name, passHash, code, expiresAt
    );

    await this.deliverCode(email, code);
    return email;
  }

  // Отправляет код на почту. Если письмо не ушло (неверные настройки SMTP, нет сети) -
  // черновик удаляется, а человек видит понятное сообщение вместо страницы «Ошибка сервера».
  async deliverCode(email, code) {
    try {
      await sendVerificationCode(email, code);
    } catch (error) {
      console.error('[mailer] Не удалось отправить письмо:', error.message);
      this.run('DELETE FROM pending_registrations WHERE email = ?', email);
      throw badRequest('Не удалось отправить письмо с кодом. Проверьте адрес почты и попробуйте позже', 'email');
    }
  }

  // Повторная отправка кода: новый код, 10 минут жизни, счётчик попыток обнуляется.
  // Чаще раза в минуту отправлять нельзя (время последней отправки = expires_at - 10 минут).
  async resendCode(email) {
    const cleanEmail = toStr(email).trim().toLowerCase();
    const pending = this.one('SELECT * FROM pending_registrations WHERE email = ?', cleanEmail);
    if (!pending) throw badRequest('Заявка не найдена или устарела. Заполните форму регистрации заново', 'code');

    const TTL = 10 * 60 * 1000;
    const COOLDOWN = 60 * 1000;
    const sentAt = pending.expires_at - TTL;
    if (now() - sentAt < COOLDOWN) {
      const wait = Math.ceil((COOLDOWN - (now() - sentAt)) / 1000);
      throw badRequest(`Новый код можно запросить через ${wait} сек.`, 'code');
    }

    const code = String(crypto.randomInt(100000, 1000000));
    this.run(
      'UPDATE pending_registrations SET code = ?, expires_at = ?, attempts = 0 WHERE email = ?',
      code, now() + TTL, cleanEmail
    );
    await this.deliverCode(cleanEmail, code);
  }

  // Шаг 2 регистрации: проверяет 6-значный код из письма, создаёт аккаунт и открывает сеанс
  verifyRegistration(email, inputCode) {
    const cleanEmail = toStr(email).trim().toLowerCase();
    const code = toStr(inputCode).trim();
    const pending = this.one('SELECT * FROM pending_registrations WHERE email = ?', cleanEmail);

    if (!pending) throw badRequest('Заявка не найдена или устарела. Заполните форму регистрации заново', 'code');
    if (pending.expires_at < now()) {
      this.run('DELETE FROM pending_registrations WHERE email = ?', cleanEmail);
      throw badRequest('Срок действия кода истёк. Зарегистрируйтесь заново', 'code');
    }
    if (pending.attempts >= 5) {
      this.run('DELETE FROM pending_registrations WHERE email = ?', cleanEmail);
      throw badRequest('Превышено число попыток ввода кода. Зарегистрируйтесь заново', 'code');
    }
    if (pending.code !== code) {
      this.run('UPDATE pending_registrations SET attempts = attempts + 1 WHERE email = ?', cleanEmail);
      throw badRequest('Неверный код из письма', 'code');
    }

    return this.transaction(() => {
      if (this.one('SELECT 1 FROM users WHERE login = ?', pending.login)) {
        throw new HttpError(409, 'Этот логин уже успели занять', 'code');
      }
      if (this.one('SELECT 1 FROM users WHERE email = ?', pending.email)) {
        throw new HttpError(409, 'Эта почта уже зарегистрирована', 'code');
      }

      // Роль всегда «user»: роль из формы не принимается
      const result = this.run(
        "INSERT INTO users(login, email, name, role, pass_hash) VALUES(?, ?, ?, 'user', ?)",
        pending.login, pending.email, pending.name, pending.pass_hash
      );
      this.run('DELETE FROM pending_registrations WHERE email = ?', cleanEmail);
      return this.createSession(Number(result.lastInsertRowid));
    });
  }

  // Вход по логину или по почте. Возвращает токен для cookie.
  login(identifier, password) {
    const ident = toStr(identifier).trim().toLowerCase();
    const user = this.one('SELECT * FROM users WHERE login = ? OR email = ?', ident, ident);
    if (!user || !passwordMatches(toStr(password), user.pass_hash)) {
      throw unauthorized('Неверный логин или пароль');
    }
    // Причину показываем только тому, кто знает пароль
    if (user.blocked_at !== null) {
      throw forbidden(`Аккаунт заблокирован модератором. Причина: ${user.block_reason}`);
    }
    return this.createSession(user.id);
  }

  logout(token) {
    if (token) this.run('DELETE FROM sessions WHERE token = ?', token);
  }

  // ---------- общая статистика и список пользователей ----------

  stats() {
    const count = sql => this.one(sql).n;
    return {
      ideas: count('SELECT COUNT(*) AS n FROM ideas WHERE del_at IS NULL'),
      users: count('SELECT COUNT(*) AS n FROM users'),
    };
  }

  // Список пользователей для раздела модератора
  users(actor) {
    this.requireModerator(actor);
    return this.all(`SELECT u.id, u.login, u.name, u.role, u.blocked_at, u.block_reason,
      (SELECT COUNT(*) FROM ideas i WHERE i.author_id = u.id AND i.del_at IS NULL) AS ideas,
      (SELECT COUNT(*) FROM comments c WHERE c.user_id = u.id AND c.del_at IS NULL) AS comments
      FROM users u ORDER BY u.id`);
  }

  // ---------- настройки аккаунта (действуют только на самого пользователя) ----------

  updateName(user, name) {
    this.requireUser(user);
    this.run('UPDATE users SET name = ? WHERE id = ?', cleanName(name), user.id);
  }

  // file - загруженный файл { data: Buffer }
  setAvatar(user, file) {
    this.requireUser(user);
    const avatar = imageToDataUrl(file, AVATAR_MAX_BYTES, 'avatar');
    this.run('UPDATE users SET avatar = ? WHERE id = ?', avatar, user.id);
  }

  removeAvatar(user) {
    this.requireUser(user);
    this.run('UPDATE users SET avatar = NULL WHERE id = ?', user.id);
  }

  // Фото профиля (data URL) или null
  avatar(user) {
    this.requireUser(user);
    const row = this.one('SELECT avatar FROM users WHERE id = ?', user.id);
    return row ? row.avatar : null;
  }

  // token - текущий сеанс: он остаётся, а на остальных устройствах пользователь выходит из аккаунта
  changePassword(user, token, current, newPassword) {
    this.requireUser(user);
    if (!passwordMatches(toStr(current), user.passHash)) throw badRequest('Неверный текущий пароль', 'current');

    const password = cleanNewPassword(newPassword, 'Новый пароль');
    if (password === toStr(current)) throw badRequest('Новый пароль должен отличаться от текущего', 'password');

    const passHash = hashPassword(password);
    this.transaction(() => {
      this.run('UPDATE users SET pass_hash = ? WHERE id = ?', passHash, user.id);
      this.run('DELETE FROM sessions WHERE user_id = ? AND token <> ?', user.id, token);
    });
  }

  // ---------- представление идеи для страницы ----------

  ideaView(row, viewer) {
    const deleted = row.del_at !== null;
    return {
      id: row.id,
      title: row.title,
      problem: row.problem,
      solution: row.solution,
      category: row.category,
      status: row.status,
      authorId: row.author_id,
      author: row.author,
      created: row.created_at,
      votes: row.votes,
      comments: row.comments,
      imageUrl: row.has_image ? `/idea/${row.id}/image` : null,
      isDeleted: deleted,
      // Сведения об удалении видит только модератор
      del: this.isModerator(viewer) && deleted
        ? { reason: row.del_reason, by: row.del_name, at: row.del_at }
        : null,
    };
  }

  // Порядок идей: по голосам или (по умолчанию) сначала новые
  sortIdeas(ideas, sort) {
    if (sort === 'votes') return ideas.sort((a, b) => b.votes - a.votes || b.created - a.created || b.id - a.id);
    return ideas.sort((a, b) => b.created - a.created || b.id - a.id);
  }

  // Идея без фото; ошибка 404, если её нет
  findIdea(ideaId) {
    const idea = this.one(`SELECT ${IDEA_COLUMNS} FROM ideas i WHERE i.id = ?`, ideaId);
    if (!idea) throw notFound();
    return idea;
  }

  // То же, но удалённые идеи считаются несуществующими
  findPublicIdea(ideaId) {
    const idea = this.findIdea(ideaId);
    if (idea.del_at !== null) throw notFound();
    return idea;
  }

  countVotes(ideaId) {
    return this.one('SELECT COUNT(*) AS n FROM votes WHERE idea_id = ?', ideaId).n;
  }

  // ---------- чтение идей ----------

  // Лента. filters: { cat, status, q (поиск по тексту), sort }
  list(viewer, filters = {}) {
    const rows = this.all(`${IDEA_SELECT} WHERE i.del_at IS NULL`);
    let ideas = rows.map(row => this.ideaView(row, viewer));

    if (filters.cat) {
      if (!CATEGORIES.includes(filters.cat)) throw badRequest('Недопустимая категория');
      ideas = ideas.filter(idea => idea.category === filters.cat);
    }
    if (filters.status) {
      if (!STATUSES.includes(filters.status)) throw badRequest('Недопустимый статус');
      ideas = ideas.filter(idea => idea.status === filters.status);
    }
    const query = toStr(filters.q).trim().toLowerCase();
    if (query) {
      ideas = ideas.filter(idea => `${idea.title} ${idea.problem} ${idea.solution}`.toLowerCase().includes(query));
    }
    return this.sortIdeas(ideas, filters.sort);
  }

  // Идеи самого пользователя («Мои предложения»)
  mine(user) {
    this.requireUser(user);
    const rows = this.all(`${IDEA_SELECT} WHERE i.author_id = ? AND i.del_at IS NULL`, user.id);
    return this.sortIdeas(rows.map(row => this.ideaView(row, user)));
  }

  // Все идеи, включая удалённые, для раздела модератора
  modList(moderator) {
    this.requireModerator(moderator);
    return this.sortIdeas(this.all(IDEA_SELECT).map(row => this.ideaView(row, moderator)));
  }

  // Одна идея с комментариями. Удалённую идею видит только модератор.
  get(viewer, ideaId) {
    const moderator = this.isModerator(viewer);
    const row = this.one(`${IDEA_SELECT} WHERE i.id = ?`, ideaId);
    if (!row || (row.del_at !== null && !moderator)) throw notFound();

    const comments = this.all(
      `SELECT c.*, a.name AS author, d.name AS del_name FROM comments c
       JOIN users a ON a.id = c.user_id LEFT JOIN users d ON d.id = c.del_by
       WHERE c.idea_id = ? ORDER BY c.created_at, c.id`, row.id
    ).map(comment => {
      const deleted = comment.del_at !== null;
      return {
        id: comment.id,
        author: comment.author,
        created: comment.created_at,
        deleted,
        // Текст удалённого комментария обычному пользователю не отдаётся вообще
        text: deleted && !moderator ? null : comment.text,
        del: deleted && moderator ? { reason: comment.del_reason, by: comment.del_name } : null,
      };
    });

    return { ...this.ideaView(row, viewer), comments };
  }

  // Фото идеи (data URL). У удалённой идеи фото видит только модератор.
  ideaImage(viewer, ideaId) {
    const row = this.one('SELECT image, del_at FROM ideas WHERE id = ?', ideaId);
    if (!row || !row.image) throw notFound();
    if (row.del_at !== null && !this.isModerator(viewer)) throw notFound();
    return row.image;
  }

  // Комментарий по номеру (для страницы удаления); ошибка 404, если его нет
  findComment(commentId) {
    const comment = this.one('SELECT * FROM comments WHERE id = ?', commentId);
    if (!comment) throw notFound();
    return { id: comment.id, ideaId: comment.idea_id, deleted: comment.del_at !== null };
  }

  // ---------- создание и правка идей ----------

  // data - поля формы; image - загруженный файл или null. Возвращает номер новой идеи.
  create(user, data, image) {
    this.requireUser(user);
    const fields = cleanIdeaFields(data);
    const imageUrl = image ? imageToDataUrl(image, IDEA_IMAGE_MAX_BYTES, 'image') : null;

    const result = this.run(
      `INSERT INTO ideas(author_id, title, problem, solution, category, status, image, created_at)
       VALUES(?, ?, ?, ?, ?, 'Новое', ?, ?)`,
      user.id, fields.title, fields.problem, fields.solution, fields.category, imageUrl, now());
    return Number(result.lastInsertRowid);
  }

  // Правка своей идеи. Фото: newImage - новый файл (или null), removeImage - убрать фото.
  update(user, ideaId, data, newImage, removeImage) {
    this.requireUser(user);
    const fields = cleanIdeaFields(data);
    const imageUrl = newImage ? imageToDataUrl(newImage, IDEA_IMAGE_MAX_BYTES, 'image') : null;

    return this.transaction(() => {
      const idea = this.findPublicIdea(ideaId);
      if (idea.author_id !== user.id) throw forbidden('Редактировать можно только свои идеи');
      if (idea.status !== 'Новое') throw forbidden('После начала рассмотрения редактирование запрещено');

      this.run('UPDATE ideas SET title = ?, problem = ?, solution = ?, category = ? WHERE id = ?',
        fields.title, fields.problem, fields.solution, fields.category, idea.id);
      if (imageUrl) this.run('UPDATE ideas SET image = ? WHERE id = ?', imageUrl, idea.id);
      else if (removeImage) this.run('UPDATE ideas SET image = NULL WHERE id = ?', idea.id);
      return idea.id;
    });
  }

  // ---------- голоса и комментарии ----------

  // Голос за идею. Повторный голос игнорируется. Возвращает число голосов.
  vote(user, ideaId) {
    this.requireUser(user);
    return this.transaction(() => {
      const idea = this.findPublicIdea(ideaId);
      this.run('INSERT OR IGNORE INTO votes(user_id, idea_id) VALUES(?, ?)', user.id, idea.id);
      return this.countVotes(idea.id);
    });
  }

  // Снятие своего голоса. Возвращает число голосов.
  unvote(user, ideaId) {
    this.requireUser(user);
    return this.transaction(() => {
      const idea = this.findPublicIdea(ideaId);
      this.run('DELETE FROM votes WHERE user_id = ? AND idea_id = ?', user.id, idea.id);
      return this.countVotes(idea.id);
    });
  }

  comment(user, ideaId, text) {
    this.requireUser(user);
    const clean = cleanText(text, 'comment', 'Комментарий');
    this.findPublicIdea(ideaId);
    this.run('INSERT INTO comments(idea_id, user_id, text, created_at) VALUES(?, ?, ?, ?)',
      ideaId, user.id, clean, now());
  }

  // ---------- модерация ----------

  // Смена статуса идеи с обязательным пояснением; переход должен быть разрешён таблицей TRANSITIONS
  setStatus(moderator, ideaId, to, note) {
    this.requireModerator(moderator);
    this.transaction(() => {
      const idea = this.findPublicIdea(ideaId);
      if (!STATUSES.includes(to)) throw badRequest('Недопустимый статус', 'to');
      const cleanNote = cleanText(note, 'note', 'Пояснение');
      if (!TRANSITIONS[idea.status].includes(to)) {
        throw badRequest(`Переход «${idea.status}» → «${to}» не разрешён`, 'to');
      }
      this.run('INSERT INTO status_history(idea_id, from_status, to_status, note, mod_id, at) VALUES(?, ?, ?, ?, ?, ?)',
        idea.id, idea.status, to, cleanNote, moderator.id, now());
      this.run('UPDATE ideas SET status = ? WHERE id = ?', to, idea.id);
    });
  }

  // Удаление идеи модератором: запись не стирается, а скрывается от пользователей
  deleteIdea(moderator, ideaId, reason) {
    this.requireModerator(moderator);
    const cleanReason = cleanText(reason, 'reason', 'Причина');
    this.transaction(() => {
      const idea = this.findIdea(ideaId);
      if (idea.del_at !== null) throw badRequest('Идея уже удалена');
      this.run('UPDATE ideas SET del_reason = ?, del_by = ?, del_at = ? WHERE id = ?',
        cleanReason, moderator.id, now(), idea.id);
    });
  }

  // Удаление комментария модератором. Возвращает номер идеи, к которой он относился.
  deleteComment(moderator, commentId, reason) {
    this.requireModerator(moderator);
    const cleanReason = cleanText(reason, 'reason', 'Причина');
    return this.transaction(() => {
      const comment = this.one('SELECT * FROM comments WHERE id = ?', commentId);
      if (!comment) throw notFound();
      if (comment.del_at !== null) throw badRequest('Комментарий уже удалён');
      this.run('UPDATE comments SET del_reason = ?, del_by = ?, del_at = ? WHERE id = ?',
        cleanReason, moderator.id, now(), comment.id);
      return comment.idea_id;
    });
  }

  // ---------- управление аккаунтами (только модератор) ----------

  // Правила действий над аккаунтом. Одни и те же и для страницы подтверждения, и для самого действия.
  //   action: 'block' | 'unblock' | 'delete' | 'promote' | 'demote'
  // Возвращает данные выбранного аккаунта.
  checkAccountAction(moderator, userId, action) {
    this.requireModerator(moderator);
    const target = this.one(
      'SELECT id, login, name, role, blocked_at FROM users WHERE id = ?', userId);
    if (!target) throw notFound();

    if (target.id === moderator.id) throw badRequest('Нельзя применить это действие к своему аккаунту');

    const isModerator = target.role === 'moderator';
    const isBlocked = target.blocked_at !== null;
    if ((action === 'block' || action === 'delete') && isModerator) {
      throw badRequest('Сначала снимите с аккаунта права модератора');
    }
    if (action === 'block' && isBlocked) throw badRequest('Аккаунт уже заблокирован');
    if (action === 'unblock' && !isBlocked) throw badRequest('Аккаунт не заблокирован');
    if (action === 'promote' && isModerator) throw badRequest('Этот аккаунт уже модераторский');
    if (action === 'promote' && isBlocked) throw badRequest('Заблокированный аккаунт нельзя сделать модератором: сначала разблокируйте его');
    if (action === 'demote' && !isModerator) throw badRequest('Этот аккаунт не модераторский');
    return target;
  }

  // Блокировка: сеансы закрываются, войти нельзя, пока модератор не разблокирует. Причина обязательна.
  blockUser(moderator, userId, reason) {
    this.requireModerator(moderator);
    const cleanReason = cleanText(reason, 'reason', 'Причина');
    this.transaction(() => {
      const target = this.checkAccountAction(moderator, userId, 'block');
      this.run('UPDATE users SET blocked_at = ?, blocked_by = ?, block_reason = ? WHERE id = ?',
        now(), moderator.id, cleanReason, target.id);
      this.run('DELETE FROM sessions WHERE user_id = ?', target.id);
    });
  }

  unblockUser(moderator, userId) {
    this.transaction(() => {
      const target = this.checkAccountAction(moderator, userId, 'unblock');
      this.run('UPDATE users SET blocked_at = NULL, blocked_by = NULL, block_reason = NULL WHERE id = ?', target.id);
    });
  }

  // Назначение и снятие прав модератора. Роль читается из базы при каждом запросе, поэтому действует сразу.
  setRole(moderator, userId, role) {
    if (role !== 'moderator' && role !== 'user') throw badRequest('Недопустимая роль', 'role');
    this.transaction(() => {
      const target = this.checkAccountAction(moderator, userId, role === 'moderator' ? 'promote' : 'demote');
      this.run('UPDATE users SET role = ? WHERE id = ?', role, target.id);
    });
  }

  // Полное удаление аккаунта вместе с его идеями, комментариями и голосами. Необратимо.
  // Аккаунт, оставивший следы в модерации (смена статусов, удаления, блокировки), удалить нельзя:
  // эти записи ссылаются на него, поэтому такой аккаунт можно только заблокировать.
  deleteUser(moderator, userId) {
    this.transaction(() => {
      const target = this.checkAccountAction(moderator, userId, 'delete');
      const traces = this.one(
        `SELECT (SELECT COUNT(*) FROM status_history WHERE mod_id = ?)
              + (SELECT COUNT(*) FROM ideas WHERE del_by = ?)
              + (SELECT COUNT(*) FROM comments WHERE del_by = ?)
              + (SELECT COUNT(*) FROM users WHERE blocked_by = ?) AS n`,
        target.id, target.id, target.id, target.id).n;
      if (traces > 0) {
        throw badRequest('Этот аккаунт участвовал в модерации, и записи об этом хранятся в истории. Удалить его нельзя, заблокируйте его вместо удаления');
      }

      const own = 'SELECT id FROM ideas WHERE author_id = ?';
      this.run(`DELETE FROM votes WHERE user_id = ? OR idea_id IN (${own})`, target.id, target.id);
      this.run(`DELETE FROM comments WHERE user_id = ? OR idea_id IN (${own})`, target.id, target.id);
      this.run(`DELETE FROM status_history WHERE idea_id IN (${own})`, target.id);
      this.run('DELETE FROM ideas WHERE author_id = ?', target.id);
      this.run('DELETE FROM sessions WHERE user_id = ?', target.id);
      this.run('DELETE FROM pending_registrations WHERE email = (SELECT email FROM users WHERE id = ?)', target.id);
      this.run('DELETE FROM users WHERE id = ?', target.id);
    });
  }
}

// Хеш содержимого картинки: нужен браузеру, чтобы не скачивать неизменившееся фото повторно
function imageEtag(dataUrl) {
  return `"${crypto.createHash('sha1').update(dataUrl).digest('base64url')}"`;
}

module.exports = { Service, imageEtag };
