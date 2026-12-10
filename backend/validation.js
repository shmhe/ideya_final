// Справочники и проверка данных, которые присылает пользователь.
// Пользователю доверять нельзя: всё проверяется на сервере.
'use strict';

const { badRequest } = require('./errors');

// Категории идей
const CATEGORIES = ['Учёба', 'Инфраструктура', 'Питание', 'Общежитие', 'Мероприятия', 'Цифровые сервисы'];

// Возможные статусы идеи
const STATUSES = ['Новое', 'На рассмотрении', 'Принято', 'Отклонено', 'Реализовано'];

// Допустимые переходы между статусами: из какого статуса в какие можно перейти.
// Например, из «Новое» можно только в «На рассмотрении», а из «Отклонено» - никуда.
const TRANSITIONS = {
  'Новое': ['На рассмотрении'],
  'На рассмотрении': ['Принято', 'Отклонено'],
  'Принято': ['Реализовано', 'Отклонено'],
  'Отклонено': [],
  'Реализовано': [],
};

// Допустимая длина текстовых полей: [минимум, максимум] символов
const LIMITS = {
  title: [3, 100],
  problem: [10, 1000],
  solution: [10, 1000],
  comment: [1, 500],
  note: [1, 500],
  reason: [1, 500],
};

// Шаблоны для проверки логина и почты
const LOGIN_PATTERN = /^[a-z0-9_.-]{3,30}$/;
const EMAIL_PATTERN = /^[a-z0-9][a-z0-9._%+-]*@(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,24}$/;

// Максимальный размер загружаемых фото (в байтах)
const AVATAR_MAX_BYTES = 1024 * 1024;       // фото профиля: 1 МБ
const IDEA_IMAGE_MAX_BYTES = 3 * 1024 * 1024; // фото к идее: 3 МБ

// Значение в строку. Пустое значение (null/undefined) становится пустой строкой.
function toStr(value) {
  return value === null || value === undefined ? '' : String(value);
}

// Длина строки в символах (эмодзи считается за один символ, а не за два)
function charCount(text) {
  return [...text].length;
}

// Проверяет текстовое поле: убирает пробелы по краям и сверяет длину с таблицей LIMITS.
//   key   - ключ в LIMITS (например, 'title');
//   label - как поле называется в тексте ошибки (например, 'Заголовок').
function cleanText(value, key, label) {
  const text = toStr(value).trim();
  const [min, max] = LIMITS[key];
  const length = charCount(text);

  if (length === 0) throw badRequest(`${label}: поле обязательно`, key);
  if (length < min) throw badRequest(`${label}: слишком коротко (минимум ${min})`, key);
  if (length > max) throw badRequest(`${label}: не более ${max} символов`, key);
  return text;
}

// Имя пользователя: от 2 до 40 символов
function cleanName(value) {
  const name = toStr(value).trim();
  const length = charCount(name);
  if (length < 2 || length > 40) throw badRequest('Имя: от 2 до 40 символов', 'name');
  return name;
}

// Новый пароль: от 6 до 72 символов
function cleanNewPassword(value, label = 'Пароль') {
  const password = toStr(value);
  const length = charCount(password);
  if (length < 6 || length > 72) throw badRequest(`${label}: от 6 до 72 символов`, 'password');
  return password;
}

// Поля идеи: заголовок, описание проблемы, решение, категория
function cleanIdeaFields(data) {
  const idea = {
    title: cleanText(data.title, 'title', 'Заголовок'),
    problem: cleanText(data.problem, 'problem', 'Описание проблемы'),
    solution: cleanText(data.solution, 'solution', 'Предлагаемое решение'),
    category: data.category,
  };
  if (!CATEGORIES.includes(idea.category)) throw badRequest('Выберите категорию из списка', 'category');
  return idea;
}

// ------------------------------- Изображения -------------------------------

// У каждого формата картинки в начале файла стоит «подпись». По ней мы узнаём настоящий тип файла
// и отсекаем то, что только притворяется картинкой (например, переименованный .exe).
function detectImageType(bytes) {
  if (bytes.length >= 4 && bytes.subarray(0, 4).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47]))) return 'png';
  if (bytes.length >= 3 && bytes.subarray(0, 3).equals(Buffer.from([0xff, 0xd8, 0xff]))) return 'jpeg';
  if (bytes.length >= 12 && bytes.subarray(0, 4).toString('latin1') === 'RIFF'
      && bytes.subarray(8, 12).toString('latin1') === 'WEBP') return 'webp';
  return null;
}

// Проверяет загруженный файл ({ data: Buffer }) и превращает его в строку data URL для хранения в базе
function imageToDataUrl(file, maxBytes, field) {
  if (!file || file.data.length === 0) throw badRequest('Выберите изображение', field);
  if (file.data.length > maxBytes) {
    throw badRequest(`Изображение слишком большое (не более ${maxBytes / 1024 / 1024} МБ)`, field);
  }
  const type = detectImageType(file.data);
  if (!type) throw badRequest('Допустимы изображения PNG, JPEG и WebP', field);
  return `data:image/${type};base64,${file.data.toString('base64')}`;
}

module.exports = {
  CATEGORIES, STATUSES, TRANSITIONS, LOGIN_PATTERN, EMAIL_PATTERN,
  AVATAR_MAX_BYTES, IDEA_IMAGE_MAX_BYTES,
  toStr, charCount, cleanText, cleanName, cleanNewPassword, cleanIdeaFields, imageToDataUrl,
};
