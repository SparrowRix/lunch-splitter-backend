import Anthropic from '@anthropic-ai/sdk';
import { ConfigService } from '@nestjs/config';
import { ClaudeReceiptReader } from './claude-receipt-reader';
import { GEMINI_RECEIPT_SCHEMA, GeminiReceiptReader } from './gemini-receipt-reader';
import { RAW_RECEIPT_JSON_SCHEMA } from './receipt-normalizer';
import { RECEIPT_PROMPT, ReceiptReader, ReceiptRecognitionError } from './receipt-reader';
import { ReceiptRecognitionService } from './receipt-recognition.service';
import { chooseReader } from './receipts.module';

const RECEIPT_JSON = JSON.stringify({
  is_receipt: true,
  items: [
    { name: 'Хаш', quantity: 1, total_price: 45000 },
    { name: 'Чай', quantity: 1, total_price: 12000 },
  ],
  service_fee_percent: 15,
  service_fee_amount: 8550,
  total: 65550,
  notes: 'Bir qator xira',
});

const image = Buffer.from('fake-jpeg-bytes');

describe('ReceiptRecognitionService', () => {
  const read = jest.fn();
  const reader: ReceiptReader = { label: 'Test', read };
  const service = new ReceiptRecognitionService(reader);

  beforeEach(() => read.mockReset());

  it('разбирает JSON модели в позиции формы', async () => {
    read.mockResolvedValue(RECEIPT_JSON);
    expect(await service.recognize(image, 'image/jpeg')).toEqual({
      items: [
        { name: 'Хаш', quantity: 1, totalPrice: 45_000 },
        { name: 'Чай', quantity: 1, totalPrice: 12_000 },
      ],
      serviceFeePercent: 15,
      receiptTotal: 65_550,
      warnings: ['AI izohi: Bir qator xira'],
    });
    expect(read).toHaveBeenCalledWith(image, 'image/jpeg');
  });

  it.each([
    ['не JSON', 'oops'],
    ['JSON не по схеме', '{"items": 5}'],
    ['пустой ответ', ''],
  ])('%s → unreadable', async (_, text) => {
    read.mockResolvedValue(text);
    const error = await service.recognize(image, 'image/jpeg').catch((e) => e);
    expect(error).toBeInstanceOf(ReceiptRecognitionError);
    expect(error.reason).toBe('unreadable');
  });

  it('без модели — «не настроено»', async () => {
    const disabled = new ReceiptRecognitionService(null);
    expect(disabled.enabled).toBe(false);
    await expect(disabled.recognize(image, 'image/jpeg')).rejects.toMatchObject({ reason: 'unavailable' });
  });
});

describe('ClaudeReceiptReader', () => {
  const create = jest.fn();
  const client = { beta: { messages: { create } } } as unknown as Anthropic;
  const reader = new ClaudeReceiptReader(client, 'claude-opus-5-5');

  const message = (overrides: Record<string, unknown> = {}) => ({
    model: 'claude-opus-5-5',
    stop_reason: 'end_turn',
    stop_details: null,
    content: [{ type: 'text', text: RECEIPT_JSON }],
    usage: { input_tokens: 1500, output_tokens: 200 },
    ...overrides,
  });

  beforeEach(() => create.mockReset());

  it('шлёт фото со схемой ответа и возвращает текст', async () => {
    create.mockResolvedValue(message());
    expect(await reader.read(image, 'image/jpeg')).toBe(RECEIPT_JSON);

    const params = create.mock.calls[0][0];
    expect(params).toMatchObject({
      model: 'claude-opus-5-5',
      system: RECEIPT_PROMPT,
      betas: ['server-side-fallback-2026-07-01'],
      fallbacks: 'default',
      output_config: { effort: 'medium', format: { type: 'json_schema', schema: RAW_RECEIPT_JSON_SCHEMA } },
    });
    expect(params.messages[0].content[0]).toEqual({
      type: 'image',
      source: { type: 'base64', media_type: 'image/jpeg', data: image.toString('base64') },
    });
    expect(params.thinking).toBeUndefined();
    expect(params.temperature).toBeUndefined();
  });

  it.each([
    ['отказ модели', message({ stop_reason: 'refusal', stop_details: { type: 'refusal', category: null } }), 'refused'],
    ['ответ оборван по max_tokens', message({ stop_reason: 'max_tokens' }), 'unreadable'],
  ])('%s → %s', async (_, response, reason) => {
    create.mockResolvedValue(response);
    await expect(reader.read(image, 'image/jpeg')).rejects.toMatchObject({ reason });
  });

  it('ошибки API превращаются в понятные причины', async () => {
    const headers = new Headers();
    create.mockRejectedValueOnce(new Anthropic.RateLimitError(429, { type: 'error' }, 'rate limited', headers));
    await expect(reader.read(image, 'image/jpeg')).rejects.toMatchObject({ reason: 'unavailable' });

    create.mockRejectedValueOnce(new Anthropic.BadRequestError(400, { type: 'error' }, 'bad image', headers));
    await expect(reader.read(image, 'image/jpeg')).rejects.toMatchObject({ reason: 'unreadable' });

    create.mockRejectedValueOnce(new Anthropic.AuthenticationError(401, { type: 'error' }, 'invalid x-api-key', headers));
    await expect(reader.read(image, 'image/jpeg')).rejects.toThrow('Chekni o‘qish xizmati noto‘g‘ri sozlangan');

    create.mockRejectedValueOnce(new Anthropic.APIConnectionError({ message: 'timeout' }));
    await expect(reader.read(image, 'image/jpeg')).rejects.toMatchObject({ reason: 'unavailable' });
  });
});

