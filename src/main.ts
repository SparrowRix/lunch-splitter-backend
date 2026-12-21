import 'reflect-metadata';
import { existsSync, statSync } from 'node:fs';
import { relative, resolve, sep } from 'node:path';
import fastifyStatic from '@fastify/static';
import { Logger } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { NestFastifyApplication } from '@nestjs/platform-fastify';
import { EventLog, RecordingLogger } from './admin';
import { AppModule } from './app.module';
import { createHttpAdapter } from './http-adapter';

async function bootstrap(): Promise<void> {
  const app = await NestFactory.create<NestFastifyApplication>(AppModule, createHttpAdapter(), { bufferLogs: true });
  // Предупреждения и ошибки — ещё и в журнал «Admin panel».
  const events = app.get(EventLog);
  app.useLogger(new RecordingLogger(events));
  app.enableShutdownHooks();
  void events.record('INFO', 'app', 'Ilova ishga tushdi');
  enableCors(app);
  await serveMiniApp(app);
  await app.listen(Number(process.env.PORT ?? 3000), '0.0.0.0');
}

/**
 * Mini App (репозиторий lunch-splitter-frontend) может жить на своём адресе —
 * тогда браузер ходит в /api с другого origin, и его нужно разрешить.
 * CORS_ORIGINS — адреса через запятую, например https://sparrowrix.github.io.
 * Авторизация идёт заголовком Authorization (initData), не cookie.
 */
function enableCors(app: NestFastifyApplication): void {
  const origins = (process.env.CORS_ORIGINS ?? '')
    .split(',')
    .map((origin) => origin.trim())
    .filter(Boolean);
  if (origins.length === 0) return;
  app.enableCors({
    origin: origins,
    methods: ['GET', 'POST', 'PUT', 'DELETE'],
    allowedHeaders: ['Authorization', 'Content-Type'],
    maxAge: 86_400,
  });
  new Logger('Bootstrap').log(`CORS разрешён для: ${origins.join(', ')}`);
}

/**
 * Если задан WEBAPP_DIST (папка dist собранного lunch-splitter-frontend), Mini App
 * отдаётся с того же адреса, что и API: одного HTTPS-адреса хватает и для
 * Telegram, и для /api, CORS не нужен.
 */
async function serveMiniApp(app: NestFastifyApplication): Promise<void> {
  if (!process.env.WEBAPP_DIST) return;
  const root = resolve(process.env.WEBAPP_DIST);
  if (!existsSync(resolve(root, 'index.html'))) {
    new Logger('Bootstrap').warn(`WEBAPP_DIST=${root}: index.html не найден, Mini App не раздаётся`);
    return;
  }

  const fastify = app.getHttpAdapter().getInstance();
  await fastify.register(fastifyStatic, {
    root,
    wildcard: false,
    cacheControl: false,
    // index.html не кэшировать: WebView Telegram на Android иначе держит старую
    // страницу со ссылками на ассеты прошлой сборки, и Mini App открывается пустым.
    // Ассеты с хэшем в имени не меняются — их можно кэшировать надолго.
    setHeaders: (res, filePath) => {
      res.header(
        'Cache-Control',
        filePath.endsWith('.html') ? 'no-store, must-revalidate' : 'public, max-age=31536000, immutable',
      );
    },
  });
  // SPA: всё, что не /api и не файл из dist, — index.html. Отдельным маршрутом,
  // а не setNotFoundHandler: обработчик 404 уже занят Nest. Маршруты /api/...
  // конкретнее, чем /*, и в роутере Fastify побеждают.
  const notFound = { statusCode: 404, message: 'Not Found' };
  fastify.get('/*', (request, reply) => {
    let path: string;
    try {
      path = decodeURIComponent(request.url.split('?')[0]);
    } catch {
      return reply.code(400).send({ statusCode: 400, message: 'Bad Request' });
    }
    if (path.startsWith('/api/')) return reply.code(404).send(notFound);

    // wildcard: false знает только файлы, что были в dist при запуске. После
    // пересборки фронтенда у ассетов новые имена — отдаём их отсюда, без перезапуска.
    const file = resolve(root, `.${path}`);
    if (file.startsWith(root + sep) && existsSync(file) && statSync(file).isFile()) {
      return reply.sendFile(relative(root, file).split(sep).join('/'));
    }
    // Нет такого файла — 404, а не index.html: иначе браузер получает HTML вместо
    // JS и Mini App открывается пустым экраном.
    if (/\.[a-z0-9]+$/i.test(path)) return reply.code(404).send(notFound);
    return reply.sendFile('index.html');
  });
}

void bootstrap();
