import 'reflect-metadata';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import fastifyStatic from '@fastify/static';
import { NestFactory } from '@nestjs/core';
import { NestFastifyApplication } from '@nestjs/platform-fastify';
import { AppModule } from './app.module';
import { createHttpAdapter } from './http-adapter';

async function bootstrap(): Promise<void> {
  const app = await NestFactory.create<NestFastifyApplication>(AppModule, createHttpAdapter());
  app.enableShutdownHooks();
  await serveMiniApp(app);
  await app.listen(Number(process.env.PORT ?? 3000), '0.0.0.0');
}

/**
 * Отдаёт собранный Mini App (webapp/dist) с того же адреса, что и API: одному
 * HTTPS-адресу (туннель/домен) достаточно и для Telegram, и для /api.
 */
async function serveMiniApp(app: NestFastifyApplication): Promise<void> {
  const root = resolve(process.env.WEBAPP_DIST ?? resolve(__dirname, '../../webapp/dist'));
  if (!existsSync(resolve(root, 'index.html'))) return;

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
