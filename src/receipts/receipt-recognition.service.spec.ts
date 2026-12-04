import Anthropic from '@anthropic-ai/sdk';
import { ConfigService } from '@nestjs/config';
import { RAW_RECEIPT_JSON_SCHEMA } from './receipt-normalizer';
import { ReceiptRecognitionError, ReceiptRecognitionService } from './receipt-recognition.service';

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

function message(overrides: Record<string, unknown> = {}) {
  return {
    model: 'claude-opus-5-5',
    stop_reason: 'end_turn',
    stop_details: null,
    content: [{ type: 'text', text: RECEIPT_JSON }],
    usage: { input_tokens: 1500, output_tokens: 200 },
    ...overrides,
  };
}

describe('ReceiptRecognitionService', () => {
  const create = jest.fn();
  const client = { beta: { messages: { create } } } as unknown as Anthropic;
  const config = new ConfigService({});
  const service = new ReceiptRecognitionService(config, client);
  const image = Buffer.from('fake-jpeg-bytes');

  beforeEach(() => create.mockReset());

  it('шлёт фото в Claude со схемой ответа и разбирает результат', async () => {
    create.mockResolvedValue(message());
    const result = await service.recognize(image, 'image/jpeg');

    expect(result).toEqual({
      items: [
        { name: 'Хаш', quantity: 1, totalPrice: 45_000 },
        { name: 'Чай', quantity: 1, totalPrice: 12_000 },
      ],
      serviceFeePercent: 15,
      receiptTotal: 65_550,
      warnings: ['AI izohi: Bir qator xira'],
    });

    const params = create.mock.calls[0][0];
    expect(params).toMatchObject({
      model: 'claude-opus-5-5',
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

  it('модель берётся из RECEIPT_MODEL', async () => {
    create.mockResolvedValue(message());
    const custom = new ReceiptRecognitionService(new ConfigService({ RECEIPT_MODEL: 'claude-sonnet-5-5' }), client);
    await custom.recognize(image, 'image/png');
    expect(create.mock.calls[0][0].model).toBe('claude-sonnet-5-5');
  });

  it('без клиента — «не настроено»', async () => {
    const disabled = new ReceiptRecognitionService(config, null);
    expect(disabled.enabled).toBe(false);
    await expect(disabled.recognize(image, 'image/jpeg')).rejects.toMatchObject({ reason: 'unavailable' });
  });

  it.each([
    ['отказ модели', message({ stop_reason: 'refusal', stop_details: { type: 'refusal', category: null } }), 'refused'],
    ['ответ оборван по max_tokens', message({ stop_reason: 'max_tokens' }), 'unreadable'],
    ['не JSON', message({ content: [{ type: 'text', text: 'oops' }] }), 'unreadable'],
    ['JSON не по схеме', message({ content: [{ type: 'text', text: '{"items": 5}' }] }), 'unreadable'],
    ['нет текстового блока', message({ content: [] }), 'unreadable'],
  ])('%s → ReceiptRecognitionError(%s)', async (_, response, reason) => {
    create.mockResolvedValue(response);
    const error = await service.recognize(image, 'image/jpeg').catch((e) => e);
    expect(error).toBeInstanceOf(ReceiptRecognitionError);
    expect(error.reason).toBe(reason);
  });

  it('ошибки API превращаются в понятные причины', async () => {
    const headers = new Headers();
    create.mockRejectedValueOnce(new Anthropic.RateLimitError(429, { type: 'error' }, 'rate limited', headers));
    await expect(service.recognize(image, 'image/jpeg')).rejects.toMatchObject({ reason: 'unavailable' });

    create.mockRejectedValueOnce(new Anthropic.BadRequestError(400, { type: 'error' }, 'bad image', headers));
    await expect(service.recognize(image, 'image/jpeg')).rejects.toMatchObject({ reason: 'unreadable' });

    create.mockRejectedValueOnce(new Anthropic.AuthenticationError(401, { type: 'error' }, 'invalid x-api-key', headers));
    await expect(service.recognize(image, 'image/jpeg')).rejects.toThrow('Chekni o‘qish xizmati noto‘g‘ri sozlangan');

    create.mockRejectedValueOnce(new Anthropic.APIConnectionError({ message: 'timeout' }));
    await expect(service.recognize(image, 'image/jpeg')).rejects.toMatchObject({ reason: 'unavailable' });
  });
});
