import { createHmac, timingSafeEqual } from 'node:crypto';

export interface InitDataUser {
  id: number;
  first_name: string;
  last_name?: string;
  username?: string;
  is_bot?: boolean;
  /** Язык клиента Telegram: «ru», «en», «uz»… */
  language_code?: string;
}

export interface ValidatedInitData {
  user: InitDataUser;
  authDate: Date;
  /** Параметр startapp из ссылки t.me/<bot>/<app>?startapp=… (у нас — id группы). */
  startParam?: string;
}

export class InitDataError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'InitDataError';
  }
}

/**
 * Проверяет подпись initData Telegram Mini App
 * (https://core.telegram.org/bots/webapps#validating-data-received-via-the-mini-app):
 * secret = HMAC_SHA256(key="WebAppData", botToken),
 * hash   = HMAC_SHA256(key=secret, строки "k=v" всех полей кроме hash, по алфавиту через \n).
 */
export function validateInitData(
  raw: string,
  botToken: string,
  maxAgeSeconds: number,
  now: Date = new Date(),
): ValidatedInitData {
  const params = new URLSearchParams(raw);
  const hash = params.get('hash');
  if (!hash || !/^[0-9a-f]{64}$/i.test(hash)) throw new InitDataError('initData без подписи');
  params.delete('hash');

  const dataCheckString = [...params.entries()]
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([key, value]) => `${key}=${value}`)
    .join('\n');
  const secret = createHmac('sha256', 'WebAppData').update(botToken).digest();
  const expected = createHmac('sha256', secret).update(dataCheckString).digest();
  if (!timingSafeEqual(expected, Buffer.from(hash, 'hex'))) {
    throw new InitDataError('Неверная подпись initData');
  }

  const authDateSeconds = Number(params.get('auth_date'));
  if (!Number.isInteger(authDateSeconds) || authDateSeconds <= 0) throw new InitDataError('initData без auth_date');
  const ageSeconds = now.getTime() / 1000 - authDateSeconds;
  if (ageSeconds > maxAgeSeconds) throw new InitDataError('initData устарела, откройте приложение заново');

  let user: InitDataUser;
  try {
    user = JSON.parse(params.get('user') ?? '');
  } catch {
    throw new InitDataError('initData без пользователя');
  }
  if (!user || typeof user.id !== 'number' || typeof user.first_name !== 'string') {
    throw new InitDataError('initData без пользователя');
  }

  return {
    user,
    authDate: new Date(authDateSeconds * 1000),
    startParam: params.get('start_param') ?? undefined,
  };
}

/** Подписывает initData так же, как Telegram. Для тестов и локальной проверки в браузере. */
export function signInitData(fields: Record<string, string>, botToken: string): string {
  const params = new URLSearchParams(fields);
  const dataCheckString = [...params.entries()]
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([key, value]) => `${key}=${value}`)
    .join('\n');
  const secret = createHmac('sha256', 'WebAppData').update(botToken).digest();
  params.set('hash', createHmac('sha256', secret).update(dataCheckString).digest('hex'));
  return params.toString();
}
