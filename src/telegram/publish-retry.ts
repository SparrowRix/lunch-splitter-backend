import { GrammyError, HttpError } from 'grammy';

/** Что делать после неудачного запроса к Telegram. */
export interface SendFailure {
  /** Есть ли смысл пробовать ещё раз самим. */
  retry: boolean;
  /**
   * Сообщение могло дойти, а потерялся только ответ. Проверить это нельзя: Bot API
   * не показывает историю чата, поэтому повтор может дать второй такой же чек.
   */
  maybeSent: boolean;
  /** Telegram просит подождать (429) — раньше этого срока не повторяем. */
  waitMs: number;
  /** Причина для журнала: точный код, без токена бота. */
  reason: string;
}

/** Дольше часа Telegram просит ждать только при серьёзном ограничении — тогда решает человек. */
const MAX_RETRY_AFTER_S = 60 * 60;

/** Соединение не установилось: запрос до Telegram точно не дошёл. */
const NOT_CONNECTED_CODES = new Set(['ENOTFOUND', 'EAI_AGAIN', 'ECONNREFUSED', 'ENETUNREACH', 'EHOSTUNREACH', 'ENETDOWN']);
const NOT_CONNECTED_TEXT = /reason: (connect|getaddrinfo) |before secure TLS connection was established/i;

/**
 * Разбирает ошибку отправки:
 * - 429 — повторяем не раньше retry_after;
 * - прочие ответы 4xx (нет прав, бот удалён, неверный запрос) — повтор не поможет;
 * - 5xx — Telegram не выполнил запрос, повторяем (504 — исход неизвестен);
 * - обрыв связи — повторяем;
 * - таймаут — исход неизвестен: запрос ушёл, а ответа нет. Сами не повторяем.
 */
export function classifySendError(error: unknown): SendFailure {
  const reason = describeSendError(error);
  if (error instanceof GrammyError) {
    if (error.error_code === 429) {
      const seconds = error.parameters?.retry_after ?? 0;
      return { retry: seconds <= MAX_RETRY_AFTER_S, maybeSent: false, waitMs: seconds * 1000, reason };
    }
    const gatewayTimeout = error.error_code === 504;
    return { retry: error.error_code >= 500 && !gatewayTimeout, maybeSent: gatewayTimeout, waitMs: 0, reason };
  }
  if (error instanceof HttpError) {
    const { code, message } = cause(error);
    if (/timed out after/i.test(message)) return { retry: false, maybeSent: true, waitMs: 0, reason };
    const notConnected = NOT_CONNECTED_CODES.has(code) || NOT_CONNECTED_TEXT.test(message);
    return { retry: true, maybeSent: !notConnected, waitMs: 0, reason };
  }
  // Ошибка в нашем коде (таблица, база) — повтор её не исправит.
  return { retry: false, maybeSent: false, waitMs: 0, reason };
}

/**
 * «sendPhoto: ECONNRESET — read ECONNRESET». grammY пишет только «Network request
 * for 'sendPhoto' failed!», а настоящая причина лежит внутри, причём её текст
 * содержит адрес с токеном бота — он вырезается.
 */
export function describeSendError(error: unknown): string {
  if (error instanceof GrammyError) return `${error.method}: ${error.error_code} — ${redactToken(error.description)}`;
  if (error instanceof HttpError) {
    const { code, message } = cause(error);
    const method = /'(\w+)'/.exec(error.message)?.[1] ?? 'Telegram';
    const detail = redactToken(message.replace(/^.*?reason: ?/s, ''));
    return `${method}: ${[code, detail].filter(Boolean).join(' — ') || 'network error'}`;
  }
  return redactToken(error instanceof Error ? error.message : String(error));
}

function cause(error: HttpError): { code: string; message: string } {
  const inner = error.error as { code?: unknown; type?: unknown; message?: unknown } | null | undefined;
  const code = inner?.code ?? inner?.type;
  return {
    code: typeof code === 'string' ? code : '',
    message: typeof inner?.message === 'string' ? inner.message : '',
  };
}

function redactToken(text: string): string {
  return text.replace(/\d{5,}:[A-Za-z0-9_-]{10,}/g, '<token>');
}
