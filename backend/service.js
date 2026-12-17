// Главные правила сайта: регистрация, вход, идеи, голоса, комментарии и проверка прав.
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

const IDEA_COLUMNS = `i.id, i.author_id, i.title, i.problem, i.solution, i.category, i.status, i.created_at,
  i.del_reason, i.del_by, i.del_at, (i.image IS NOT NULL) AS has_image`;

const IDEA_SELECT = `SELECT ${IDEA_COLUMNS}, a.name AS author, d.name AS del_name,
  (SELECT COUNT(*) FROM votes v WHERE v.idea_id = i.id) AS votes,
  (SELECT COUNT(*) FROM comments c WHERE c.idea_id = i.id AND c.del_at IS NULL) AS comments
  FROM ideas i
  JOIN users a ON a.id = i.author_id
  LEFT JOIN users d ON d.id = i.del_by`;

const now = () => Date.now();

const CODE_TTL = 10 * 60 * 1000;
const RESEND_PAUSE = 60 * 1000;
const newCode = () => String(crypto.randomInt(100000, 1000000));

class Service {
  constructor(db, checkEmailDomain = verifyEmailDomain) {
    this.db = db;
    this.checkEmailDomain = checkEmailDomain;
  }

  all(sql, ...args) {
    return this.db.prepare(sql).all(...args).map(row => ({ ...row }));
  }

  one(sql, ...args) {
    const row = this.db.prepare(sql).get(...args);
    return row ? { ...row } : null;
  }

  run(sql, ...args) {
    return this.db.prepare(sql).run(...args);
  }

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

  findUser(token) {
    if (!token) return null;
    const row = this.one(
      `SELECT u.id, u.login, u.name, u.role, u.email, u.pass_hash, u.blocked_at, (u.avatar IS NOT NULL) AS has_avatar
       FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token = ?`, token);
    if (!row) return null;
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
    cleanName(name);
    cleanNewPassword(password);

    if (this.one('SELECT 1 FROM users WHERE login = ?', login)) {
      throw new HttpError(409, 'Этот логин уже занят', 'login');
    }
    if (this.one('SELECT 1 FROM users WHERE email = ?', email)) {
      throw new HttpError(409, 'Эта почта уже зарегистрирована', 'email');
    }

    const domainState = await this.checkEmailDomain(email.split('@')[1]);
    if (domainState === 'none') throw badRequest('Такой почты не существует: у домена нет почтового сервера', 'email');
    if (domainState !== 'ok') throw badRequest('Не удалось проверить почту. Проверьте подключение к интернету и повторите', 'email');

    const passHash = hashPassword(password);
    const code = newCode();

    this.run(
      `INSERT OR REPLACE INTO pending_registrations(email, login, name, pass_hash, code, expires_at, attempts)
       VALUES(?, ?, ?, ?, ?, ?, 0)`,
      email, login, name, passHash, code, now() + CODE_TTL
    );

    await this.deliverCode(email, code);
    return email;
  }

  async deliverCode(email, code) {
    try {
      await sendVerificationCode(email, code);
    } catch (error) {
      console.error('[mailer] Не удалось отправить письмо:', error.message);
      this.run('DELETE FROM pending_registrations WHERE email = ?', email);
      throw badRequest('Не удалось отправить письмо с кодом. Проверьте адрес почты и попробуйте позже', 'email');
    }
  }

  async resendCode(email) {
    const cleanEmail = toStr(email).trim().toLowerCase();
    const pending = this.one('SELECT * FROM pending_registrations WHERE email = ?', cleanEmail);
    if (!pending) throw badRequest('Заявка не найдена или устарела. Заполните форму регистрации заново', 'code');

    const sentAt = pending.expires_at - CODE_TTL;
    if (now() - sentAt < RESEND_PAUSE) {
      const wait = Math.ceil((RESEND_PAUSE - (now() - sentAt)) / 1000);
      throw badRequest(`Новый код можно запросить через ${wait} сек.`, 'code');
    }

    const code = newCode();
    this.run(
      'UPDATE pending_registrations SET code = ?, expires_at = ?, attempts = 0 WHERE email = ?',
      code, now() + CODE_TTL, cleanEmail
    );
    await this.deliverCode(cleanEmail, code);
  }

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

