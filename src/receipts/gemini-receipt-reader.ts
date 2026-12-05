import { Logger } from '@nestjs/common';
import { READER_ERRORS, RECEIPT_PROMPT, ReceiptImageType, ReceiptReader, ReceiptRecognitionError } from './receipt-reader';

const API_BASE = 'https://generativelanguage.googleapis.com/v1beta/models';
const TIMEOUT_MS = 90_000;
/** Бесплатный тариф Gemini часто отвечает 503 «перегружено» — пробуем ту же модель ещё раз. */
const ATTEMPTS = 3;

/**
 * Та же форма, что RAW_RECEIPT_JSON_SCHEMA, в формате responseSchema Gemini
 * (подмножество OpenAPI: nullable вместо type: [..., 'null']).
 */
export const GEMINI_RECEIPT_SCHEMA = {
  type: 'OBJECT',
  properties: {
    is_receipt: { type: 'BOOLEAN' },
    items: {
      type: 'ARRAY',
      items: {
        type: 'OBJECT',
        properties: {
          name: { type: 'STRING' },
          quantity: { type: 'NUMBER', nullable: true },
          total_price: { type: 'NUMBER', nullable: true },
        },
        required: ['name', 'quantity', 'total_price'],
        propertyOrdering: ['name', 'quantity', 'total_price'],
      },
    },
    service_fee_percent: { type: 'NUMBER', nullable: true },
    service_fee_amount: { type: 'NUMBER', nullable: true },
    total: { type: 'NUMBER', nullable: true },
    notes: { type: 'STRING' },
  },
  required: ['is_receipt', 'items', 'service_fee_percent', 'service_fee_amount', 'total', 'notes'],
  propertyOrdering: ['is_receipt', 'items', 'service_fee_percent', 'service_fee_amount', 'total', 'notes'],
} as const;

interface GeminiResponse {
  candidates?: { content?: { parts?: { text?: string; thought?: boolean }[] }; finishReason?: string }[];
  promptFeedback?: { blockReason?: string };
  usageMetadata?: { promptTokenCount?: number; candidatesTokenCount?: number; thoughtsTokenCount?: number };
  modelVersion?: string;
}

interface GeminiError {
  error?: { code?: number; message?: string; status?: string; details?: { reason?: string }[] };
}

/** Ошибка одной модели и можно ли попробовать следующую (запасную). */
interface ModelFailure {
  error: ReceiptRecognitionError;
  tryNext: boolean;
}

/**
 * Чтение чека через Google Gemini API (REST, без SDK) с JSON-ответом по схеме.
 * У Gemini есть бесплатный тариф с лимитами запросов; на нём Google может
 * использовать присланные данные для улучшения своих моделей.
 *
 * models — основная модель и запасные. Следующая пробуется, когда у текущей
 * кончился лимит (429: у Flash на бесплатном тарифе ~20 запросов в сутки, у
 * Flash Lite ~500), модель снята (404) или перегружена (5xx после повторов).
 */
export class GeminiReceiptReader implements ReceiptReader {
  private readonly logger = new Logger(GeminiReceiptReader.name);
  private readonly models: string[];

  constructor(
    private readonly apiKey: string,
    models: string | string[],
    private readonly fetchFn: typeof fetch = fetch,
  ) {
    this.models = [...new Set((Array.isArray(models) ? models : [models]).filter(Boolean))];
    if (this.models.length === 0) throw new Error('GeminiReceiptReader: не задана модель');
  }

  get label(): string {
    return `Gemini ${this.models.join(' → ')}`;
  }

  async read(image: Buffer, mediaType: ReceiptImageType): Promise<string> {
    const body = JSON.stringify({
      systemInstruction: { parts: [{ text: RECEIPT_PROMPT }] },
      contents: [
        {
          role: 'user',
          parts: [{ inlineData: { mimeType: mediaType, data: image.toString('base64') } }, { text: 'Extract this receipt.' }],
        },
      ],
      generationConfig: {
        responseMimeType: 'application/json',
        responseSchema: GEMINI_RECEIPT_SCHEMA,
        maxOutputTokens: 16_000,
      },
    });

    let failure: ModelFailure | null = null;
    for (const [index, model] of this.models.entries()) {
      if (index > 0) this.logger.warn(`Gemini ${this.models[index - 1]} недоступна — пробуем запасную ${model}`);
      const result = await this.post(model, body);
      if (result instanceof Response) return this.parse(model, (await result.json()) as GeminiResponse);
      failure = result;
      if (!result.tryNext) break;
    }
    throw failure!.error;
  }

