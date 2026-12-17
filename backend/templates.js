// Подставляет данные в HTML-шаблоны и защищает от вставки чужого кода.
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const config = require('./config');

const HTML_ESCAPES = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };

function escapeHtml(value) {
  return String(value ?? '').replace(/[&<>"']/g, char => HTML_ESCAPES[char]);
}

const PLACEHOLDER = /\{\{\{\s*(\w+)\s*\}\}\}|\{\{\s*(\w+)\s*\}\}/g;

function render(name, data = {}) {
  const source = fs.readFileSync(path.join(config.TEMPLATES_DIR, `${name}.html`), 'utf8')
    .replace(/^<!--.*?-->\n/, '');
  return source.replace(PLACEHOLDER, (match, rawName, escapedName) =>
    rawName ? String(data[rawName] ?? '') : escapeHtml(data[escapedName]));
}

function renderList(name, items) {
  return items.map(item => render(name, item)).join('');
}

function formatDate(timestamp) {
  return new Date(timestamp).toLocaleString('ru-RU', {
    dateStyle: 'medium',
    timeStyle: 'short',
    timeZone: config.TIMEZONE,
  });
}

module.exports = { escapeHtml, render, renderList, formatDate };
