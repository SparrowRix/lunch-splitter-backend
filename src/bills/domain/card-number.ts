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

/**
 * Замаскированный номер: владелец удалил карту, и в его чеках от неё остались только
 * последние 4 цифры — «************9012». Полный номер по нему не восстановить.
 */
export function maskCardNumber(digits: string): string {
  return '*'.repeat(12) + digits.slice(-4);
}

export function isMaskedCardNumber(cardNumber: string): boolean {
  return cardNumber.startsWith('*');
}

/** «8600 1234 5678 9012» — для таблицы и сообщений; замаскированный — «•••• 9012». */
export function formatCardNumber(digits: string): string {
  if (isMaskedCardNumber(digits)) return `•••• ${digits.slice(-4)}`;
  return digits.replace(/(\d{4})(?=\d)/g, '$1 ');
}
