// Страницы сайта: для каждого адреса здесь описано, что делать с запросом.
// Обработчик берёт данные из сервиса (service.js), раскладывает их по HTML-шаблонам
// из папки frontend/templates и отправляет страницу браузеру.
'use strict';

const { HttpError, badRequest, unauthorized } = require('./errors');
const { CATEGORIES } = require('./validation');
const { render, renderList, formatDate } = require('./templates');

const EXCERPT_LENGTH = 160; // сколько символов описания показывать в карточке идеи

// =============================== Мелкие помощники ===============================

// Первая буква имени для аватара-кружка
function initialOf(name) {
  const first = [...String(name || '?')][0] || '?';
  return first.toUpperCase();
}

// Аватар: фото профиля или кружок с первой буквой. size: '', 'sm' или 'lg'
function avatarHtml(name, hasPhoto, size = '') {
  return hasPhoto
    ? render('partials/avatar-photo', { size })
    : render('partials/avatar-initial', { size, initial: initialOf(name) });
}

// { cat: 'Учёба', q: '' } -> '?cat=%D0%A3...' (пустые значения пропускаются)
function queryString(params) {
  const query = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) if (value) query.set(key, value);
  const text = query.toString();
  return text ? `?${text}` : '';
}

// Ссылка, оформленная как кнопка. kind: '' (обычная), ' pr' (главная), ' dg' (опасная)
const buttonLink = (href, label, kind = '') => render('partials/button-link', { href, label, kind });

// Блок «пусто» / «ничего не найдено» / сообщение об ошибке
const emptyBlock = (title, text, action = '') => render('partials/empty', { title, text, action });

// Ошибка из сервиса -> данные для шаблона: сообщение показывается рядом с нужным полем (err_<поле>),
// а если поле не указано - над кнопкой формы (err_form). Непредвиденные ошибки пробрасываются дальше.
function fieldErrors(error) {
  const shown = error instanceof HttpError && [400, 401, 403, 409].includes(error.code);
  if (!shown) throw error;
  return { [`err_${error.field || 'form'}`]: error.message };
}

// Если файл не выбран, браузер всё равно присылает пустое поле. Считаем это «файла нет».
function uploadedFile(file) {
  return file && file.data.length > 0 ? file : null;
}

// Пользователь обязан быть вошедшим; иначе его отправят на страницу входа
function requireLogin(ctx) {
  if (!ctx.user) throw unauthorized();
  return ctx.user;
}

// ================================ Карточки идей ================================

function ideaCardHtml(idea) {
  const characters = [...idea.problem];
  const excerpt = characters.length > EXCERPT_LENGTH
    ? characters.slice(0, EXCERPT_LENGTH).join('') + '…'
    : idea.problem;

  return render('partials/idea-card', {
    id: idea.id,
    category: idea.category,
    author: idea.author,
    created: formatDate(idea.created),
    title: idea.title,
    excerpt,
    comments: idea.comments,
    photoClass: idea.imageUrl ? ' has-photo' : '',
    photo: idea.imageUrl ? render('partials/idea-photo', { url: idea.imageUrl, title: idea.title }) : '',
  });
}

const feedHtml = ideas => render('partials/feed', { cards: ideas.map(ideaCardHtml).join('') });

// ============================ Сборка страницы целиком ============================

// Подпись «текущая страница» для пункта меню
const currentAttr = (ctx, path) => (ctx.path === path ? ' aria-current="page"' : '');

function navHtml(ctx) {
  const current = {
    cur_ideas: currentAttr(ctx, '/ideas'),
    cur_login: currentAttr(ctx, '/login'),
    cur_register: currentAttr(ctx, '/register'),
    cur_new: currentAttr(ctx, '/new'),
    cur_mine: currentAttr(ctx, '/mine'),
    cur_mod: currentAttr(ctx, '/mod'),
    cur_settings: currentAttr(ctx, '/settings'),
  };
  if (!ctx.user) return render('partials/nav-guest', current);

  return render('partials/nav-user', {
    ...current,
    modLink: ctx.user.role === 'moderator' ? render('partials/nav-mod-link', current) : '',
    avatar: avatarHtml(ctx.user.name, ctx.user.hasAvatar, 'sm'),
    name: ctx.user.name,
  });
}

