import { Inject, Injectable, Logger } from '@nestjs/common';
import { DEFAULT_LANG, Lang, texts } from '../i18n';
import { normalizeReceipt, rawReceiptSchema, RecognizedReceipt } from './receipt-normalizer';
import { READER_ERRORS, RECEIPT_READER, ReceiptImageType, ReceiptReader } from './receipt-reader';

/**
 * Распознаёт фото чека моделью (Claude или Gemini — см. ReceiptsModule) и
 * возвращает позиции для формы нового чека. Пользователь проверяет и правит их
 * сам — ничего не сохраняется и не делится автоматически.
 */
@Injectable()
export class ReceiptRecognitionService {
  private readonly logger = new Logger(ReceiptRecognitionService.name);

  constructor(@Inject(RECEIPT_READER) private readonly reader: ReceiptReader | null) {}

  get enabled(): boolean {
    return this.reader !== null;
  }

  async recognize(image: Buffer, mediaType: ReceiptImageType, lang: Lang = DEFAULT_LANG): Promise<RecognizedReceipt> {
    if (!this.reader) throw READER_ERRORS.off();

    const text = await this.reader.read(image, mediaType);
    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch {
      this.logger.warn(`${this.reader.label} вернул не JSON`);
      throw READER_ERRORS.unparsable();
    }
    const raw = rawReceiptSchema.safeParse(parsed);
    if (!raw.success) {
      this.logger.warn(`Ответ ${this.reader.label} не по схеме: ${raw.error.issues[0]?.message}`);
      throw READER_ERRORS.unparsable();
    }

    const result = normalizeReceipt(raw.data, lang);
    if (raw.data.notes.trim()) result.warnings.push(texts(lang).receipt.aiNote(raw.data.notes.trim().slice(0, 300)));
    this.logger.log(`Чек распознан (${this.reader.label}): ${result.items.length} позиций`);
    return result;
  }
}
