// Демонстрационные данные.
// Создаются автоматически при первом запуске, если база пуста.
// Полный сброс к исходному состоянию (удаляет все записи!):  npm run seed
'use strict';

const config = require('./config');
const { openDatabase, createSchema } = require('./database');
const { hashPassword } = require('./security');

const DEMO_PASSWORD = 'Demo123!';
const DAY = 86_400_000; // миллисекунд в сутках

// Порядок важен: номер в списке = id пользователя (на него ссылаются идеи, голоса и комментарии)
const USERS = [
  ['anna', 'Анна Орлова', 'user'],                        // 1
  ['boris', 'Борис Ким', 'user'],                         // 2
  ['mod', 'Мария Соколова (модератор)', 'moderator'],     // 3
  ['clara', 'Клара Берзиня', 'user'],                     // 4
  ['st5', 'Студент Пять', 'user'],                        // 5
  ['st6', 'Студент Шесть', 'user'],                       // 6
  ['st7', 'Студент Семь', 'user'],                        // 7
  ['st8', 'Студент Восемь', 'user'],                      // 8
];
const MODERATOR_ID = 3;

// daysAgo - сколько дней назад создана идея; voters - id проголосовавших
const IDEAS = [
  { id: 1, title: 'Библиотека до 22:00 в сессию', category: 'Учёба', status: 'Реализовано', authorId: 1, daysAgo: 40,
    voters: [2, 4, 5, 6, 7, 8],
    problem: 'В сессию библиотека закрывается в 18:00, а готовиться удобнее вечером после занятий.',
    solution: 'Продлить работу читального зала до 22:00 на время зимней и летней сессий.' },
  { id: 2, title: 'Розетки в аудиториях', category: 'Инфраструктура', status: 'Принято', authorId: 1, daysAgo: 25,
    voters: [2, 4, 5, 6],
    problem: 'В поточных аудиториях почти нет розеток, ноутбуки садятся к середине дня.',
    solution: 'Добавить удлинители с розетками вдоль рядов в трёх самых загруженных аудиториях.' },
  { id: 3, title: 'Вегетарианское меню в столовой', category: 'Питание', status: 'На рассмотрении', authorId: 4, daysAgo: 12,
    voters: [1, 2, 5],
    problem: 'Вегетарианцам в столовой приходится выбирать только гарниры и салаты.',
    solution: 'Добавить два вегетарианских горячих блюда в ежедневное меню.' },
  { id: 4, title: 'Единое расписание в мобильном приложении', category: 'Цифровые сервисы', status: 'Отклонено', authorId: 2, daysAgo: 30,
    voters: [1, 4],
    problem: 'Расписание лежит в нескольких файлах и часто устаревает.',
    solution: 'Сделать мобильное приложение с актуальным расписанием и уведомлениями.' },
  { id: 5, title: 'Стойки для велосипедов у корпуса', category: 'Инфраструктура', status: 'Новое', authorId: 1, daysAgo: 3,
    voters: [2, 5],
    problem: 'Велосипеды приходится пристёгивать к ограде и деревьям, места не хватает.',
    solution: 'Установить крытую стоянку на десять велосипедов у главного входа.' },
  { id: 6, title: 'Кинопоказы по пятницам в общежитии', category: 'Общежитие', status: 'Новое', authorId: 4, daysAgo: 2,
    voters: [],
    problem: 'По вечерам пятницы в общежитии нечем заняться, студенты расходятся по домам.',
    solution: 'Организовать в холле общежития показ фильмов раз в неделю.' },
  { id: 7, title: 'Фестиваль студенческих проектов', category: 'Мероприятия', status: 'Новое', authorId: 2, daysAgo: 5,
    voters: [1, 4, 5, 6, 7],
    problem: 'Лучшие учебные проекты видят только преподаватели своей кафедры.',
    solution: 'Раз в семестр проводить открытый день проектов с голосованием зрителей.' },
  { id: 8, title: 'Реклама сторонних сервисов в чате', category: 'Цифровые сервисы', status: 'Новое', authorId: 8, daysAgo: 6,
    voters: [],
    problem: 'Спам, не относящийся к улучшению колледжа.',
    solution: 'Спам, не относящийся к улучшению колледжа.' },
];

// Идея 8 помечена как удалённая модератором (видна только ему)
const DELETED_IDEA = { id: 8, reason: 'Спам и реклама, не относится к улучшению колледжа', daysAgo: 5 };