// Боковая панель с фильтром по категориям. В ссылках сохраняется текст поиска.
function sideHtml(filters) {
  const categories = [{ label: 'Все', cat: '' }, ...CATEGORIES.map(cat => ({ label: cat, cat }))];
  const chips = categories.map(({ label, cat }) => ({
    label,
    href: '/ideas' + queryString({ q: filters.q, cat }),
    current: (filters.cat || '') === cat ? ' aria-current="true"' : '',
  }));
  return render('partials/side', { chips: renderList('partials/chip', chips) });
}

// Сообщение об успешном действии: оно хранится в cookie и показывается один раз
function takeFlash(ctx) {
  const message = ctx.cookies.flash;
  if (!message) return '';
  ctx.clearCookie('flash');
  return render('partials/flash', { message });
}

// Собирает страницу: шапка + содержимое шаблона pages/<template> + боковая панель.
// Параметры: title - заголовок вкладки; template - имя шаблона; data - данные для него;
// bodyClass - 'home' или 'auth' (страницы без боковой панели); side - показывать ли боковую панель.
function pageHtml(ctx, { title, template, data = {}, bodyClass = '', side = true, filters = {} }) {
  return render('layout', {
    title: `${title} — Есть идея`,
    bodyClass,
    q: filters.q || '',
    cat: filters.cat || '',
    nav: navHtml(ctx),
    flash: takeFlash(ctx),
    content: render(`pages/${template}`, data),
    side: side ? sideHtml(filters) : '',
  });
}

// Страница с готовым блоком вместо шаблона (сообщение «ничего нет», ошибка)
function messageHtml(ctx, title, text, action) {
  return render('layout', {
    title: `${title} — Есть идея`,
    bodyClass: '',
    q: '', cat: '',
    nav: navHtml(ctx),
    flash: takeFlash(ctx),
    content: emptyBlock(title, text, action),
    side: sideHtml({}),
  });
}

// Страница для ошибки, которая дошла до самого верха (нет прав, не найдено и т. д.)
function errorPage(ctx, error) {
  if (!(error instanceof HttpError)) {
    console.error(error);
    error = new HttpError(500, 'Внутренняя ошибка сервера');
  }
  if (error.code === 401) return ctx.redirect('/login'); // нужно войти

  const titles = { 400: 'Ошибка запроса', 403: 'Нет доступа', 404: 'Не найдено', 409: 'Конфликт', 413: 'Слишком большой запрос' };
  const title = titles[error.code] || 'Ошибка сервера';
  return ctx.html(messageHtml(ctx, title, error.message, buttonLink('/ideas', 'К ленте')), error.code);
}

// ================================== Страницы ==================================

