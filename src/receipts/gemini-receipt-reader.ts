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

/** Уровень «размышлений» Gemini 3 перед ответом: minimal | low | medium | high. */
export const DEFAULT_THINKING_LEVEL = 'low';

/** Через сколько молчания основной модели параллельно спрашивать запасную. */
export const HEDGE_AFTER_MS = 6_000;

export interface GeminiReaderOptions {
  /** Пустая строка — не задавать, решает модель. */
  thinkingLevel?: string;
  hedgeAfterMs?: number;
  fetchFn?: typeof fetch;
}

type Attempt = { index: number; text: string; failure?: undefined } | { index: number; text?: undefined; failure: ModelFailure };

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
 * Flash Lite ~500), модель снята (404) или перегружена (5xx: запасная запускается сразу,
 * пока основная повторяет запрос).
 */
export class GeminiReceiptReader implements ReceiptReader {
  private readonly logger = new Logger(GeminiReceiptReader.name);
  private readonly models: string[];
  private readonly thinkingLevel: string;
  private readonly fetchFn: typeof fetch;
  private readonly hedgeAfterMs: number;

  constructor(
    private readonly apiKey: string,
    models: string | string[],
    options: GeminiReaderOptions = {},
  ) {
    this.models = [...new Set((Array.isArray(models) ? models : [models]).filter(Boolean))];
    if (this.models.length === 0) throw new Error('GeminiReceiptReader: не задана модель');
    this.thinkingLevel = options.thinkingLevel ?? DEFAULT_THINKING_LEVEL;
    this.fetchFn = options.fetchFn ?? fetch;
    this.hedgeAfterMs = options.hedgeAfterMs ?? HEDGE_AFTER_MS;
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
        // По умолчанию Gemini 3 долго «размышляет» перед ответом: на чеке ~6 из
        // 8 секунд. Переписать цифры с фото — несложно, low даёт тот же результат
        // за ~2 с. Пусто (GEMINI_THINKING_LEVEL=) — как решит модель.
        ...(this.thinkingLevel ? { thinkingConfig: { thinkingLevel: this.thinkingLevel } } : {}),
      },
    });

    // Бесплатный тариф иногда держит запрос в очереди десятки секунд (тот же чек
    // читался то за 2 с, то за 45 с). Если модель долго молчит или ответила 5xx
    // («перегружена») и ушла на повтор, параллельно отправляем чек следующей и берём
    // ответ, пришедший первым; лишний запрос отменяем.
    const abort = new AbortController();
    const pending = new Map<number, Promise<Attempt>>();
    let next = 0;
    let busy = signal();
    // 5xx у последней запущенной модели — запасную спрашиваем, не дожидаясь таймера.
    const onBusy = (index: number) => {
      if (index === next - 1) busy.fire();
    };
    const launch = (reason: string | null) => {
      const index = next++;
      const model = this.models[index];
      if (reason) this.logger.warn(`Gemini ${this.models[index - 1]} ${reason} — пробуем ${model}`);
      pending.set(index, this.attempt(index, model, body, abort.signal, () => onBusy(index)));
    };

    launch(null);
    let failure: ModelFailure | null = null;
    try {
      while (pending.size > 0) {
        const hedge = next < this.models.length ? sleep(this.hedgeAfterMs) : null;
        const waiters: Promise<Attempt | null | 'busy'>[] = [...pending.values()];
        if (hedge) waiters.push(hedge.done, busy.fired);
        const outcome = await Promise.race(waiters);
        hedge?.cancel();
        if (outcome === null || outcome === 'busy') {
          busy = signal();
          launch(outcome === 'busy' ? 'перегружена (5xx)' : `не ответила за ${this.hedgeAfterMs / 1000} с`);
          continue;
        }
        pending.delete(outcome.index);
        if (outcome.text !== undefined) return outcome.text;
        failure = outcome.failure;
        // Ошибка, которую другая модель не исправит (плохое фото, ключ) — сразу ответ.
        if (!outcome.failure.tryNext) break;
        if (pending.size === 0 && next < this.models.length) launch('недоступна');
      }
    } finally {
      abort.abort();
    }
    throw failure!.error;
  }

  /** Один запрос к модели целиком: ответ — текст, ошибка — причина (без исключений). */
  private async attempt(index: number, model: string, body: string, signal: AbortSignal, onBusy: () => void): Promise<Attempt> {
    const started = Date.now();
    try {
      const result = await this.post(model, body, signal, onBusy);
      if (!(result instanceof Response)) return { index, failure: result };
      return { index, text: this.parse(model, (await result.json()) as GeminiResponse, started) };
    } catch (error) {
      if (error instanceof ReceiptRecognitionError) return { index, failure: { error, tryNext: false } };
      this.logger.error(`Gemini ${model}: ${String(error)}`);
      return { index, failure: { error: READER_ERRORS.down(), tryNext: true } };
    }
  }

  private parse(model: string, data: GeminiResponse, started: number): string {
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
      `Ответ ${data.modelVersion ?? model} за ${((Date.now() - started) / 1000).toFixed(1)} с: токены ${usage?.promptTokenCount}/${usage?.candidatesTokenCount}` +
        (usage?.thoughtsTokenCount ? ` (+${usage.thoughtsTokenCount} на размышления)` : ''),
    );
    return text;
  }

  /**
   * POST с повтором при 5xx и сетевых ошибках. Ответ 200 — Response, иначе — причина.
   * onBusy — перед повтором после 5xx: можно сразу спросить запасную модель.
   */
  private async post(model: string, body: string, cancel: AbortSignal, onBusy: () => void): Promise<Response | ModelFailure> {
    const url = `${API_BASE}/${encodeURIComponent(model)}:generateContent`;
    for (let attempt = 1; ; attempt++) {
      let response: Response;
      try {
        response = await this.fetchFn(url, {
          method: 'POST',
          headers: { 'content-type': 'application/json', 'x-goog-api-key': this.apiKey },
          body,
          signal: AbortSignal.any([cancel, AbortSignal.timeout(TIMEOUT_MS)]),
        });
      } catch (error) {
        // Отменён, потому что другая модель уже ответила.
        if (cancel.aborted) return { error: READER_ERRORS.down(), tryNext: false };
        if (attempt < ATTEMPTS) continue;
        // Сеть не работает — запасная модель на том же адресе не поможет.
        this.logger.error(`Gemini API недоступен: ${String(error)}`);
        return { error: READER_ERRORS.down(), tryNext: false };
      }
      if (response.ok) return response;
      if (response.status >= 500 && attempt < ATTEMPTS) {
        onBusy();
        await delay(attempt * 1000);
        // Пока ждали, запасная модель уже ответила — повтор не нужен.
        if (cancel.aborted) return { error: READER_ERRORS.down(), tryNext: false };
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

/** Одноразовый сигнал: fired выполняется после первого fire(). */
function signal(): { fired: Promise<'busy'>; fire: () => void } {
  let fire: () => void = () => undefined;
  const fired = new Promise<'busy'>((resolve) => {
    fire = () => resolve('busy');
  });
  return { fired, fire };
}

/** Таймер, который можно отменить: не держит процесс и не срабатывает впустую. */
function sleep(ms: number): { done: Promise<null>; cancel: () => void } {
  let timer: NodeJS.Timeout | undefined;
  const done = new Promise<null>((resolve) => {
    timer = setTimeout(() => resolve(null), ms);
  });
  return { done, cancel: () => clearTimeout(timer) };
}
