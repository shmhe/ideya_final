// Простой шаблонизатор: подставляет данные в HTML-файлы из папки frontend/templates.
//
//   {{имя}}    - значение, безопасно экранированное (символы < > & " ' заменяются);
//                так пользовательский текст не сможет вставить на страницу чужой код.
//   {{{имя}}}  - готовый HTML без экранирования (только для кусков, которые собрал сам сервер).
//
// Шаблоны читаются с диска при каждом показе страницы, поэтому правки в .html видны сразу
// после обновления страницы, без перезапуска сервера.
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const config = require('./config');

const HTML_ESCAPES = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };

function escapeHtml(value) {
  return String(value ?? '').replace(/[&<>"']/g, char => HTML_ESCAPES[char]);
}

// Находит {{{имя}}} или {{имя}}
const PLACEHOLDER = /\{\{\{\s*(\w+)\s*\}\}\}|\{\{\s*(\w+)\s*\}\}/g;

// Подставляет данные в шаблон. name - путь внутри frontend/templates без расширения, например 'pages/home'.
function render(name, data = {}) {
  const source = fs.readFileSync(path.join(config.TEMPLATES_DIR, `${name}.html`), 'utf8');
  return source.replace(PLACEHOLDER, (match, rawName, escapedName) =>
    rawName ? String(data[rawName] ?? '') : escapeHtml(data[escapedName]));
}

// Показывает один шаблон для каждого элемента списка и склеивает результат
function renderList(name, items) {
  return items.map(item => render(name, item)).join('');
}

// Дата и время по-русски, например «3 дек. 2026 г., 14:05»
function formatDate(timestamp) {
  return new Date(timestamp).toLocaleString('ru-RU', {
    dateStyle: 'medium',
    timeStyle: 'short',
    timeZone: config.TIMEZONE,
  });
}

module.exports = { escapeHtml, render, renderList, formatDate };
