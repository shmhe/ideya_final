// Запускает сервер: принимает запросы из браузера и отдаёт ответы. Это «вход» в программу.
'use strict';

const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');

const config = require('./config');
const { openDatabase, createSchema } = require('./database');
const { HttpError } = require('./errors');
const { createRoutes, errorPage } = require('./pages');
const { seedDemo } = require('./seed');
const { Service, imageEtag } = require('./service');

const MAX_BODY_BYTES = 4.5 * 1024 * 1024;

const MIME_TYPES = {
  '.css': 'text/css; charset=utf-8',
  '.png': 'image/png',
};
const STATIC_FOLDERS = ['css', 'img'];

const SECURITY_HEADERS = {
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'same-origin',
  'Content-Security-Policy':
    "default-src 'self'; img-src 'self' data:; style-src 'self'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'",
};

function parseCookies(header) {
  const cookies = Object.create(null);
  for (const part of String(header || '').split(';')) {
    const separator = part.indexOf('=');
    if (separator === -1) continue;
    const name = part.slice(0, separator).trim();
    const value = part.slice(separator + 1).trim();
    try {
      cookies[name] = decodeURIComponent(value);
    } catch {
      cookies[name] = value;
    }
  }
  return cookies;
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    const declared = Number(req.headers['content-length'] || 0);
    if (declared > MAX_BODY_BYTES) return reject(new HttpError(413, 'Слишком большой запрос (фото не больше 3 МБ)'));

    const chunks = [];
    let size = 0;
    req.on('data', chunk => {
      size += chunk.length;
      if (size > MAX_BODY_BYTES) {
        reject(new HttpError(413, 'Слишком большой запрос (фото не больше 3 МБ)'));
        req.resume();
        chunks.length = 0;
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

function parseMultipart(body, boundary) {
  const fields = Object.create(null);
  const files = Object.create(null);
  const delimiter = Buffer.from(`--${boundary}`);

  let position = body.indexOf(delimiter);
  while (position !== -1) {
    position += delimiter.length;
    if (body.subarray(position, position + 2).toString() === '--') break;
    position += 2;

    const headersEnd = body.indexOf('\r\n\r\n', position);
    if (headersEnd === -1) break;
    const headers = body.subarray(position, headersEnd).toString('utf8');

    const dataStart = headersEnd + 4;
    const nextDelimiter = body.indexOf(delimiter, dataStart);
    if (nextDelimiter === -1) break;
    const data = body.subarray(dataStart, nextDelimiter - 2);

    const name = /name="([^"]*)"/i.exec(headers);
    const filename = /filename="([^"]*)"/i.exec(headers);
    if (name) {
      if (filename) files[name[1]] = { filename: filename[1], data };
      else fields[name[1]] = data.toString('utf8');
    }
    position = nextDelimiter;
  }
  return { fields, files };
}

class Context {
  constructor(req, res, url, method) {
    this.req = req;
    this.res = res;
    this.method = method;
    this.path = url.pathname;
    this.query = Object.fromEntries(url.searchParams);
    this.params = {};
    this.form = Object.create(null);
    this.files = Object.create(null);
    this.cookies = parseCookies(req.headers.cookie);
    this.token = this.cookies.sid || null;
    this.user = null;
    this.cookiesToSet = [];
  }

  setCookie(name, value) {
    this.cookiesToSet.push(`${name}=${encodeURIComponent(value)}; Path=/; HttpOnly; SameSite=Lax`);
  }

  clearCookie(name) {
    this.cookiesToSet.push(`${name}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0`);
  }

  send(status, headers, body) {
    const allHeaders = { ...SECURITY_HEADERS, ...headers };
    if (this.cookiesToSet.length) allHeaders['Set-Cookie'] = this.cookiesToSet;
    this.res.writeHead(status, allHeaders);
    this.res.end(body);
  }

