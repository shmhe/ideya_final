'use strict';

const nodemailer = require('nodemailer');
const { SMTP } = require('./config');

let transporter = null;

// Транспорт создаётся при первой отправке, чтобы сервер стартовал и без настроек почты
function getTransporter() {
  if (!SMTP.USER || !SMTP.PASS) {
    throw new Error('Не заданы SMTP_USER и SMTP_PASS в файле .env');
  }
  if (!transporter) {
    transporter = nodemailer.createTransport({
      host: SMTP.HOST,           // smtp.yandex.ru
      port: SMTP.PORT,           // 465 (SSL) или 587 (STARTTLS)
      secure: SMTP.SECURE,
      auth: { user: SMTP.USER, pass: SMTP.PASS }, // пароль ПРИЛОЖЕНИЯ, не пароль от аккаунта
      connectionTimeout: 15000,
      greetingTimeout: 15000,
      socketTimeout: 20000,
    });
  }
  return transporter;
}

async function sendVerificationCode(email, code) {
  try {
    const info = await getTransporter().sendMail({
      from: { name: SMTP.FROM_NAME, address: SMTP.USER },
      to: email,
      subject: 'Код подтверждения регистрации — Есть идея',
      text: `Ваш код подтверждения: ${code}\nКод действует 10 минут. Никому его не сообщайте.`,
      html: `
        <div style="font-family: Arial, sans-serif; padding: 20px;">
          <h2>Подтверждение регистрации</h2>
          <p>Ваш код для входа на сайт <b>«Есть идея»</b>:</p>
          <p style="font-size: 28px; font-weight: bold; letter-spacing: 4px; color: #2b59c3;">${code}</p>
          <p style="color: #666; font-size: 12px;">Код действует 10 минут. Никому его не сообщайте.</p>
        </div>
      `,
    });
    console.log(`[mailer] Яндекс принял письмо для ${email}`);
    console.log('[mailer] accepted:', info.accepted, 'rejected:', info.rejected);
    console.log('[mailer] ответ сервера:', info.response);
  } catch (err) {
    console.error('[mailer] Ошибка отправки через Яндекс:', err.code || '', err.responseCode || '', err.message);
    throw err;
  }
}

module.exports = { sendVerificationCode };
