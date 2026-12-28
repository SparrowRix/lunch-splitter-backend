import { Logger } from '@nestjs/common';
import { ReceiptImageType, ReceiptReader, ReceiptRecognitionError } from './receipt-reader';

/**
 * Несколько провайдеров по очереди: следующий пробуется, только когда предыдущий
 * недоступен (reason = unavailable: перегружен, лимит, сеть, ключ). Если модель
 * прочитала фото и не справилась (unreadable, refused) — другой не спрашиваем.
 */
export class FallbackReceiptReader implements ReceiptReader {
  private readonly logger = new Logger(FallbackReceiptReader.name);

  constructor(private readonly readers: ReceiptReader[]) {
    if (readers.length === 0) throw new Error('FallbackReceiptReader: нет моделей');
  }

  get label(): string {
    return this.readers.map((reader) => reader.label).join(' → ');
  }

  async read(image: Buffer, mediaType: ReceiptImageType): Promise<string> {
    for (let i = 0; ; i++) {
      try {
        return await this.readers[i].read(image, mediaType);
      } catch (error) {
        const next = this.readers[i + 1];
        if (!next || !(error instanceof ReceiptRecognitionError) || error.reason !== 'unavailable') throw error;
        this.logger.warn(`${this.readers[i].label} недоступен (${error.code ?? error.message}) — пробуем ${next.label}`);
      }
    }
  }
}