describe('GeminiReceiptReader', () => {
  const fetchFn = jest.fn();
  const reader = new GeminiReceiptReader('test-key', 'gemini-3.5-flash', { fetchFn: fetchFn as unknown as typeof fetch });
  const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status });
  const answer = (overrides: Record<string, unknown> = {}) =>
    json(200, {
      candidates: [{ content: { parts: [{ text: RECEIPT_JSON }] }, finishReason: 'STOP' }],
      usageMetadata: { promptTokenCount: 1300, candidatesTokenCount: 180 },
      modelVersion: 'gemini-3.5-flash',
      ...overrides,
    });

  beforeEach(() => fetchFn.mockReset());

  it('шлёт фото с JSON-схемой и ключом в заголовке, возвращает текст', async () => {
    fetchFn.mockResolvedValue(answer());
    expect(await reader.read(image, 'image/png')).toBe(RECEIPT_JSON);

    const [url, init] = fetchFn.mock.calls[0];
    expect(url).toBe('https://generativelanguage.googleapis.com/v1beta/models/gemini-3.5-flash:generateContent');
    expect(init.headers).toEqual({ 'content-type': 'application/json', 'x-goog-api-key': 'test-key' });
    expect(url).not.toContain('test-key'); // ключ не в адресе — не попадёт в логи прокси
    const body = JSON.parse(init.body);
    expect(body.systemInstruction.parts[0].text).toBe(RECEIPT_PROMPT);
    expect(body.contents[0].parts[0]).toEqual({ inlineData: { mimeType: 'image/png', data: image.toString('base64') } });
    expect(body.generationConfig).toMatchObject({ responseMimeType: 'application/json', responseSchema: GEMINI_RECEIPT_SCHEMA,
      thinkingConfig: { thinkingLevel: 'low' },
    });

    // GEMINI_THINKING_LEVEL= (пусто) — не задаём, решает модель.
    fetchFn.mockResolvedValue(answer());
    const modelDefault = new GeminiReceiptReader('k', 'm', { thinkingLevel: '', fetchFn: fetchFn as unknown as typeof fetch });
    await modelDefault.read(image, 'image/png');
    expect(JSON.parse(fetchFn.mock.calls[1][1].body).generationConfig.thinkingConfig).toBeUndefined();
  });

  it('пропускает «размышления» модели и склеивает текстовые части', async () => {
    const [head, tail] = [RECEIPT_JSON.slice(0, 20), RECEIPT_JSON.slice(20)];
    fetchFn.mockResolvedValue(
      answer({
        candidates: [
          { content: { parts: [{ text: 'hmm', thought: true }, { text: head }, { text: tail }] }, finishReason: 'STOP' },
        ],
      }),
    );
    expect(await reader.read(image, 'image/jpeg')).toBe(RECEIPT_JSON);
  });

  it.each([
    ['запрос заблокирован', { promptFeedback: { blockReason: 'SAFETY' }, candidates: [] }, 'refused'],
    ['ответ остановлен фильтром', { candidates: [{ finishReason: 'SAFETY' }] }, 'refused'],
    ['ответ оборван по MAX_TOKENS', { candidates: [{ finishReason: 'MAX_TOKENS' }] }, 'unreadable'],
  ])('%s → %s', async (_, overrides, reason) => {
    fetchFn.mockResolvedValue(answer(overrides));
    await expect(reader.read(image, 'image/jpeg')).rejects.toMatchObject({ reason });
  });

  it('ошибки API превращаются в понятные причины', async () => {
    const apiError = (code: number, status: string, reason?: string) =>
      json(code, { error: { code, status, message: status, details: reason ? [{ reason }] : [] } });

    fetchFn.mockResolvedValueOnce(apiError(400, 'INVALID_ARGUMENT', 'API_KEY_INVALID'));
    await expect(reader.read(image, 'image/jpeg')).rejects.toThrow('Chekni o‘qish xizmati noto‘g‘ri sozlangan');

    fetchFn.mockResolvedValueOnce(apiError(400, 'FAILED_PRECONDITION'));
    await expect(reader.read(image, 'image/jpeg')).rejects.toThrow('Chekni o‘qish xizmati noto‘g‘ri sozlangan');

    fetchFn.mockResolvedValueOnce(apiError(429, 'RESOURCE_EXHAUSTED'));
    await expect(reader.read(image, 'image/jpeg')).rejects.toThrow('Xizmat band');

    fetchFn.mockResolvedValueOnce(apiError(400, 'INVALID_ARGUMENT'));
    await expect(reader.read(image, 'image/jpeg')).rejects.toMatchObject({ reason: 'unreadable' });
  });

  it('503 и обрыв сети повторяет, потом сдаётся', async () => {
    jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate'] });
    try {
      fetchFn.mockResolvedValueOnce(json(503, { error: { code: 503, status: 'UNAVAILABLE' } })).mockResolvedValueOnce(answer());
      const ok = reader.read(image, 'image/jpeg');
      await jest.advanceTimersByTimeAsync(5_000);
      expect(await ok).toBe(RECEIPT_JSON);
      expect(fetchFn).toHaveBeenCalledTimes(2);

      fetchFn.mockReset().mockRejectedValue(new TypeError('fetch failed'));
      await expect(reader.read(image, 'image/jpeg')).rejects.toMatchObject({ reason: 'unavailable' });
      expect(fetchFn).toHaveBeenCalledTimes(3);
    } finally {
      jest.useRealTimers();
    }
  });

  describe('запасная модель', () => {
    const withFallback = new GeminiReceiptReader('test-key', ['flash', 'flash-lite'], { fetchFn: fetchFn as unknown as typeof fetch });
    const modelOf = (call: unknown[]) => String(call[0]).match(/models\/(.+):generateContent/)?.[1];
    const apiError = (code: number, status: string) => json(code, { error: { code, status, message: status } });

    it('кончился лимит основной (429) — читает запасная', async () => {
      fetchFn.mockResolvedValueOnce(apiError(429, 'RESOURCE_EXHAUSTED')).mockResolvedValueOnce(answer());
      expect(await withFallback.read(image, 'image/jpeg')).toBe(RECEIPT_JSON);
      expect(fetchFn.mock.calls.map(modelOf)).toEqual(['flash', 'flash-lite']);
    });

    it('основная модель снята (404) — тоже запасная', async () => {
      fetchFn.mockResolvedValueOnce(apiError(404, 'NOT_FOUND')).mockResolvedValueOnce(answer());
      expect(await withFallback.read(image, 'image/jpeg')).toBe(RECEIPT_JSON);
    });

    it('лимит кончился у обеих — «Xizmat band»', async () => {
      fetchFn.mockResolvedValue(apiError(429, 'RESOURCE_EXHAUSTED'));
      await expect(withFallback.read(image, 'image/jpeg')).rejects.toThrow('Xizmat band');
      expect(fetchFn).toHaveBeenCalledTimes(2);
    });

    it('основная долго молчит — параллельно спрашивает запасную, лишний запрос отменяет', async () => {
      const hedging = new GeminiReceiptReader('test-key', ['flash', 'flash-lite'], {
        hedgeAfterMs: 20,
        fetchFn: fetchFn as unknown as typeof fetch,
      });
      let primarySignal: AbortSignal | undefined;
      fetchFn.mockImplementation((url: string, init: RequestInit) => {
        if (modelOf([url]) === 'flash-lite') return Promise.resolve(answer());
        primarySignal = init.signal!;
        // «Зависшая» основная модель: отвечает, только когда её отменят.
        return new Promise((_, reject) => init.signal!.addEventListener('abort', () => reject(new Error('aborted'))));
      });
      expect(await hedging.read(image, 'image/jpeg')).toBe(RECEIPT_JSON);
      expect(fetchFn.mock.calls.map(modelOf)).toEqual(['flash', 'flash-lite']);
      expect(primarySignal?.aborted).toBe(true);
    });

    it('основная ответила 503 — запасная запускается сразу, не дожидаясь таймера', async () => {
      const hedging = new GeminiReceiptReader('test-key', ['flash', 'flash-lite'], {
        hedgeAfterMs: 10_000,
        fetchFn: fetchFn as unknown as typeof fetch,
      });
      fetchFn.mockImplementation((url: string) =>
        Promise.resolve(modelOf([url]) === 'flash-lite' ? answer() : apiError(503, 'UNAVAILABLE')),
      );
      const started = Date.now();
      expect(await hedging.read(image, 'image/jpeg')).toBe(RECEIPT_JSON);
      // Без сигнала ждали бы повтор основной (1 с) или таймер (10 с).
      expect(Date.now() - started).toBeLessThan(500);
      expect(fetchFn.mock.calls.map(modelOf)).toEqual(['flash', 'flash-lite']);
      // Повтор основной после паузы видит отмену и в сеть не идёт.
      await new Promise((resolve) => setTimeout(resolve, 1100));
      expect(fetchFn.mock.calls.map(modelOf)).toEqual(['flash', 'flash-lite']);
    });

    it('основная ответила быстро — запасную не трогает', async () => {
      const hedging = new GeminiReceiptReader('test-key', ['flash', 'flash-lite'], {
        hedgeAfterMs: 50,
        fetchFn: fetchFn as unknown as typeof fetch,
      });
      fetchFn.mockResolvedValue(answer());
      expect(await hedging.read(image, 'image/jpeg')).toBe(RECEIPT_JSON);
      await new Promise((resolve) => setTimeout(resolve, 80));
      expect(fetchFn).toHaveBeenCalledTimes(1);
    });

    it('плохое фото или неверный ключ — запасную не пробует', async () => {
      fetchFn.mockResolvedValueOnce(apiError(400, 'INVALID_ARGUMENT'));
      await expect(withFallback.read(image, 'image/jpeg')).rejects.toMatchObject({ reason: 'unreadable' });
      fetchFn.mockResolvedValueOnce(apiError(403, 'PERMISSION_DENIED'));
      await expect(withFallback.read(image, 'image/jpeg')).rejects.toMatchObject({ reason: 'unavailable' });
      expect(fetchFn).toHaveBeenCalledTimes(2);
    });
  });
});