// [идея, из статуса, в статус, дней назад, пояснение модератора]
const STATUS_HISTORY = [
  [1, 'Новое', 'На рассмотрении', 38, 'Передано в учебный отдел для оценки нагрузки на персонал.'],
  [1, 'На рассмотрении', 'Принято', 30, 'График согласован, нагрузка на сотрудников допустима.'],
  [1, 'Принято', 'Реализовано', 10, 'Продлённый график действует с начала сессии.'],
  [2, 'Новое', 'На рассмотрении', 20, 'Запрошена смета у хозяйственной службы.'],
  [2, 'На рассмотрении', 'Принято', 14, 'Закупка удлинителей включена в план на семестр.'],
  [3, 'Новое', 'На рассмотрении', 8, 'Обсуждаем возможности с поставщиком столовой.'],
  [4, 'Новое', 'На рассмотрении', 27, 'Проверяем, нет ли готового решения у учебного отдела.'],
  [4, 'На рассмотрении', 'Отклонено', 22,
    'Расписание уже доступно в официальном приложении колледжа, дублирование нецелесообразно.'],
];

// [идея, автор, дней назад, текст]; комментарий 5 помечен как удалённый (оскорбление)
const COMMENTS = [
  [1, 2, 35, 'Очень ждал этого! Теперь можно спокойно готовиться после пар.'],
  [1, 4, 34, 'Поддерживаю, особенно для заочников.'],
  [3, 1, 7, 'Добавьте, пожалуйста, хотя бы одно блюдо без молочных продуктов.'],
  [7, 5, 4, 'Отличная идея, можно добавить номинацию «Лучший прототип».'],
  [7, 8, 4, 'Это глупая затея, организаторы бездари.'],
];
const DELETED_COMMENT = { id: 5, reason: 'Оскорбительная лексика', daysAgo: 3 };

// Удаляет все таблицы и создаёт демонстрационные данные заново
function seedDemo(db) {
  const nowMs = Date.now();
  const ago = days => nowMs - days * DAY;

  db.exec('PRAGMA foreign_keys = OFF');
  for (const table of ['status_history', 'comments', 'votes', 'ideas', 'sessions', 'users']) {
    db.exec(`DROP TABLE IF EXISTS ${table}`);
  }
  db.exec('PRAGMA foreign_keys = ON');
  createSchema(db);

  const insert = (sql, ...args) => db.prepare(sql).run(...args);

  db.exec('BEGIN');
  USERS.forEach(([login, name, role], index) => {
    insert('INSERT INTO users(id, login, name, role, pass_hash) VALUES(?, ?, ?, ?, ?)',
      index + 1, login, name, role, hashPassword(DEMO_PASSWORD));
  });

  for (const idea of IDEAS) {
    insert(`INSERT INTO ideas(id, author_id, title, problem, solution, category, status, created_at)
            VALUES(?, ?, ?, ?, ?, ?, ?, ?)`,
      idea.id, idea.authorId, idea.title, idea.problem, idea.solution, idea.category, idea.status, ago(idea.daysAgo));
    for (const userId of idea.voters) insert('INSERT INTO votes(user_id, idea_id) VALUES(?, ?)', userId, idea.id);
  }
  insert('UPDATE ideas SET del_reason = ?, del_by = ?, del_at = ? WHERE id = ?',
    DELETED_IDEA.reason, MODERATOR_ID, ago(DELETED_IDEA.daysAgo), DELETED_IDEA.id);

  for (const [ideaId, from, to, days, note] of STATUS_HISTORY) {
    insert('INSERT INTO status_history(idea_id, from_status, to_status, note, mod_id, at) VALUES(?, ?, ?, ?, ?, ?)',
      ideaId, from, to, note, MODERATOR_ID, ago(days));
  }

  for (const [ideaId, userId, days, text] of COMMENTS) {
    insert('INSERT INTO comments(idea_id, user_id, text, created_at) VALUES(?, ?, ?, ?)', ideaId, userId, text, ago(days));
  }
  insert('UPDATE comments SET del_reason = ?, del_by = ?, del_at = ? WHERE id = ?',
    DELETED_COMMENT.reason, MODERATOR_ID, ago(DELETED_COMMENT.daysAgo), DELETED_COMMENT.id);
  db.exec('COMMIT');
}

// Запуск напрямую (npm run seed): пересоздаёт демо-данные в файле базы
if (require.main === module) {
  const db = openDatabase(config.dbFile());
  seedDemo(db);
  console.log(`Демо-данные восстановлены. Аккаунты: anna, boris, mod, clara; пароль: ${DEMO_PASSWORD}`);
}

module.exports = { seedDemo };
