import { BillView, BillViewParticipant } from '../bills/bill-view.service';
import {
  buildBillCaption,
  buildMyAmountMessage,
  buildPaidReceipt,
  CAPTION_LIMIT,
  cardCopyButton,
  CONFIRM_MESSAGES,
  confirmMessage,
  myAmountCallbackData,
  myAmountStartPayload,
  PAY_BUTTON_DONE,
  PAY_BUTTON_PENDING,
  paidCallbackData,
  payButton,
  parseMyAmountCallbackData,
  parseMyAmountStartPayload,
  parsePaidCallbackData,
} from './bill-caption';

const participant = (name: string, overrides: Partial<BillViewParticipant> = {}): BillViewParticipant => ({
  userId: name,
  name,
  telegramId: 1,
  isPayer: false,
  dishes: [],
  dishShares: [],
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

const MANTI_AND_NON = [{ name: 'Manti' }, { name: 'Non', fraction: '1/3' }];
const BILL_ID = '3f2b8c1e-5d4a-4b7e-9c1d-2a3b4c5d6e7f';

describe('личные сообщения на языке человека', () => {
  const me = participant('Bek', { status: 'PAID', amountDue: 19_167, dishShares: [{ name: 'Шашлык', pieces: 3 }] });
  const bill = view([participant('Ali', { isPayer: true, status: 'PAID' }), me]);

  it('квитанция: русский и английский', () => {
    const ru = buildPaidReceipt(bill, me, 'ru');
    expect(ru).toContain('✅ <b>Ваша оплата подтверждена</b>');
    expect(ru).toContain('Кому: <b>Ali &lt;boss&gt;</b> (8600 1234 5678 9012)');
    expect(ru).toContain('За что: обед 05.12.2026 — Шашлык 3 шт.');
    expect(ru).toMatch(/Сколько: <b>19.167 сум<\/b>/);
    const en = buildPaidReceipt(bill, me, 'en');
    expect(en).toContain('For: lunch on 05.12.2026 — Шашлык 3 pcs');
    expect(en).toMatch(/Amount: <b>19.167 UZS<\/b>/);
    // По умолчанию — узбекский.
    expect(buildPaidReceipt(bill, me)).toContain('Шашлык 3 dona');
  });

  it('своя сумма: текст на языке, копируются те же цифры', () => {
    const ru = buildMyAmountMessage(bill, me, 'ru');
    expect(ru.text).toContain('🍽 <b>Счёт за обед</b> · 05.12.2026');
    expect(ru.text).toMatch(/Ваша доля: <b>19.167 сум<\/b>/);
    expect(ru.amountButton.copy).toBe('19167');
    expect(ru.amountButton.text).toMatch(/^📋 19.167 сум$/);
    expect(buildMyAmountMessage(bill, me, 'en').text).toMatch(/Your share: <b>19.167 UZS<\/b>/);
  });

  it('кнопка «To‘ladim» и ответ на нажатие', () => {
    expect(payButton(BILL_ID, false).text).toBe(PAY_BUTTON_PENDING);
    expect(payButton(BILL_ID, true).text).toBe(PAY_BUTTON_DONE);
    expect(payButton(BILL_ID, false, 'ru').text).toBe('⛔ Оплатил');
    expect(payButton(BILL_ID, true, 'en')).toMatchObject({ text: '✅ I paid', callback_data: paidCallbackData(BILL_ID) });
    expect(confirmMessage('CONFIRMED', 'ru')).toBe('✅ Оплата подтверждена. Спасибо!');
    expect(confirmMessage('CONFIRMED')).toBe(CONFIRM_MESSAGES.CONFIRMED);
  });
});

describe('buildBillCaption', () => {
  it('показывает плательщика, карту (текстом, не <code>), итог и каждого участника строкой', () => {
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
        '💳 <b>Ali &lt;boss&gt;</b>: 8600 1234 5678 9012',
        'Jami: <b>172 500 so‘m</b>',
        '',
        '⛔ Bek — 57 500',
        '⛔ Mehmon Timur (mehmon) — 10 350',
        '',
        'To‘ladi: 0/2. Pulni o‘tkazgach, «To‘ladim» tugmasini bosing.',
      ].join('\n'),
    );
  });

  it('⛔ — ещё должен, ✅ — перевёл, порядок как в таблице; плательщика не считает', () => {
    const caption = buildBillCaption(
      view([participant('Ali', { isPayer: true, status: 'PAID' }), participant('Bek', { status: 'PAID' }), participant('Dilya')]),
    );
    expect(caption).toContain('✅ Bek — 57 500\n⛔ Dilya — 57 500');
    expect(caption).toContain('To‘ladi: 1/2.');
    expect(caption).not.toContain('Ali —');
  });

  it('когда заплатили все — все с ✅ и поздравление', () => {
    const caption = buildBillCaption(
      view([participant('Ali', { isPayer: true, status: 'PAID' }), participant('Bek', { status: 'PAID' })]),
    );
    expect(caption).toContain('✅ Bek — 57 500');
    expect(caption.endsWith('🎉 Hamma to‘ladi!')).toBe(true);
  });

  it('укладывается в лимит Telegram, сокращая список должников', () => {
    const many = Array.from({ length: 60 }, (_, i) => participant(`Ishtirokchi raqam ${i + 1}`));
    const caption = buildBillCaption(view(many));
    expect(caption.length).toBeLessThanOrEqual(CAPTION_LIMIT);
    expect(caption).toMatch(/va yana \d+ kishi/);
  });

  it('при сокращении оплативших сводит в одну строку, должников оставляет', () => {
    const many = Array.from({ length: 60 }, (_, i) =>
      participant(`Ishtirokchi raqam ${i + 1}`, { status: i < 30 ? 'PAID' : 'PENDING' }),
    );
    const caption = buildBillCaption(view(many));
    expect(caption.length).toBeLessThanOrEqual(CAPTION_LIMIT);
    expect(caption).toContain('✅ To‘lagan: 30 kishi');
    expect(caption).toContain('⛔ Ishtirokchi raqam 31 —');
    expect(caption).not.toContain('✅ Ishtirokchi');
  });
});