describe('chooseReader', () => {
  const claude = {} as Anthropic;
  const pick = (env: Record<string, string>, client: Anthropic | null) => chooseReader(new ConfigService(env), client)?.label ?? null;

  it('по умолчанию — Claude, если есть его ключ, иначе Gemini', () => {
    expect(pick({ GEMINI_API_KEY: 'g' }, claude)).toBe('Claude claude-opus-5-5');
    expect(pick({ GEMINI_API_KEY: 'g' }, null)).toBe('Gemini gemini-3.5-flash-lite → gemini-3.5-flash');
    expect(pick({}, null)).toBeNull();
  });

  it('RECEIPT_PROVIDER выбирает явно; модели — из RECEIPT_MODEL и GEMINI_MODEL', () => {
    expect(pick({ RECEIPT_PROVIDER: 'gemini', GEMINI_API_KEY: 'g', GEMINI_MODEL: 'gemini-x', GEMINI_FALLBACK_MODEL: 'gemini-y' }, claude)).toBe(
      'Gemini gemini-x → gemini-y',
    );
    // Пустая запасная — без неё; совпадающая с основной не дублируется.
    expect(pick({ GEMINI_API_KEY: 'g', GEMINI_FALLBACK_MODEL: '' }, null)).toBe('Gemini gemini-3.5-flash-lite');
    expect(pick({ GEMINI_API_KEY: 'g', GEMINI_MODEL: 'm', GEMINI_FALLBACK_MODEL: 'm' }, null)).toBe('Gemini m');
    expect(pick({ RECEIPT_PROVIDER: 'anthropic', RECEIPT_MODEL: 'claude-sonnet-5-5' }, claude)).toBe('Claude claude-sonnet-5-5');
    // Выбран Gemini, а ключа нет — выключено, а не молча Claude.
    expect(pick({ RECEIPT_PROVIDER: 'gemini' }, claude)).toBeNull();
  });

  it('GROQ_API_KEY — Groq запасной у выбранного или единственный', () => {
    expect(pick({ GEMINI_API_KEY: 'g', GROQ_API_KEY: 'q' }, null)).toBe(
      'Gemini gemini-3.5-flash-lite → gemini-3.5-flash → Groq qwen/qwen3.8-27b',
    );
    expect(pick({ GROQ_API_KEY: 'q' }, claude)).toBe('Claude claude-opus-5-5 → Groq qwen/qwen3.8-27b');
    expect(pick({ GROQ_API_KEY: 'q', GROQ_MODEL: 'other' }, null)).toBe('Groq other');
    expect(pick({ RECEIPT_PROVIDER: 'groq', GROQ_API_KEY: 'q', GEMINI_API_KEY: 'g' }, null)).toBe('Groq qwen/qwen3.8-27b');
    expect(pick({ RECEIPT_PROVIDER: 'groq', GEMINI_API_KEY: 'g' }, null)).toBeNull();
  });
});
