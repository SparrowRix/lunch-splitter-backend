import Anthropic from '@anthropic-ai/sdk';
import { Inject, Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { normalizeReceipt, RAW_RECEIPT_JSON_SCHEMA, rawReceiptSchema, RecognizedReceipt } from './receipt-normalizer';

export const ANTHROPIC_CLIENT = Symbol('ANTHROPIC_CLIENT');

export type ReceiptImageType = 'image/jpeg' | 'image/png' | 'image/webp';

export class ReceiptRecognitionError extends Error {
  constructor(
    message: string,
    /** unavailable — не настроено; unreadable — модель не справилась; refused — отказ модели. */
    readonly reason: 'unavailable' | 'unreadable' | 'refused',
  ) {
    super(message);
    this.name = 'ReceiptRecognitionError';
  }
}

const SYSTEM_PROMPT = `You read photos of restaurant and cafe receipts from Uzbekistan and extract them as data for a bill-splitting app.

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

/**
 * Распознаёт фото чека через Claude (vision + structured outputs) и возвращает
 * позиции для формы нового чека. Пользователь проверяет и правит их сам —
 * ничего не сохраняется и не делится автоматически.
 */
@Injectable()
export class ReceiptRecognitionService {
  private readonly logger = new Logger(ReceiptRecognitionService.name);
  private readonly model: string;

  constructor(
    config: ConfigService,
    @Inject(ANTHROPIC_CLIENT) private readonly client: Anthropic | null,
  ) {
    this.model = config.get<string>('RECEIPT_MODEL') || 'claude-opus-5-5';
  }

  get enabled(): boolean {
    return this.client !== null;
  }

  async recognize(image: Buffer, mediaType: ReceiptImageType): Promise<RecognizedReceipt> {
    if (!this.client) {
      throw new ReceiptRecognitionError('Chekni o‘qish sozlanmagan (ANTHROPIC_API_KEY)', 'unavailable');
    }

    let response: Anthropic.Beta.BetaMessage;
    try {
      response = await this.client.beta.messages.create({
        model: this.model,
        max_tokens: 16000,
        // Если модель откажется по правилам безопасности, сервер сам повторит
        // запрос на подходящей модели (fallbacks: 'default').
        betas: ['server-side-fallback-2026-07-01'],
        fallbacks: 'default',
        output_config: {
          // Чтение чека — несложная задача; medium — значение по умолчанию у Opus 5.5,
          // задаём явно.
          effort: 'medium',
          format: { type: 'json_schema', schema: RAW_RECEIPT_JSON_SCHEMA as unknown as Record<string, unknown> },
        },
        system: SYSTEM_PROMPT,
        messages: [
          {
            role: 'user',
            content: [
              { type: 'image', source: { type: 'base64', media_type: mediaType, data: image.toString('base64') } },
              { type: 'text', text: 'Extract this receipt.' },
            ],
          },
        ],
      });
    } catch (error) {
      if (error instanceof Anthropic.BadRequestError) {
        this.logger.warn(`Claude отклонил запрос: ${error.message}`);
        throw new ReceiptRecognitionError('Rasmni o‘qib bo‘lmadi — boshqa rasm yuboring', 'unreadable');
      }
      if (error instanceof Anthropic.AuthenticationError || error instanceof Anthropic.PermissionDeniedError) {
        this.logger.error(`Claude API не принял ключ — проверьте ANTHROPIC_API_KEY: ${error.message}`);
        throw new ReceiptRecognitionError('Chekni o‘qish xizmati noto‘g‘ri sozlangan', 'unavailable');
      }
      if (error instanceof Anthropic.RateLimitError) {
        throw new ReceiptRecognitionError('Xizmat band — birozdan so‘ng urinib ko‘ring', 'unavailable');
      }
      if (error instanceof Anthropic.APIError || error instanceof Anthropic.APIConnectionError) {
        this.logger.error(`Ошибка Claude API: ${error.message}`);
        throw new ReceiptRecognitionError('Chekni o‘qish xizmati vaqtincha ishlamayapti', 'unavailable');
      }
      throw error;
    }

    if (response.stop_reason === 'refusal') {
      this.logger.warn(`Claude отказался читать чек: ${response.stop_details?.category ?? 'без категории'}`);
      throw new ReceiptRecognitionError('Bu rasmni o‘qib bo‘lmadi', 'refused');
    }
    if (response.stop_reason === 'max_tokens') {
      throw new ReceiptRecognitionError('Chek juda uzun — qismlarga bo‘lib suratga oling', 'unreadable');
    }

    const text = response.content.find((block): block is Anthropic.Beta.BetaTextBlock => block.type === 'text')?.text;
    let parsed: unknown;
    try {
      parsed = JSON.parse(text ?? '');
    } catch {
      this.logger.warn('Claude вернул не JSON');
      throw new ReceiptRecognitionError('Chekni o‘qib bo‘lmadi', 'unreadable');
    }
    const raw = rawReceiptSchema.safeParse(parsed);
    if (!raw.success) {
      this.logger.warn(`Ответ Claude не по схеме: ${raw.error.issues[0]?.message}`);
      throw new ReceiptRecognitionError('Chekni o‘qib bo‘lmadi', 'unreadable');
    }

    const result = normalizeReceipt(raw.data);
    if (raw.data.notes.trim()) result.warnings.push(`AI izohi: ${raw.data.notes.trim().slice(0, 300)}`);
    this.logger.log(
      `Чек распознан: ${result.items.length} позиций, модель ${response.model}, ` +
        `токены ${response.usage.input_tokens}/${response.usage.output_tokens}`,
    );
    return result;
  }
}
