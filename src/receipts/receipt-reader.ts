import { DEFAULT_LANG, ErrorCode, errorText } from '../i18n';

export type ReceiptImageType ='image/jpeg' | 'image/png' | 'image/webp';

export class ReceiptRecognitionError extends Error {
  constructor(
    message: string,
    /** unavailable — не настроено или сервис недоступен; unreadable — модель не справилась; refused — отказ модели. */
    readonly reason: 'unavailable' | 'unreadable' | 'refused',
    /** Код текста для пользователя: API переводит его на язык человека. */
    readonly code?: ErrorCode,
  ) {
    super(message);
    this.name = 'ReceiptRecognitionError';
  }
}

/**
 * Модель, читающая фото чека: Claude (платно) или Gemini (есть бесплатный тариф).
 * Возвращает JSON-текст в форме RAW_RECEIPT_JSON_SCHEMA; разбор и проверка —
 * общие, в ReceiptRecognitionService. Ошибки — только ReceiptRecognitionError.
 */
export interface ReceiptReader {
  /** Для логов: «Claude claude-opus-5-5», «Gemini gemini-3.5-flash-lite → gemini-3.5-flash». */
  readonly label: string;
  read(image: Buffer, mediaType: ReceiptImageType): Promise<string>;
}

export const RECEIPT_READER = Symbol('RECEIPT_READER');

/** Одинаковые тексты ошибок для всех моделей (их видит пользователь Mini App). */
export const READER_ERRORS = {
  unreadableImage: () => readerError('RECEIPT_UNREADABLE_IMAGE', 'unreadable'),
  misconfigured: () => readerError('RECEIPT_MISCONFIGURED', 'unavailable'),
  busy: () => readerError('RECEIPT_BUSY', 'unavailable'),
  down: () => readerError('RECEIPT_DOWN', 'unavailable'),
  refused: () => readerError('RECEIPT_REFUSED', 'refused'),
  tooLong: () => readerError('RECEIPT_TOO_LONG', 'unreadable'),
  unparsable: () => readerError('RECEIPT_UNPARSABLE', 'unreadable'),
  off: () => readerError('RECOGNITION_OFF', 'unavailable'),
};

/** message — по-узбекски (для логов и тестов); пользователю текст переводится по code. */
function readerError(code: ErrorCode, reason: ReceiptRecognitionError['reason']): ReceiptRecognitionError {
  return new ReceiptRecognitionError(errorText(DEFAULT_LANG, code), reason, code);
}

/** Инструкция для модели — общая для Claude и Gemini. */
export const RECEIPT_PROMPT = `You read photos of restaurant and cafe receipts from Uzbekistan and extract them as data for a bill-splitting app.

Receipts are usually in Russian or Uzbek (Latin or Cyrillic). Amounts are in Uzbek som. Write every amount as a plain number of whole som: "45 000,00" and "45.000" are 45000.

items: one entry per ordered dish or drink, in the order printed.
- name: exactly as printed on the receipt, in its original language and script. Do not translate or correct it.
- quantity: the printed quantity (it can be fractional, for example 0.5 kg); null if not printed.
- total_price: the line total for that dish, i.e. quantity times unit price. If only the unit price is printed, multiply it yourself. null if you cannot read it.
Do not put subtotals, the service charge (обслуживание, сервис, xizmat haqi), taxes such as НДС/QQS that are already included, payment lines, change or discounts into items.

service_fee_percent: the service charge percentage if printed (for example 15), else null.
service_fee_amount: the service charge amount if printed, else null.
total: the final amount to pay (Итого к оплате, Jami, К оплате), else null.
is_receipt: false if the image is not a receipt at all.
notes: a short note, written in Uzbek (Latin script), about anything you could not read or that looked unusual (a discount, a torn or blurred part); an empty string if everything is clear.

If a digit is unclear, give your best reading and mention it in notes rather than leaving the price out.`;
