import { FastifyAdapter } from '@nestjs/platform-fastify';

/**
 * Fastify по умолчанию принимает тело до 1 МБ; фото чека в base64 (до 5 МБ
 * картинки ≈ 6.7 МБ текста) в это не помещается.
 */
export const BODY_LIMIT_BYTES = 8 * 1024 * 1024;

export function createHttpAdapter(): FastifyAdapter {
  return new FastifyAdapter({ bodyLimit: BODY_LIMIT_BYTES });
}
