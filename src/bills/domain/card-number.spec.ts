import { formatCardNumber, normalizeCardNumber } from './card-number';
import { SplitValidationError } from './split-validation.error';

describe('card number', () => {
  it('убирает пробелы и дефисы', () => {
    expect(normalizeCardNumber('8600 1234-5678 9012')).toBe('8600123456789012');
  });

  it.each(['8600 1234 5678 901', '8600 1234 5678 90123', '8600 12ab 5678 9012', ''])(
    '«%s» → ошибка',
    (raw) => {
      expect(() => normalizeCardNumber(raw)).toThrow(SplitValidationError);
    },
  );

  it('форматирует группами по 4', () => {
    expect(formatCardNumber('9860123456789012')).toBe('9860 1234 5678 9012');
  });
});
