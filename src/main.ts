import 'reflect-metadata';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import fastifyStatic from '@fastify/static';
import { Logger } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { NestFastifyApplication } from '@nestjs/platform-fastify';
import { AppModule } from './app.module';
import { createHttpAdapter } from './http-adapter';

async function bootstrap(): Promise<void> {
  const app = await NestFactory.create<NestFastifyApplication>(AppModule, createHttpAdapter());
  app.enableShutdownHooks();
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
  await fastify.register(fastifyStatic, { root, wildcard: false });
  // SPA: всё, что не /api и не файл из dist, — index.html. Отдельным маршрутом,
  // а не setNotFoundHandler: обработчик 404 уже занят Nest. Маршруты /api/...
  // конкретнее, чем /*, и в роутере Fastify побеждают.
  fastify.get('/*', (request, reply) => {
    if (request.url.startsWith('/api/')) {
      return reply.code(404).send({ statusCode: 404, message: 'Not Found' });
    }
    return reply.sendFile('index.html');
  });
}

void bootstrap();
