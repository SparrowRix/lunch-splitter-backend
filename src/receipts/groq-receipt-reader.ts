import { Logger } from '@nestjs/common';
import { RAW_RECEIPT_JSON_SCHEMA } from './receipt-normalizer';
import { READER_ERRORS, RECEIPT_PROMPT, ReceiptImageType, ReceiptReader } from './receipt-reader';

const API_URL = 'https://api.groq.com/openai/v1/chat/completions';
const TIMEOUT_MS = 60_000;
const ATTEMPTS = 2;

export const DEFAULT_GROQ_MODEL = 'qwen/qwen3.8-27b';

interface ChatResponse {
  model?: string;
  choices?: { message?: { content?: string | null }; finish_reason?: string }[];
  usage?: { prompt_tokens?: number; completion_tokens?: number };
}

interface ChatError {
  error?: { message?: string; type?: string; code?: string };
}

/**
 * Чтение чека через Groq (OpenAI-совместимый API, без SDK). Бесплатный тариф
 * с лимитами (у Qwen 3.8 27B ~100 запросов в сутки); своя инфраструктура, не
 * Google — поэтому используется запасной, когда Gemini перегружен.
 */
export class GroqReceiptReader implements ReceiptReader {
  private readonly logger = new Logger(GroqReceiptReader.name);
  private readonly fetchFn: typeof fetch;

  constructor(
    private readonly apiKey: string,
    private readonly model: string = DEFAULT_GROQ_MODEL,
    options: { fetchFn?: typeof fetch } = {},
  ) {
    this.fetchFn = options.fetchFn ?? fetch;
  }

  get label(): string {
    return `Groq ${this.model}`;
  }

  async read(image: Buffer, mediaType: ReceiptImageType): Promise<string> {
    const body = JSON.stringify({
      model: this.model,
      messages: [
        { role: 'system', content: RECEIPT_PROMPT },
        {
          role: 'user',
          content: [
            { type: 'image_url', image_url: { url: `data:${mediaType};base64,${image.toString('base64')}` } },
            { type: 'text', text: 'Extract this receipt.' },
          ],
        },
      ],
      response_format: {
        type: 'json_schema',
        json_schema: { name: 'receipt', strict: true, schema: RAW_RECEIPT_JSON_SCHEMA },
      },
      // Переписать цифры с фото — несложно: без «размышлений» быстрее, и в ответе только JSON.
      reasoning_effort: 'none',
      reasoning_format: 'hidden',
      max_completion_tokens: 8_000,
      temperature: 0,
    });

    const started = Date.now();
    const response = await this.post(body);
    const data = (await response.json()) as ChatResponse;
    const choice = data.choices?.[0];
    if (choice?.finish_reason === 'length') throw READER_ERRORS.tooLong();
    this.logger.log(
      `Ответ ${data.model ?? this.model} за ${((Date.now() - started) / 1000).toFixed(1)} с: токены ${data.usage?.prompt_tokens}/${data.usage?.completion_tokens}`,
    );
    // На случай, если модель всё же вернёт рассуждение в тексте.
    return (choice?.message?.content ?? '').replace(/<think>[\s\S]*?<\/think>/g, '').trim();
  }

  /** POST с одним повтором при 5xx и сетевой ошибке; не 200 — ReceiptRecognitionError. */
  private async post(body: string): Promise<Response> {
    for (let attempt = 1; ; attempt++) {
      let response: Response;
      try {
        response = await this.fetchFn(API_URL, {
          method: 'POST',
          headers: { 'content-type': 'application/json', authorization: `Bearer ${this.apiKey}` },
          body,
          signal: AbortSignal.timeout(TIMEOUT_MS),
        });
      } catch (error) {
        if (attempt < ATTEMPTS) continue;
        this.logger.error(`Groq API недоступен: ${String(error)}`);
        throw READER_ERRORS.down();
      }
      if (response.ok) return response;
      if (response.status >= 500 && attempt < ATTEMPTS) {
        await new Promise((resolve) => setTimeout(resolve, 1000));
        continue;
      }
      const payload = (await response.json().catch(() => ({}))) as ChatError;
      const message = payload.error?.message ?? response.statusText;
      if (response.status === 401 || response.status === 403) {
        this.logger.error(`Groq API не принял ключ — проверьте GROQ_API_KEY: ${message}`);
        throw READER_ERRORS.misconfigured();
      }
      if (response.status === 429) {
        this.logger.warn(`Лимит Groq для ${this.model}: ${message}`);
        throw READER_ERRORS.busy();
      }
      if (response.status === 404) {
        this.logger.error(`Groq: модели ${this.model} нет — ${message}`);
        throw READER_ERRORS.misconfigured();
      }
      if (response.status === 400) {
        this.logger.warn(`Groq отклонил запрос: ${message}`);
        throw READER_ERRORS.unreadableImage();
      }
      this.logger.error(`Ошибка Groq API ${response.status}: ${message}`);
      throw READER_ERRORS.down();
    }
  }
}
