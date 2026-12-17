// Виды ошибок (неверный запрос, нет прав, не найдено) с понятным текстом.
'use strict';

class HttpError extends Error {
  constructor(code, message, field = null) {
    super(message);
    this.code = code;
    this.field = field;
  }
}

const badRequest = (message, field) => new HttpError(400, message, field);
const unauthorized = (message = 'Требуется вход') => new HttpError(401, message);
const forbidden = (message = 'Недостаточно прав') => new HttpError(403, message);
const notFound = () => new HttpError(404, 'Запись не найдена');

module.exports = { HttpError, badRequest, unauthorized, forbidden, notFound };