function createRoutes(service) {
  const routes = []; // [метод, шаблон адреса, обработчик]
  const get = (pattern, handler) => routes.push(['GET', pattern, handler]);
  const post = (pattern, handler) => routes.push(['POST', pattern, handler]);

  // ------------------------------- Главная -------------------------------
  get('/', ctx => {
    const stats = service.stats();
    const popular = service.list(ctx.user, {}).slice(0, 3);

    ctx.html(pageHtml(ctx, {
      title: 'Предложения для колледжа',
      template: 'home',
      bodyClass: 'home',
      side: false,
      data: {
        ideas: stats.ideas,
        users: stats.users,
        secondHref: ctx.user ? '/new' : '/register',
        secondLabel: ctx.user ? 'Предложить идею' : 'Присоединиться',
        popular: popular.length ? render('partials/popular', { cards: popular.map(ideaCardHtml).join('') }) : '',
      },
    }));
  });

  // -------------------------------- Лента --------------------------------
  get('/ideas', ctx => {
    const filters = { q: ctx.query.q || '', cat: ctx.query.cat || '' };
    const ideas = service.list(ctx.user, { ...filters, status: ctx.query.status, sort: ctx.query.sort });

    let list;
    if (ideas.length) {
      list = feedHtml(ideas);
    } else if (filters.q || filters.cat) {
      list = emptyBlock('Ничего не найдено', 'Измените запрос или сбросьте фильтры.', buttonLink('/ideas', 'Сбросить фильтры'));
    } else {
      list = emptyBlock('Пока нет предложений', 'Станьте первым, кто предложит улучшение.', buttonLink('/new', 'Предложить идею', ' pr'));
    }

    ctx.html(pageHtml(ctx, {
      title: 'Лента идей', template: 'feed', filters,
      data: { count: ideas.length, list },
    }));
  });

  get('/mine', ctx => {
    const ideas = service.mine(requireLogin(ctx));
    const list = ideas.length
      ? feedHtml(ideas)
      : emptyBlock('У вас пока нет идей', 'Опубликуйте первое предложение.', buttonLink('/new', 'Предложить идею', ' pr'));
    ctx.html(pageHtml(ctx, { title: 'Мои предложения', template: 'mine', data: { list } }));
  });

  // ----------------------------- Страница идеи -----------------------------

  // Показывает идею с комментариями. commentText и errors нужны, чтобы после ошибки
  // в форме комментария вернуть пользователю его текст и показать сообщение.
  function showIdea(ctx, ideaId, commentText = '', errors = {}, status = 200) {
    let idea;
    try {
      idea = service.get(ctx.user, ideaId);
    } catch (error) {
      if (error instanceof HttpError && error.code === 404) {
        return ctx.html(messageHtml(ctx, 'Идея не найдена', 'Она удалена или адрес неверен.', buttonLink('/ideas', 'К ленте')), 404);
      }
      throw error;
    }

    const moderator = service.isModerator(ctx.user);
    const isAuthor = Boolean(ctx.user) && ctx.user.id === idea.authorId;
    const canEdit = isAuthor && !idea.isDeleted;
    const canModerate = moderator && !idea.isDeleted;

    const commentHtml = comment => {
      let body;
      if (!comment.deleted) {
        body = render('partials/comment-text', { text: comment.text });
      } else if (comment.text !== null) {
        // модератор видит исходный текст удалённого комментария и причину
        body = render('partials/comment-removed-moderator', { text: comment.text, reason: comment.del.reason, by: comment.del.by });
      } else {
        body = render('partials/comment-removed');
      }
      return render('partials/comment', {
        initial: initialOf(comment.author),
        author: comment.author,
        created: formatDate(comment.created),
        body,
        deleteButton: moderator && !comment.deleted ? buttonLink(`/comment/${comment.id}/delete`, 'Удалить', ' dg') : '',
      });
    };

    let commentForm = '';
    if (!idea.isDeleted) {
      commentForm = ctx.user
        ? render('partials/comment-form', { ideaId: idea.id, text: commentText, err_text: errors.err_text, err_form: errors.err_form })
        : render('partials/comment-login-hint');
    }

    ctx.html(pageHtml(ctx, {
      title: idea.title,
      template: 'idea',
      data: {
        deletedBanner: idea.isDeleted
          ? render('partials/deleted-banner', { reason: idea.del.reason, by: idea.del.by, at: formatDate(idea.del.at) })
          : '',
        category: idea.category,
        author: idea.author,
        created: formatDate(idea.created),
        title: idea.title,
        photo: idea.imageUrl ? render('partials/idea-figure', { url: idea.imageUrl, title: idea.title }) : '',
        problem: idea.problem,
        solution: idea.solution,
        actions: (canEdit ? buttonLink(`/edit/${idea.id}`, 'Редактировать') : '')
               + (canModerate ? buttonLink(`/idea/${idea.id}/delete`, 'Удалить идею', ' dg') : ''),
        commentCount: idea.comments.filter(comment => !comment.deleted).length,
        commentForm,
        comments: idea.comments.length ? idea.comments.map(commentHtml).join('') : render('partials/comments-empty'),
      },
    }), status);
  }

  get('/idea/:id', ctx => showIdea(ctx, ctx.params.id));

  post('/idea/:id/comment', ctx => {
    requireLogin(ctx);
    try {
      service.comment(ctx.user, ctx.params.id, ctx.form.text);
    } catch (error) {
      // сервис называет это поле «comment», а в форме оно называется «text»
      const { err_comment: message, ...errors } = fieldErrors(error);
      return showIdea(ctx, ctx.params.id, ctx.form.text || '', { ...errors, err_text: message }, 400);
    }
    ctx.redirect(`/idea/${ctx.params.id}`, 'Комментарий добавлен');
  });

  // Фото идеи (адрес вставляется в <img>)
  get('/idea/:id/image', ctx => ctx.sendImage(service.ideaImage(ctx.user, ctx.params.id)));

  // Голосование и смена статуса: в интерфейсе сейчас нет кнопок, но правила работают на сервере
  post('/idea/:id/vote', ctx => {
    service.vote(requireLogin(ctx), ctx.params.id);
    ctx.redirect(`/idea/${ctx.params.id}`);
  });
  post('/idea/:id/unvote', ctx => {
    service.unvote(requireLogin(ctx), ctx.params.id);
    ctx.redirect(`/idea/${ctx.params.id}`);
  });
  post('/idea/:id/status', ctx => {
    service.setStatus(requireLogin(ctx), ctx.params.id, ctx.form.to, ctx.form.note);
    ctx.redirect(`/idea/${ctx.params.id}`, 'Статус изменён');
  });

  // ------------------------- Новая идея и редактирование -------------------------

  // Форма идеи. values - то, что показать в полях; imageUrl - уже сохранённое фото (при редактировании).
  function showIdeaForm(ctx, { ideaId, values, imageUrl = null, errors = {}, status = 200 }) {
    const editing = Boolean(ideaId);
    const categoryOptions = [{ value: '', label: 'Выберите категорию' }, ...CATEGORIES.map(cat => ({ value: cat, label: cat }))]
      .map(option => ({ ...option, selected: option.value === values.category ? ' selected' : '' }));

    ctx.html(pageHtml(ctx, {
      title: editing ? 'Редактирование идеи' : 'Новая идея',
      template: 'idea-form',
      data: {
        heading: editing ? 'Редактирование идеи' : 'Новая идея',
        action: editing ? `/edit/${ideaId}` : '/new',
        title: values.title,
        problem: values.problem,
        solution: values.solution,
        categoryOptions: renderList('partials/option', categoryOptions),
        currentPhoto: imageUrl ? render('partials/photo-current', { url: imageUrl }) : '',
        submitLabel: editing ? 'Сохранить' : 'Опубликовать',
        cancelHref: editing ? `/idea/${ideaId}` : '/ideas',
        ...errors,
      },
    }), status);
  }

  const formValues = form => ({
    title: form.title || '', category: form.category || '', problem: form.problem || '', solution: form.solution || '',
  });

  get('/new', ctx => {
    requireLogin(ctx);
    showIdeaForm(ctx, { values: formValues({}) });
  });

  post('/new', ctx => {
    requireLogin(ctx);
    let ideaId;
    try {
      ideaId = service.create(ctx.user, ctx.form, uploadedFile(ctx.files.image));
    } catch (error) {
      return showIdeaForm(ctx, { values: formValues(ctx.form), errors: fieldErrors(error), status: 400 });
    }
    ctx.redirect(`/idea/${ideaId}`, 'Идея опубликована');
  });

  get('/edit/:id', ctx => {
    requireLogin(ctx);
    const idea = service.get(ctx.user, ctx.params.id);
    if (idea.authorId !== ctx.user.id || idea.isDeleted) {
      return ctx.html(messageHtml(ctx, 'Редактирование недоступно', 'Можно менять только свои идеи.', buttonLink('/ideas', 'К ленте')), 403);
    }
    showIdeaForm(ctx, { ideaId: idea.id, values: idea, imageUrl: idea.imageUrl });
  });

  post('/edit/:id', ctx => {
    requireLogin(ctx);
    let ideaId;
    try {
      ideaId = service.update(ctx.user, ctx.params.id, ctx.form, uploadedFile(ctx.files.image), ctx.form.remove_image === '1');
    } catch (error) {
      const errors = fieldErrors(error);
      const saved = service.get(ctx.user, ctx.params.id);
      return showIdeaForm(ctx, { ideaId: ctx.params.id, values: formValues(ctx.form), imageUrl: saved.imageUrl, errors, status: 400 });
    }
    ctx.redirect(`/idea/${ideaId}`, 'Изменения сохранены');
  });

  // ----------------------------- Раздел модератора -----------------------------
  get('/mod', ctx => {
    service.requireModerator(requireLogin(ctx));
    const ideas = service.modList(ctx.user);
    const users = service.users(ctx.user);

    const ideaRows = ideas.map(idea => render('partials/mod-idea-row', {
      id: idea.id,
      title: idea.title,
      author: idea.author,
      created: formatDate(idea.created),
      category: idea.category,
      oneWord: /\s/.test(idea.category.trim()) ? '' : ' one', // категория из одного слова не переносится
      deletedNote: idea.isDeleted ? render('partials/mod-deleted-note', { reason: idea.del.reason }) : '',
      actions: idea.isDeleted ? '—' : render('partials/mod-actions', { id: idea.id }),
    })).join('');

    const userRows = users.map(user => render('partials/mod-user-row', {
      name: user.name,
      login: user.login,
      role: user.role === 'moderator' ? 'Модератор' : 'Пользователь',
      state: user.blocked_at !== null
        ? render('partials/user-blocked', { reason: user.block_reason })
        : 'Активен',
      ideas: user.ideas,
      comments: user.comments,
      actions: user.id === ctx.user.id ? '—' : userActions(user),
    })).join('');

    ctx.html(pageHtml(ctx, {
      title: 'Модератору',
      template: 'mod',
      data: {
        ideasTable: ideas.length
          ? render('partials/mod-ideas-table', { rows: ideaRows })
          : emptyBlock('Предложений пока нет', 'Здесь появятся опубликованные идеи.'),
        userCount: users.length,
        userRows,
      },
    }));
  });

  // Удаление идеи или комментария: сначала страница с вопросом и причиной, затем само удаление.
  // Параметр ?from=mod возвращает модератора после удаления в его раздел.
  function showDeleteForm(ctx, { what, action, cancelHref, reason = '', errors = {}, status = 200 }) {
    ctx.html(pageHtml(ctx, {
      title: `Удалить ${what}`,
      template: 'delete',
      data: { what, action, cancelHref, reason, ...errors },
    }), status);
  }

  const fromModerator = ctx => ctx.query.from === 'mod';

  get('/idea/:id/delete', ctx => {
    service.requireModerator(requireLogin(ctx));
    const idea = service.get(ctx.user, ctx.params.id);
    showDeleteForm(ctx, {
      what: 'идею',
      action: `/idea/${idea.id}/delete${fromModerator(ctx) ? '?from=mod' : ''}`,
      cancelHref: fromModerator(ctx) ? '/mod' : `/idea/${idea.id}`,
    });
  });

  post('/idea/:id/delete', ctx => {
    service.requireModerator(requireLogin(ctx));
    try {
      service.deleteIdea(ctx.user, ctx.params.id, ctx.form.reason);
    } catch (error) {
      return showDeleteForm(ctx, {
        what: 'идею',
        action: `/idea/${ctx.params.id}/delete${fromModerator(ctx) ? '?from=mod' : ''}`,
        cancelHref: fromModerator(ctx) ? '/mod' : `/idea/${ctx.params.id}`,
        reason: ctx.form.reason || '',
        errors: fieldErrors(error),
        status: 400,
      });
    }
    ctx.redirect(fromModerator(ctx) ? '/mod' : `/idea/${ctx.params.id}`, 'Идея удалена');
  });

  get('/comment/:id/delete', ctx => {
    service.requireModerator(requireLogin(ctx));
    const comment = service.findComment(ctx.params.id);
    showDeleteForm(ctx, { what: 'комментарий', action: `/comment/${comment.id}/delete`, cancelHref: `/idea/${comment.ideaId}` });
  });

  post('/comment/:id/delete', ctx => {
    service.requireModerator(requireLogin(ctx));
    const comment = service.findComment(ctx.params.id);
    try {
      service.deleteComment(ctx.user, comment.id, ctx.form.reason);
    } catch (error) {
      return showDeleteForm(ctx, {
        what: 'комментарий',
        action: `/comment/${comment.id}/delete`,
        cancelHref: `/idea/${comment.ideaId}`,
        reason: ctx.form.reason || '',
        errors: fieldErrors(error),
        status: 400,
      });
    }
    ctx.redirect(`/idea/${comment.ideaId}`, 'Комментарий удалён');
  });

  // ------------------------ Управление аккаунтами (модератор) ------------------------

  // Кнопка-форма: действие выполняется запросом POST
  const postButton = (action, label, kind = '', field = '', value = '') => render('partials/post-button', {
    action, label, kind,
    hidden: field ? `<input type="hidden" name="${field}" value="${value}">` : '',
  });

  // Набор кнопок для строки таблицы. Права модератора и состояние аккаунта определяют, что доступно.
  function userActions(user) {
    const buttons = [];
    if (user.role === 'moderator') {
      buttons.push(postButton(`/user/${user.id}/role`, 'Снять права', '', 'role', 'user'));
    } else {
      if (user.blocked_at === null) {
        buttons.push(postButton(`/user/${user.id}/role`, 'Сделать модератором', '', 'role', 'moderator'));
        buttons.push(buttonLink(`/user/${user.id}/block`, 'Заблокировать', ' dg'));
      } else {
        buttons.push(postButton(`/user/${user.id}/unblock`, 'Разблокировать'));
      }
      buttons.push(buttonLink(`/user/${user.id}/delete`, 'Удалить', ' dg'));
    }
    return `<div class="row">${buttons.join('')}</div>`;
  }

  // Ошибка правил (400) из быстрых действий в таблице показывается сообщением на странице модератора
  function backToModWithError(ctx, error) {
    if (!(error instanceof HttpError) || error.code !== 400) throw error;
    ctx.redirect('/mod', error.message);
  }

  post('/user/:id/role', ctx => {
    requireLogin(ctx);
    try {
      service.setRole(ctx.user, ctx.params.id, ctx.form.role);
    } catch (error) {
      return backToModWithError(ctx, error);
    }
    ctx.redirect('/mod', ctx.form.role === 'moderator' ? 'Аккаунт назначен модератором' : 'Права модератора сняты');
  });

  post('/user/:id/unblock', ctx => {
    requireLogin(ctx);
    try {
      service.unblockUser(ctx.user, ctx.params.id);
    } catch (error) {
      return backToModWithError(ctx, error);
    }
    ctx.redirect('/mod', 'Аккаунт разблокирован');
  });

  // Блокировка: страница с причиной, затем само действие
  const showBlockForm = (ctx, target, reason = '', errors = {}, status = 200) =>
    ctx.html(pageHtml(ctx, {
      title: 'Блокировка аккаунта',
      template: 'user-block',
      data: { name: target.name, login: target.login, action: `/user/${target.id}/block`, reason, ...errors },
    }), status);

  get('/user/:id/block', ctx => {
    requireLogin(ctx);
    let target;
    try {
      target = service.checkAccountAction(ctx.user, ctx.params.id, 'block');
    } catch (error) {
      return backToModWithError(ctx, error);
    }
    showBlockForm(ctx, target);
  });

  post('/user/:id/block', ctx => {
    requireLogin(ctx);
    try {
      service.blockUser(ctx.user, ctx.params.id, ctx.form.reason);
    } catch (error) {
      if (error instanceof HttpError && error.code === 400 && error.field === 'reason') {
        const target = service.checkAccountAction(ctx.user, ctx.params.id, 'block');
        return showBlockForm(ctx, target, ctx.form.reason || '', fieldErrors(error), 400);
      }
      return backToModWithError(ctx, error);
    }
    ctx.redirect('/mod', 'Аккаунт заблокирован');
  });

  // Удаление аккаунта: страница подтверждения, затем само действие
  get('/user/:id/delete', ctx => {
    requireLogin(ctx);
    let target;
    try {
      target = service.checkAccountAction(ctx.user, ctx.params.id, 'delete');
    } catch (error) {
      return backToModWithError(ctx, error);
    }
    ctx.html(pageHtml(ctx, {
      title: 'Удаление аккаунта',
      template: 'user-delete',
      data: { name: target.name, login: target.login, action: `/user/${target.id}/delete` },
    }));
  });

  post('/user/:id/delete', ctx => {
    requireLogin(ctx);
    try {
      service.deleteUser(ctx.user, ctx.params.id);
    } catch (error) {
      return backToModWithError(ctx, error);
    }
    ctx.redirect('/mod', 'Аккаунт удалён');
  });

  // ------------------------------ Вход и регистрация ------------------------------
  const showLogin = (ctx, login = '', errors = {}, status = 200) =>
    ctx.html(pageHtml(ctx, { title: 'Вход', template: 'login', bodyClass: 'auth', side: false, data: { login, ...errors } }), status);

  const showRegister = (ctx, values = {}, errors = {}, status = 200) =>
    ctx.html(pageHtml(ctx, {
      title: 'Регистрация', template: 'register', bodyClass: 'auth', side: false,
      data: { login: values.login || '', email: values.email || '', name: values.name || '', ...errors },
    }), status);

  // Открывает сеанс: токен записывается в cookie, которую браузер будет присылать с каждым запросом
  function signIn(ctx, token) {
    ctx.setCookie('sid', token);
    ctx.redirect('/', `Добро пожаловать, ${service.findUser(token).name}`);
  }

  get('/login', ctx => showLogin(ctx));
  get('/register', ctx => showRegister(ctx));

  post('/login', ctx => {
    let token;
    try {
      token = service.login(ctx.form.login, ctx.form.password);
    } catch (error) {
      return showLogin(ctx, ctx.form.login || '', fieldErrors(error), 400);
    }
    signIn(ctx, token);
  });

  // Шаг 1: данные формы проверены, код отправлен на почту -> страница ввода кода
  post('/register', async ctx => {
    let email;
    try {
      email = await service.startRegistration(ctx.form);
    } catch (error) {
      return showRegister(ctx, ctx.form, fieldErrors(error), 400);
    }
    ctx.setCookie('reg_email', email);
    ctx.redirect('/register/verify', 'Код подтверждения отправлен на почту');
  });

  // Шаг 2: ввод 6-значного кода из письма
  const showVerify = (ctx, email, errors = {}, status = 200) =>
    ctx.html(pageHtml(ctx, {
      title: 'Подтверждение почты', template: 'verify', bodyClass: 'auth', side: false,
      data: { email, ...errors },
    }), status);

  get('/register/verify', ctx => {
    const email = ctx.cookies.reg_email;
    if (!email) return ctx.redirect('/register', 'Сначала заполните форму регистрации');
    showVerify(ctx, email);
  });

  post('/register/verify', ctx => {
    const email = ctx.cookies.reg_email;
    if (!email) return ctx.redirect('/register', 'Сначала заполните форму регистрации');

    let token;
    try {
      token = service.verifyRegistration(email, ctx.form.code);
    } catch (error) {
      return showVerify(ctx, email, fieldErrors(error), 400);
    }
    ctx.clearCookie('reg_email');
    signIn(ctx, token);
  });

  post('/register/resend', async ctx => {
    const email = ctx.cookies.reg_email;
    if (!email) return ctx.redirect('/register', 'Сначала заполните форму регистрации');
    try {
      await service.resendCode(email);
    } catch (error) {
      return showVerify(ctx, email, fieldErrors(error), 400);
    }
    ctx.redirect('/register/verify', 'Новый код отправлен на почту');
  });

  post('/logout', ctx => {
    service.logout(ctx.token);
    ctx.clearCookie('sid');
    ctx.redirect('/', 'Вы вышли');
  });

  // ---------------------------- Настройки аккаунта ----------------------------
  function showSettings(ctx, errors = {}, name = null, status = 200) {
    const user = ctx.user;
    ctx.html(pageHtml(ctx, {
      title: 'Настройки аккаунта',
      template: 'settings',
      data: {
        avatar: avatarHtml(user.name, user.hasAvatar, 'lg'),
        removeAvatar: user.hasAvatar ? render('partials/remove-avatar') : '',
        login: user.login,
        emailLine: user.email ? render('partials/email-line', { email: user.email }) : '',
        name: name ?? user.name,
        ...errors,
      },
    }), status);
  }

  get('/settings', ctx => {
    requireLogin(ctx);
    showSettings(ctx);
  });

  // Фото профиля показывается по адресу /avatar (только своё)
  get('/avatar', ctx => {
    requireLogin(ctx);
    const avatar = service.avatar(ctx.user);
    if (!avatar) throw new HttpError(404, 'Фото не задано');
    ctx.sendImage(avatar);
  });

  post('/settings/name', ctx => {
    requireLogin(ctx);
    try {
      service.updateName(ctx.user, ctx.form.name);
    } catch (error) {
      return showSettings(ctx, fieldErrors(error), ctx.form.name || '', 400);
    }
    ctx.redirect('/settings', 'Имя сохранено');
  });

  post('/settings/avatar', ctx => {
    requireLogin(ctx);
    try {
      service.setAvatar(ctx.user, uploadedFile(ctx.files.avatar));
    } catch (error) {
      return showSettings(ctx, fieldErrors(error), null, 400);
    }
    ctx.redirect('/settings', 'Фото обновлено');
  });

  post('/settings/avatar/delete', ctx => {
    service.removeAvatar(requireLogin(ctx));
    ctx.redirect('/settings', 'Фото удалено');
  });

  post('/settings/password', ctx => {
    requireLogin(ctx);
    try {
      if (ctx.form.password !== ctx.form.password2) throw badRequest('Пароли не совпадают', 'password2');
      service.changePassword(ctx.user, ctx.token, ctx.form.current, ctx.form.password);
    } catch (error) {
      return showSettings(ctx, fieldErrors(error), null, 400);
    }
    ctx.redirect('/settings', 'Пароль изменён');
  });

  // ------------------------------------ Сервис ------------------------------------
  get('/service', ctx => ctx.html(pageHtml(ctx, { title: 'Сервис', template: 'service' })));

  return routes;
}

module.exports = { createRoutes, errorPage };
