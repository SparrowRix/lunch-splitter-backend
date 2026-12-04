import { SplitValidationError } from './split-validation.error';

/**
 * Приводит номер карты (Uzcard, Humo, Visa, Mastercard) к 16 цифрам без разделителей.
 * Контрольную сумму Луна не проверяем: для переводов важно только, чтобы номер
 * был полным, а лишний отказ на реальной карте хуже опечатки, которую видно в таблице.
 */
export function normalizeCardNumber(raw: string): string {
  const digits = raw.replace(/[\s-]/g, '');
  if (!/^\d{16}$/.test(digits)) {
    throw new SplitValidationError('Номер карты должен состоять из 16 цифр');
  }
  return digits;
}

/** «8600 1234 5678 9012» — для таблицы и сообщений. */
export function formatCardNumber(digits: string): string {
  return digits.replace(/(\d{4})(?=\d)/g, '$1 ');
}