  private parse(model: string, data: GeminiResponse): string {
    if (data.promptFeedback?.blockReason) {
      this.logger.warn(`Gemini заблокировал запрос: ${data.promptFeedback.blockReason}`);
      throw READER_ERRORS.refused();
    }
    const candidate = data.candidates?.[0];
    const finish = candidate?.finishReason;
    if (finish === 'MAX_TOKENS') throw READER_ERRORS.tooLong();
    if (finish && finish !== 'STOP') {
      // SAFETY, RECITATION, PROHIBITED_CONTENT, IMAGE_SAFETY и т. п.
      this.logger.warn(`Gemini не дочитал чек: finishReason=${finish}`);
      throw READER_ERRORS.refused();
    }

    const text = (candidate?.content?.parts ?? [])
      .filter((part) => !part.thought && typeof part.text === 'string')
      .map((part) => part.text)
      .join('');
    const usage = data.usageMetadata;
    this.logger.log(
      `Ответ ${data.modelVersion ?? model}: токены ${usage?.promptTokenCount}/${usage?.candidatesTokenCount}` +
        (usage?.thoughtsTokenCount ? ` (+${usage.thoughtsTokenCount} на размышления)` : ''),
    );
    return text;
  }

  /** POST с повтором при 5xx и сетевых ошибках. Ответ 200 — Response, иначе — причина. */
  private async post(model: string, body: string): Promise<Response | ModelFailure> {
    const url = `${API_BASE}/${encodeURIComponent(model)}:generateContent`;
    for (let attempt = 1; ; attempt++) {
      let response: Response;
      try {
        response = await this.fetchFn(url, {
          method: 'POST',
          headers: { 'content-type': 'application/json', 'x-goog-api-key': this.apiKey },
          body,
          signal: AbortSignal.timeout(TIMEOUT_MS),
        });
      } catch (error) {
        if (attempt < ATTEMPTS) continue;
        // Сеть не работает — запасная модель на том же адресе не поможет.
        this.logger.error(`Gemini API недоступен: ${String(error)}`);
        return { error: READER_ERRORS.down(), tryNext: false };
      }
      if (response.ok) return response;
      if (response.status >= 500 && attempt < ATTEMPTS) {
        await delay(attempt * 1000);
        continue;
      }
      return this.toFailure(model, response);
    }
  }

  private async toFailure(model: string, response: Response): Promise<ModelFailure> {
    const payload = (await response.json().catch(() => ({}))) as GeminiError;
    const status = payload.error?.status ?? '';
    const message = payload.error?.message ?? response.statusText;
    const reasons = (payload.error?.details ?? []).map((d) => d.reason);

    // Неверный ключ Google возвращает как 400 с reason API_KEY_INVALID.
    if (response.status === 401 || response.status === 403 || reasons.includes('API_KEY_INVALID')) {
      this.logger.error(`Gemini API не принял ключ — проверьте GEMINI_API_KEY: ${message}`);
      return { error: READER_ERRORS.misconfigured(), tryNext: false };
    }
    if (response.status === 429) {
      this.logger.warn(`Лимит бесплатного тарифа Gemini для ${model}: ${message}`);
      return { error: READER_ERRORS.busy(), tryNext: true };
    }
    if (response.status === 404) {
      // Модель снята или опечатка в GEMINI_MODEL / GEMINI_FALLBACK_MODEL.
      this.logger.error(`Gemini: модели ${model} нет — ${message}`);
      return { error: READER_ERRORS.misconfigured(), tryNext: true };
    }
    if (status === 'FAILED_PRECONDITION') {
      // Например, API недоступен в стране сервера — другая модель не поможет.
      this.logger.error(`Gemini API: ${status} ${message}`);
      return { error: READER_ERRORS.misconfigured(), tryNext: false };
    }
    if (response.status === 400) {
      this.logger.warn(`Gemini отклонил запрос: ${message}`);
      return { error: READER_ERRORS.unreadableImage(), tryNext: false };
    }
    this.logger.error(`Ошибка Gemini API ${response.status} (${model}): ${message}`);
    return { error: READER_ERRORS.down(), tryNext: response.status >= 500 };
  }
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
