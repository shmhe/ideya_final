// Ошибки, которые сервер превращает в понятное пользователю сообщение.
'use strict';

class HttpError extends Error {
  // code    - код ответа: 400 неверные данные, 401 нужно войти, 403 нет прав, 404 не найдено, 409 конфликт
  // message - текст, который увидит пользователь
  // field   - имя поля формы, к которому относится ошибка (чтобы показать текст рядом с ним)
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