      const result = this.run(
        "INSERT INTO users(login, email, name, role, pass_hash) VALUES(?, ?, ?, 'user', ?)",
        pending.login, pending.email, pending.name, pending.pass_hash
      );
      this.run('DELETE FROM pending_registrations WHERE email = ?', cleanEmail);
      return this.createSession(Number(result.lastInsertRowid));
    });
  }

  login(identifier, password) {
    const ident = toStr(identifier).trim().toLowerCase();
    const user = this.one('SELECT * FROM users WHERE login = ? OR email = ?', ident, ident);
    if (!user || !passwordMatches(toStr(password), user.pass_hash)) {
      throw unauthorized('Неверный логин или пароль');
    }
    if (user.blocked_at !== null) {
      throw forbidden(`Аккаунт заблокирован модератором. Причина: ${user.block_reason}`);
    }
    return this.createSession(user.id);
  }

  logout(token) {
    if (token) this.run('DELETE FROM sessions WHERE token = ?', token);
  }

  stats() {
    const count = sql => this.one(sql).n;
    return {
      ideas: count('SELECT COUNT(*) AS n FROM ideas WHERE del_at IS NULL'),
      users: count('SELECT COUNT(*) AS n FROM users'),
    };
  }

  users(actor) {
    this.requireModerator(actor);
    return this.all(`SELECT u.id, u.login, u.name, u.role, u.blocked_at, u.block_reason,
      (SELECT COUNT(*) FROM ideas i WHERE i.author_id = u.id AND i.del_at IS NULL) AS ideas,
      (SELECT COUNT(*) FROM comments c WHERE c.user_id = u.id AND c.del_at IS NULL) AS comments
      FROM users u ORDER BY u.id`);
  }

  updateName(user, name) {
    this.requireUser(user);
    this.run('UPDATE users SET name = ? WHERE id = ?', cleanName(name), user.id);
  }

  setAvatar(user, file) {
    this.requireUser(user);
    const avatar = imageToDataUrl(file, AVATAR_MAX_BYTES, 'avatar');
    this.run('UPDATE users SET avatar = ? WHERE id = ?', avatar, user.id);
  }

  removeAvatar(user) {
    this.requireUser(user);
    this.run('UPDATE users SET avatar = NULL WHERE id = ?', user.id);
  }

  avatar(user) {
    this.requireUser(user);
    const row = this.one('SELECT avatar FROM users WHERE id = ?', user.id);
    return row ? row.avatar : null;
  }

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
      del: this.isModerator(viewer) && deleted
        ? { reason: row.del_reason, by: row.del_name, at: row.del_at }
        : null,
    };
  }

  sortIdeas(ideas, sort) {
    if (sort === 'votes') return ideas.sort((a, b) => b.votes - a.votes || b.created - a.created || b.id - a.id);
    return ideas.sort((a, b) => b.created - a.created || b.id - a.id);
  }

  findIdea(ideaId) {
    const idea = this.one(`SELECT ${IDEA_COLUMNS} FROM ideas i WHERE i.id = ?`, ideaId);
    if (!idea) throw notFound();
    return idea;
  }

  findPublicIdea(ideaId) {
    const idea = this.findIdea(ideaId);
    if (idea.del_at !== null) throw notFound();
    return idea;
  }

  countVotes(ideaId) {
    return this.one('SELECT COUNT(*) AS n FROM votes WHERE idea_id = ?', ideaId).n;
  }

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

  mine(user) {
    this.requireUser(user);
    const rows = this.all(`${IDEA_SELECT} WHERE i.author_id = ? AND i.del_at IS NULL`, user.id);
    return this.sortIdeas(rows.map(row => this.ideaView(row, user)));
  }

  modList(moderator) {
    this.requireModerator(moderator);
    return this.sortIdeas(this.all(IDEA_SELECT).map(row => this.ideaView(row, moderator)));
  }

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
        text: deleted && !moderator ? null : comment.text,
        del: deleted && moderator ? { reason: comment.del_reason, by: comment.del_name } : null,
      };
    });

    return { ...this.ideaView(row, viewer), comments };
  }

  ideaImage(viewer, ideaId) {
    const row = this.one('SELECT image, del_at FROM ideas WHERE id = ?', ideaId);
    if (!row || !row.image) throw notFound();
    if (row.del_at !== null && !this.isModerator(viewer)) throw notFound();
    return row.image;
  }

  findComment(commentId) {
    const comment = this.one('SELECT * FROM comments WHERE id = ?', commentId);
    if (!comment) throw notFound();
    return { id: comment.id, ideaId: comment.idea_id, deleted: comment.del_at !== null };
  }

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

  vote(user, ideaId) {
    this.requireUser(user);
    return this.transaction(() => {
      const idea = this.findPublicIdea(ideaId);
      this.run('INSERT OR IGNORE INTO votes(user_id, idea_id) VALUES(?, ?)', user.id, idea.id);
      return this.countVotes(idea.id);
    });
  }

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

  setRole(moderator, userId, role) {
    if (role !== 'moderator' && role !== 'user') throw badRequest('Недопустимая роль', 'role');
    this.transaction(() => {
      const target = this.checkAccountAction(moderator, userId, role === 'moderator' ? 'promote' : 'demote');
      this.run('UPDATE users SET role = ? WHERE id = ?', role, target.id);
    });
  }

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

function imageEtag(dataUrl) {
  return `"${crypto.createHash('sha1').update(dataUrl).digest('base64url')}"`;
}

module.exports = { Service, imageEtag };