describe('квитанция после «To‘ladim»', () => {
  it('кому, за что и сколько', () => {
    const me = participant('Bek', { status: 'PAID', amountDue: 19_167, dishShares: MANTI_AND_NON });
    expect(buildPaidReceipt(view([participant('Ali <boss>', { isPayer: true, status: 'PAID' }), me]), me)).toBe(
      [
        '✅ <b>To‘lovingiz tasdiqlandi</b>',
        '',
        'Kimga: <b>Ali &lt;boss&gt;</b> (8600 1234 5678 9012)',
        'Nima uchun: tushlik 05.12.2026 — Manti, Non 1/3',
        'Qancha: <b>19 167 so‘m</b>',
      ].join('\n'),
    );
  });
});

describe('кнопки копирования и «Mening summam»', () => {
  it('карта: надпись с пробелами, копируются только цифры; без карты — нет кнопки', () => {
    expect(cardCopyButton('8600123456789012')).toEqual({ text: '💳 8600 1234 5678 9012', copy: '8600123456789012' });
    expect(cardCopyButton(null)).toBeNull();
  });

  it('личное сообщение: своя сумма и карта копируются без пробелов', () => {
    const me = participant('Ummu', { amountDue: 34_650, dishShares: MANTI_AND_NON });
    const message = buildMyAmountMessage(view([participant('Ali', { isPayer: true, status: 'PAID' }), me]), me);
    expect(message.text).toContain('Sizning ulushingiz: <b>34 650 so‘m</b>');
    expect(message.text).toContain('<i>Manti, Non 1/3</i>');
    expect(message.text).toContain('💳 Ali &lt;boss&gt;: 8600 1234 5678 9012');
    expect(message.amountButton).toEqual({ text: '📋 34 650 so‘m', copy: '34650' });
    expect(message.cardButton).toEqual({ text: '💳 8600 1234 5678 9012', copy: '8600123456789012' });
    expect(message.text).toContain('kartani pastdagi tugmalar bilan nusxalang');
  });

  it('чек без карты: в личном сообщении нет кнопки карты и подсказка другая', () => {
    const me = participant('Ummu', { amountDue: 34_650 });
    const bill = { ...view([participant('Ali', { isPayer: true, status: 'PAID' }), me]), payerCardNumber: null };
    const message = buildMyAmountMessage(bill, me);
    expect(message.cardButton).toBeNull();
    expect(message.text).toContain('💳 Ali &lt;boss&gt;\n');
    expect(message.text).toContain('Karta raqami yo‘q');
    expect(message.text).not.toContain('nusxalang');
  });

  it('замаскированная карта: видны последние 4 цифры, кнопки копирования нет', () => {
    const me = participant('Ummu', { amountDue: 34_650 });
    const bill = { ...view([participant('Ali', { isPayer: true, status: 'PAID' }), me]), payerCardNumber: '************9012' };
    expect(cardCopyButton('************9012')).toBeNull();
    const message = buildMyAmountMessage(bill, me);
    expect(message.text).toContain('💳 Ali &lt;boss&gt;: •••• 9012');
    expect(message.text).toContain('Karta raqami yo‘q');
    expect(buildBillCaption(bill)).toContain('•••• 9012');
  });

  it('callback_data и параметр /start укладываются в лимиты и читаются обратно', () => {
    const billId = '3f2b8c1e-5d4a-4b7e-9c1d-2a3b4c5d6e7f';
    expect(Buffer.byteLength(myAmountCallbackData(billId))).toBeLessThanOrEqual(64);
    expect(parseMyAmountCallbackData(myAmountCallbackData(billId))).toBe(billId);
    expect(parseMyAmountCallbackData(paidCallbackData(billId))).toBeNull();
    // Параметр start: до 64 символов из A-Z a-z 0-9 _ -.
    expect(myAmountStartPayload(billId)).toMatch(/^[\w-]{1,64}$/);
    expect(parseMyAmountStartPayload(myAmountStartPayload(billId))).toBe(billId);
    expect(parseMyAmountStartPayload(undefined)).toBeNull();
    expect(parseMyAmountStartPayload('hello')).toBeNull();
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
