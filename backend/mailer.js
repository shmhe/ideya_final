// Отправляет письмо с кодом подтверждения при регистрации.
'use strict';

const nodemailer = require('nodemailer');
const { SMTP } = require('./config');
const transporter = nodemailer.createTransport({
  host: SMTP.HOST,
  port: SMTP.PORT,
  secure: SMTP.SECURE,
  auth: { user: SMTP.USER, pass: SMTP.PASS },
  connectionTimeout: 15000,
});

async function sendVerificationCode(email, code) {
  await transporter.sendMail({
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
}

module.exports = { sendVerificationCode };
