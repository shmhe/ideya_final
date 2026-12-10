// Проверка почты без сайта.  Запуск:  node --env-file=.env test-mail.js адрес@почта.ру
'use strict';
const nodemailer = require('nodemailer');
const { SMTP } = require('./backend/config');

const to = process.argv[2];
if (!to) { console.error('Укажите адрес: node --env-file=.env test-mail.js you@gmail.com'); process.exit(1); }

const t = nodemailer.createTransport({
  host: SMTP.HOST, port: SMTP.PORT, secure: SMTP.SECURE,
  auth: { user: SMTP.USER, pass: SMTP.PASS },
  logger: true, debug: true,           // полный SMTP-диалог в консоль
});

t.sendMail({
  from: { name: SMTP.FROM_NAME, address: SMTP.USER },
  to,
  subject: 'Тест почты — Есть идея',
  text: 'Тестовое письмо. Код: 123456',
}).then(info => {
  console.log('\nOK. accepted:', info.accepted, 'rejected:', info.rejected);
  console.log('Ответ:', info.response);
}).catch(e => {
  console.error('\nОШИБКА:', e.code, e.responseCode, e.message);
});
