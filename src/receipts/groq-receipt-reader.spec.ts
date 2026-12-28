import { FallbackReceiptReader } from './fallback-receipt-reader';
import { GroqReceiptReader } from './groq-receipt-reader';
import { RAW_RECEIPT_JSON_SCHEMA } from './receipt-normalizer';
import { READER_ERRORS, RECEIPT_PROMPT, ReceiptReader } from './receipt-reader';

const RECEIPT_JSON = '{"is_receipt":true,"items":[],"service_fee_percent":null,"service_fee_amount":null,"total":null,"notes":""}';
const image = Buffer.from('fake-jpeg-bytes');

describe('GroqReceiptReader', () => {
  const fetchFn = jest.fn();
  const reader = new GroqReceiptReader('groq-key', 'qwen/qwen3.8-27b', { fetchFn: fetchFn as unknown as typeof fetch });
  const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status });
  const answer = (content: string, finish = 'stop') =>
    json(200, { model: 'qwen/qwen3.8-27b', choices: [{ message: { content }, finish_reason: finish }], usage: { prompt_tokens: 1, completion_tokens: 2 } });
  const apiError = (status: number) => json(status, { error: { message: `err ${status}` } });

  beforeEach(() => fetchFn.mockReset());

  it('шлёт фото, промпт и схему в OpenAI-формате; возвращает JSON', async () => {
    fetchFn.mockResolvedValue(answer(RECEIPT_JSON));
    expect(await reader.read(image, 'image/png')).toBe(RECEIPT_JSON);

    const [url, init] = fetchFn.mock.calls[0];
    expect(url).toBe('https://api.groq.com/openai/v1/chat/completions');
    expect(init.headers.authorization).toBe('Bearer groq-key');
    const body = JSON.parse(init.body);
    expect(body.model).toBe('qwen/qwen3.8-27b');
    expect(body.messages[0]).toEqual({ role: 'system', content: RECEIPT_PROMPT });
    expect(body.messages[1].content[0].image_url.url).toBe(`data:image/png;base64,${image.toString('base64')}`);
    expect(body.response_format.json_schema.schema).toEqual(RAW_RECEIPT_JSON_SCHEMA);
    expect(body.reasoning_effort).toBe('none');
  });

  it('убирает рассуждение <think>, если модель его вернула', async () => {
    fetchFn.mockResolvedValue(answer(`<think>hmm</think>\n${RECEIPT_JSON}`));
    expect(await reader.read(image, 'image/jpeg')).toBe(RECEIPT_JSON);
  });

  it.each([
    [401, 'unavailable', 'RECEIPT_MISCONFIGURED'],
    [429, 'unavailable', 'RECEIPT_BUSY'],
    [400, 'unreadable', 'RECEIPT_UNREADABLE_IMAGE'],
    [404, 'unavailable', 'RECEIPT_MISCONFIGURED'],
  ])('HTTP %i → %s (%s)', async (status, reason, code) => {
    fetchFn.mockResolvedValue(apiError(status));
    await expect(reader.read(image, 'image/jpeg')).rejects.toMatchObject({ reason, code });
    expect(fetchFn).toHaveBeenCalledTimes(1);
  });

  it('5xx — один повтор, потом «недоступен»', async () => {
    fetchFn.mockResolvedValueOnce(apiError(503)).mockResolvedValueOnce(answer(RECEIPT_JSON));
    expect(await reader.read(image, 'image/jpeg')).toBe(RECEIPT_JSON);
    fetchFn.mockReset().mockResolvedValue(apiError(503));
    await expect(reader.read(image, 'image/jpeg')).rejects.toMatchObject({ code: 'RECEIPT_DOWN' });
    expect(fetchFn).toHaveBeenCalledTimes(2);
  });

  it('ответ обрезан по длине — tooLong', async () => {
    fetchFn.mockResolvedValue(answer('{"is_rec', 'length'));
    await expect(reader.read(image, 'image/jpeg')).rejects.toMatchObject({ code: 'RECEIPT_TOO_LONG' });
  });
});

describe('FallbackReceiptReader', () => {
  const first = { label: 'A', read: jest.fn() } satisfies ReceiptReader;
  const second = { label: 'B', read: jest.fn() } satisfies ReceiptReader;
  const chain = new FallbackReceiptReader([first, second]);

  beforeEach(() => {
    first.read.mockReset();
    second.read.mockReset().mockResolvedValue('from B');
  });

  it('label — цепочка', () => expect(chain.label).toBe('A → B'));

  it('первый ответил — второй не спрашиваем', async () => {
    first.read.mockResolvedValue('from A');
    expect(await chain.read(image, 'image/jpeg')).toBe('from A');
    expect(second.read).not.toHaveBeenCalled();
  });

  it.each([['перегружен', READER_ERRORS.down()], ['лимит', READER_ERRORS.busy()], ['ключ', READER_ERRORS.misconfigured()]])(
    'первый недоступен (%s) — читает второй',
    async (_, error) => {
      first.read.mockRejectedValue(error);
      expect(await chain.read(image, 'image/jpeg')).toBe('from B');
    },
  );

  it('первый не смог прочитать фото — ошибка его, второй не спрашиваем', async () => {
    first.read.mockRejectedValue(READER_ERRORS.unreadableImage());
    await expect(chain.read(image, 'image/jpeg')).rejects.toMatchObject({ reason: 'unreadable' });
    expect(second.read).not.toHaveBeenCalled();
  });

  it('оба недоступны — ошибка последнего', async () => {
    first.read.mockRejectedValue(READER_ERRORS.down());
    second.read.mockRejectedValue(READER_ERRORS.busy());
    await expect(chain.read(image, 'image/jpeg')).rejects.toMatchObject({ code: 'RECEIPT_BUSY' });
  });
});
