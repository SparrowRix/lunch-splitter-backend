import { BillView, BillViewParticipant } from '../bills/bill-view.service';
import { buildBillCaption, CAPTION_LIMIT, paidCallbackData, parsePaidCallbackData } from './bill-caption';

const participant = (name: string, overrides: Partial<BillViewParticipant> = {}): BillViewParticipant => ({
  userId: name,
  name,
  telegramId: 1,
  isPayer: false,
  dishes: [],
  itemsAmount: 50_000,
  serviceFeeAmount: 7_500,
  amountDue: 57_500,
  status: 'PENDING',
  ...overrides,
});

const view = (participants: BillViewParticipant[]): BillView => ({
  billId: 'b',
  groupId: 'g',
  createdAt: new Date('2026-12-04T20:30:00Z'), // по Ташкенту уже 05.12
  chatId: -100,
  threadId: 7,
  summaryMessageId: null,
  payerName: 'Ali <boss>',
  payerCardNumber: '8600123456789012',
  payerCardHolder: null,
  payerCardBank: null,
  subtotal: 150_000,
  serviceFeePercent: 15,
  serviceFeeAmount: 22_500,
  totalAmount: 172_500,
  participants,
});

describe('buildBillCaption', () => {
  it('показывает плательщика, карту для копирования, итог и кто сколько должен', () => {
    const caption = buildBillCaption(
      view([
        participant('Ali <boss>', { isPayer: true, status: 'PAID' }),
        participant('Bek'),
        participant('Mehmon Timur', { telegramId: null, amountDue: 10_350 }),
      ]),
    );
    expect(caption).toBe(
      [
        '🍽 <b>Tushlik hisobi</b> · 05.12.2026',
        '💳 <b>Ali &lt;boss&gt;</b>: <code>8600 1234 5678 9012</code>',
        'Jami: <b>172 500 so‘m</b>',
        '',
        '⏳ Kutilmoqda: Bek — 57 500, Mehmon Timur (mehmon) — 10 350',
        '',
        'Pulni o‘tkazgach, «To‘ladim» tugmasini bosing.',
      ].join('\n'),
    );
  });

  it('отделяет оплативших от ожидающих; плательщика не считает', () => {
    const caption = buildBillCaption(
      view([participant('Ali', { isPayer: true, status: 'PAID' }), participant('Bek', { status: 'PAID' }), participant('Dilya')]),
    );
    expect(caption).toContain('✅ To‘ladi (1/2): Bek');
    expect(caption).toContain('⏳ Kutilmoqda: Dilya — 57 500');
  });

  it('когда заплатили все — поздравляет', () => {
    const caption = buildBillCaption(
      view([participant('Ali', { isPayer: true, status: 'PAID' }), participant('Bek', { status: 'PAID' })]),
    );
    expect(caption.endsWith('🎉 Hamma to‘ladi!')).toBe(true);
  });

  it('укладывается в лимит Telegram, сокращая список должников', () => {
    const many = Array.from({ length: 60 }, (_, i) => participant(`Ishtirokchi raqam ${i + 1}`));
    const caption = buildBillCaption(view(many));
    expect(caption.length).toBeLessThanOrEqual(CAPTION_LIMIT);
    expect(caption).toMatch(/va yana \d+ kishi/);
  });
});

describe('callback data кнопки «To‘ladim»', () => {
  const billId = '3f2b8c1e-5d4a-4b7e-9c1d-2a3b4c5d6e7f';

  it('укладывается в 64 байта и читается обратно', () => {
    const data = paidCallbackData(billId);
    expect(Buffer.byteLength(data)).toBeLessThanOrEqual(64);
    expect(parsePaidCallbackData(data)).toBe(billId);
  });

  it.each([undefined, '', 'paid:', 'paid:not-a-uuid', `other:${billId}`])('«%s» — не наша кнопка', (data) => {
    expect(parsePaidCallbackData(data)).toBeNull();
  });
});
