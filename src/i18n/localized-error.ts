import { ArgumentsHost, Catch, HttpException, Inject, Optional } from '@nestjs/common';
import { BaseExceptionFilter } from '@nestjs/core';
import { AdminNotifier, describe } from '../admin/admin-notifier.service';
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
@Catch()
export class LocalizedExceptionFilter extends BaseExceptionFilter {
  // Свойством, а не через конструктор: у BaseExceptionFilter он свой.
  @Optional()
  @Inject(AdminNotifier)
  private readonly notifier?: AdminNotifier;

  override catch(exception: unknown, host: ArgumentsHost): void {
    if (!(exception instanceof HttpException) || exception.getStatus() >= 500) {
      // Ошибка сервера: пользователь увидит 500, владелец — что и где сломалось.
      // 503 от распознавания чеков сюда не входит — о нём сообщает контроллер.
      if (!(exception instanceof HttpException && exception.getStatus() === 503)) {
        const request = host.switchToHttp().getRequest<{ method?: string; url?: string }>();
        const where = `${request.method ?? ''} ${(request.url ?? '').split('?')[0]}`.trim();
        void this.notifier?.notify(`error:${where}`, `Ошибка сервера: ${where}\n\n${describe(exception)}`);
      }
      return super.catch(exception, host);
    }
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
