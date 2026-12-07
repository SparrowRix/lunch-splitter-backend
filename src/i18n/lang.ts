/** Языки интерфейса: узбекский (латиница) — основной, русский и английский. */
export const LANGS = ['uz', 'ru', 'en'] as const;
export type Lang = (typeof LANGS)[number];

export const DEFAULT_LANG: Lang = 'uz';

export function isLang(value: unknown): value is Lang {
  return typeof value === 'string' && (LANGS as readonly string[]).includes(value);
}

/** language_code из Telegram («ru», «en-GB», «uz») → наш язык; незнакомый — null. */
export function langFromTelegram(languageCode: string | null | undefined): Lang | null {
  const code = languageCode?.toLowerCase().split(/[-_]/)[0];
  return isLang(code) ? code : null;
}

/**
 * Язык человека: выбранный в Mini App (users.language), иначе язык его Telegram,
 * иначе узбекский.
 */
export function resolveLang(chosen: string | null | undefined, telegramLanguageCode?: string | null): Lang {
  return isLang(chosen) ? chosen : (langFromTelegram(telegramLanguageCode) ?? DEFAULT_LANG);
}
