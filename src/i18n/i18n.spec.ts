import { langFromTelegram, LANGS, resolveLang } from './lang';
import { ERROR_CODES, errorText, texts } from './texts';

describe('язык пользователя', () => {
  it('язык Telegram: ru, en и uz — наши, остальные — нет', () => {
    expect(langFromTelegram('ru')).toBe('ru');
    expect(langFromTelegram('en-GB')).toBe('en');
    expect(langFromTelegram('UZ')).toBe('uz');
    expect(langFromTelegram('de')).toBeNull();
    expect(langFromTelegram(undefined)).toBeNull();
  });

  it('выбранный в Mini App язык важнее языка Telegram; по умолчанию — узбекский', () => {
    expect(resolveLang('en', 'ru')).toBe('en');
    expect(resolveLang(null, 'ru')).toBe('ru');
    expect(resolveLang(null, 'kk')).toBe('uz');
    expect(resolveLang('xx', undefined)).toBe('uz');
  });
});

describe('тексты', () => {
  it('у каждого языка есть текст для каждой ошибки и полный набор подписей графика', () => {
    for (const lang of LANGS) {
      for (const code of ERROR_CODES) expect(errorText(lang, code, { max: 10 })).not.toBe('');
      expect(texts(lang).weekdays).toHaveLength(7);
      expect(texts(lang).months).toHaveLength(12);
    }
  });

  it('параметры подставляются в текст', () => {
    expect(errorText('uz', 'CARD_LIMIT', { max: 10 })).toBe('Ko‘pi bilan 10 ta karta saqlash mumkin');
    expect(errorText('ru', 'CARD_LIMIT', { max: 10 })).toBe('Можно сохранить не больше 10 карт');
    expect(texts('en').pieces(3)).toBe('3 pcs');
  });
});
