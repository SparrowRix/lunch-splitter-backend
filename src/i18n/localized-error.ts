import { ArgumentsHost, Catch, HttpException } from '@nestjs/common';
import { BaseExceptionFilter } from '@nestjs/core';
import { DEFAULT_LANG, Lang } from './lang';
import { ERROR_CODES, ErrorCode, ErrorParams, errorText } from './texts';

/** Тело ошибки API, которую видит пользователь Mini App: код + текст по умолчанию (узбекский). */
export interface LocalizedErrorBody {
  code: ErrorCode;
  params?: ErrorParams;
  message: string;
}

/**
 * Тело для исключения Nest: `throw new NotFoundException(localizedError('BILL_NOT_FOUND'))`.
 * Язык на месте броска неизвестен (сервисы его не знают), поэтому текст на язык
 * пользователя переводит LocalizedExceptionFilter по коду.
 */
export function localizedError(code: ErrorCode, params?: ErrorParams): LocalizedErrorBody {
  return { code, params, message: errorText(DEFAULT_LANG, code, params) };
}

function isLocalizedBody(body: unknown): body is LocalizedErrorBody {
  return (
    typeof body === 'object' &&
    body !== null &&
    'code' in body &&
    (ERROR_CODES as readonly string[]).includes((body as { code: unknown }).code as string)
  );
}

/**
 * Отдаёт ошибки с кодом на языке пользователя (язык кладёт в запрос
 * TelegramAuthGuard). Остальные исключения обрабатываются как обычно.
 */
@Catch(HttpException)
export class LocalizedExceptionFilter extends BaseExceptionFilter {
  override catch(exception: HttpException, host: ArgumentsHost): void {
    const body = exception.getResponse();
    if (!isLocalizedBody(body)) return super.catch(exception, host);

    const request = host.switchToHttp().getRequest<{ authUser?: { language?: Lang } }>();
    const lang = request.authUser?.language ?? DEFAULT_LANG;
    const status = exception.getStatus();
    super.catch(
      new HttpException({ statusCode: status, code: body.code, message: errorText(lang, body.code, body.params) }, status),
      host,
    );
  }
}
