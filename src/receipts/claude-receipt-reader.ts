import Anthropic from '@anthropic-ai/sdk';
import { Logger } from '@nestjs/common';
import { RAW_RECEIPT_JSON_SCHEMA } from './receipt-normalizer';
import { READER_ERRORS, RECEIPT_PROMPT, ReceiptImageType, ReceiptReader } from './receipt-reader';

export const ANTHROPIC_CLIENT = Symbol('ANTHROPIC_CLIENT');

/** Чтение чека через Claude: vision + structured outputs. Платно (Anthropic API). */
export class ClaudeReceiptReader implements ReceiptReader {
  private readonly logger = new Logger(ClaudeReceiptReader.name);

  constructor(
    private readonly client: Anthropic,
    private readonly model: string,
  ) {}

  get label(): string {
    return `Claude ${this.model}`;
  }

  async read(image: Buffer, mediaType: ReceiptImageType): Promise<string> {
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
        system: RECEIPT_PROMPT,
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
        throw READER_ERRORS.unreadableImage();
      }
      if (error instanceof Anthropic.AuthenticationError || error instanceof Anthropic.PermissionDeniedError) {
        this.logger.error(`Claude API не принял ключ — проверьте ANTHROPIC_API_KEY: ${error.message}`);
        throw READER_ERRORS.misconfigured();
      }
      if (error instanceof Anthropic.RateLimitError) throw READER_ERRORS.busy();
      if (error instanceof Anthropic.APIError || error instanceof Anthropic.APIConnectionError) {
        this.logger.error(`Ошибка Claude API: ${error.message}`);
        throw READER_ERRORS.down();
      }
      throw error;
    }

    if (response.stop_reason === 'refusal') {
      this.logger.warn(`Claude отказался читать чек: ${response.stop_details?.category ?? 'без категории'}`);
      throw READER_ERRORS.refused();
    }
    if (response.stop_reason === 'max_tokens') throw READER_ERRORS.tooLong();

    const text = response.content.find((block): block is Anthropic.Beta.BetaTextBlock => block.type === 'text')?.text;
    this.logger.log(`Ответ ${response.model}: токены ${response.usage?.input_tokens}/${response.usage?.output_tokens}`);
    return text ?? '';
  }
}
