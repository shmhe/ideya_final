// Проверяет данные от пользователя: длину текста, формат и тип картинок.
'use strict';

const { badRequest } = require('./errors');

const CATEGORIES = ['Учёба', 'Инфраструктура', 'Питание', 'Общежитие', 'Мероприятия', 'Цифровые сервисы'];

const STATUSES = ['Новое', 'На рассмотрении', 'Принято', 'Отклонено', 'Реализовано'];

const TRANSITIONS = {
  'Новое': ['На рассмотрении'],
  'На рассмотрении': ['Принято', 'Отклонено'],
  'Принято': ['Реализовано', 'Отклонено'],
  'Отклонено': [],
  'Реализовано': [],
};

const LIMITS = {
  title: [3, 100],
  problem: [10, 1000],
  solution: [10, 1000],
  comment: [1, 500],
  note: [1, 500],
  reason: [1, 500],
};

const LOGIN_PATTERN = /^[a-z0-9_.-]{3,30}$/;
const EMAIL_PATTERN = /^[a-z0-9][a-z0-9._%+-]*@(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,24}$/;

const AVATAR_MAX_BYTES = 1024 * 1024;
const IDEA_IMAGE_MAX_BYTES = 3 * 1024 * 1024;

function toStr(value) {
  return value === null || value === undefined ? '' : String(value);
}

function charCount(text) {
  return [...text].length;
}

function cleanText(value, key, label) {
  const text = toStr(value).trim();
  const [min, max] = LIMITS[key];
  const length = charCount(text);

  if (length === 0) throw badRequest(`${label}: поле обязательно`, key);
  if (length < min) throw badRequest(`${label}: слишком коротко (минимум ${min})`, key);
  if (length > max) throw badRequest(`${label}: не более ${max} символов`, key);
  return text;
}

function cleanName(value) {
  const name = toStr(value).trim();
  const length = charCount(name);
  if (length < 2 || length > 40) throw badRequest('Имя: от 2 до 40 символов', 'name');
  return name;
}

function cleanNewPassword(value, label = 'Пароль') {
  const password = toStr(value);
  const length = charCount(password);
  if (length < 6 || length > 72) throw badRequest(`${label}: от 6 до 72 символов`, 'password');
  return password;
}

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

function detectImageType(bytes) {
  if (bytes.length >= 4 && bytes.subarray(0, 4).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47]))) return 'png';
  if (bytes.length >= 3 && bytes.subarray(0, 3).equals(Buffer.from([0xff, 0xd8, 0xff]))) return 'jpeg';
  if (bytes.length >= 12 && bytes.subarray(0, 4).toString('latin1') === 'RIFF'
      && bytes.subarray(8, 12).toString('latin1') === 'WEBP') return 'webp';
  return null;
}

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