  html(body, status = 200) {
    this.send(status, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' }, body);
  }

  redirect(location, flash) {
    if (flash) this.setCookie('flash', flash);
    this.send(303, { Location: location, 'Cache-Control': 'no-store' });
  }

  sendImage(dataUrl) {
    const match = /^data:(image\/[a-z]+);base64,(.*)$/s.exec(dataUrl);
    if (!match) throw new HttpError(404, 'Изображение не найдено');

    const etag = imageEtag(dataUrl);
    const headers = { ETag: etag, 'Cache-Control': 'no-cache' };
    if (this.req.headers['if-none-match'] === etag) return this.send(304, headers);
    this.send(200, { ...headers, 'Content-Type': match[1] }, Buffer.from(match[2], 'base64'));
  }
}

function serveStatic(pathname, res) {
  let relative;
  try {
    relative = decodeURIComponent(pathname).replace(/^\/+/, '');
  } catch {
    return false;
  }
  if (!STATIC_FOLDERS.includes(relative.split('/')[0])) return false;

  const file = path.resolve(config.FRONTEND_DIR, relative);
  const allowed = STATIC_FOLDERS.some(folder => file.startsWith(path.join(config.FRONTEND_DIR, folder) + path.sep));
  const type = MIME_TYPES[path.extname(file)];

  if (!allowed || !type || !fs.existsSync(file) || !fs.statSync(file).isFile()) {
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8', ...SECURITY_HEADERS });
    res.end('Не найдено');
    return true;
  }
  res.writeHead(200, { 'Content-Type': type, 'Cache-Control': 'no-cache', ...SECURITY_HEADERS });
  fs.createReadStream(file).pipe(res);
  return true;
}

function compileRoutes(routes) {
  return routes.map(([method, pattern, handler]) => ({
    method,
    handler,
    regex: new RegExp(`^${pattern.replace(/:(\w+)/g, '(?<$1>\\d+)')}$`),
  }));
}

function createApp({ dbFile = config.dbFile(), checkEmailDomain } = {}) {
  const db = openDatabase(dbFile);
  createSchema(db);
  seedDemo(db);

  const service = new Service(db, checkEmailDomain);
  const routes = compileRoutes(createRoutes(service));

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);
    const method = req.method === 'HEAD' ? 'GET' : (req.method || 'GET');

    if (method === 'GET' && serveStatic(url.pathname, res)) return;

    const ctx = new Context(req, res, url, method);
    if (ctx.cookies.flash) {
      ctx.flash = ctx.cookies.flash;
      ctx.clearCookie('flash');
    }

    try {
      if (req.method === 'POST') {
        const raw = await readBody(req);
        const contentType = String(req.headers['content-type'] || '');
        const boundary = /boundary=(?:"([^"]+)"|([^;]+))/i.exec(contentType);

        if (boundary) {
          const parsed = parseMultipart(raw, boundary[1] || boundary[2].trim());
          ctx.form = parsed.fields;
          ctx.files = parsed.files;
        } else {
          ctx.form = Object.fromEntries(new URLSearchParams(raw.toString('utf8')));
        }
      }

      ctx.user = service.findUser(ctx.token);

      let pathMatched = false;
      let matched = null;
      for (const route of routes) {
        const m = route.regex.exec(ctx.path);
        if (!m) continue;
        pathMatched = true;
        if (route.method === method) {
          matched = route;
          ctx.params = m.groups || {};
          break;
        }
      }

      if (!matched) {
        throw new HttpError(pathMatched ? 405 : 404, pathMatched ? 'Метод не поддерживается' : 'Страница не найдена');
      }

      await matched.handler(ctx);
    } catch (err) {
      return errorPage(ctx, err);
    }
  });

  server.db = db;
  return server;
}

if (require.main === module) {
  const server = createApp();
  server.listen(config.PORT, config.HOST, () => {
    const shownHost = config.HOST === '0.0.0.0' ? 'localhost' : config.HOST;
    console.log('Сайт запущен: http://' + shownHost + ':' + config.PORT);
  });
}

module.exports = { createApp };
