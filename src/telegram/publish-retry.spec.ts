import { GrammyError, HttpError } from 'grammy';
import { classifySendError, describeSendError } from './publish-retry';

const telegram = (error_code: number, description: string, parameters?: { retry_after?: number }) =>
  new GrammyError('x', { ok: false, error_code, description, parameters }, 'sendPhoto', {});

const TOKEN = '123456789:AAExampleExampleExampleExample';
/** Как это выглядит у node-fetch: код отдельно, в тексте — адрес с токеном. */
const network = (code: string | undefined, reason: string) =>
  new HttpError(
    "Network request for 'sendPhoto' failed!",
    Object.assign(new Error(`request to https://api.telegram.org/bot${TOKEN}/sendPhoto failed, reason: ${reason}`), { code, type: 'system' }),
  );
const timeout = () =>
  new HttpError("Network request for 'sendPhoto' failed!", new Error("Request to 'sendPhoto' timed out after 40 seconds"));

describe('classifySendError', () => {
  it('ответы 4xx не повторяются', () => {
    for (const code of [400, 401, 403]) {
      expect(classifySendError(telegram(code, 'Bad Request'))).toMatchObject({ retry: false, maybeSent: false });
    }
  });

  it('429 — повтор не раньше retry_after; слишком долгое ожидание — не ждём', () => {
    expect(classifySendError(telegram(429, 'Too Many Requests', { retry_after: 7 }))).toMatchObject({
      retry: true,
      maybeSent: false,
      waitMs: 7000,
    });
    expect(classifySendError(telegram(429, 'Too Many Requests', { retry_after: 7200 })).retry).toBe(false);
  });

  it('5xx повторяется; 504 — исход неизвестен, сами не повторяем', () => {
    expect(classifySendError(telegram(502, 'Bad Gateway'))).toMatchObject({ retry: true, maybeSent: false });
    expect(classifySendError(telegram(504, 'Gateway Timeout'))).toMatchObject({ retry: false, maybeSent: true });
  });

  it('не соединились — сообщение точно не ушло', () => {
    expect(classifySendError(network('ENOTFOUND', 'getaddrinfo ENOTFOUND api.telegram.org'))).toMatchObject({ retry: true, maybeSent: false });
    expect(classifySendError(network('ETIMEDOUT', 'connect ETIMEDOUT 149.154.166.110:443'))).toMatchObject({ retry: true, maybeSent: false });
    expect(
      classifySendError(network('ECONNRESET', 'Client network socket disconnected before secure TLS connection was established')),
    ).toMatchObject({ retry: true, maybeSent: false });
  });

  it('обрыв на полпути повторяется, но помечается: мог дойти', () => {
    expect(classifySendError(network('ECONNRESET', 'read ECONNRESET'))).toMatchObject({ retry: true, maybeSent: true });
  });

  it('таймаут — исход неизвестен, сами не повторяем', () => {
    expect(classifySendError(timeout())).toMatchObject({ retry: false, maybeSent: true });
  });

  it('ошибка в нашем коде не повторяется', () => {
    expect(classifySendError(new Error('render failed'))).toMatchObject({ retry: false, maybeSent: false });
  });
});

describe('describeSendError', () => {
  it('точный код есть, токена бота нет', () => {
    const text = describeSendError(network('ECONNRESET', 'read ECONNRESET'));
    expect(text).toBe('sendPhoto: ECONNRESET — read ECONNRESET');
    // Без «reason:» адрес остаётся в тексте — токен всё равно вырезан.
    const raw = new HttpError("Network request for 'sendPhoto' failed!", new Error(`bad url https://api.telegram.org/bot${TOKEN}/sendPhoto`));
    expect(describeSendError(raw)).not.toContain('AAExample');
    expect(describeSendError(timeout())).toContain('timed out after 40 seconds');
    expect(describeSendError(telegram(403, 'Forbidden: bot was kicked'))).toBe('sendPhoto: 403 — Forbidden: bot was kicked');
  });
});
