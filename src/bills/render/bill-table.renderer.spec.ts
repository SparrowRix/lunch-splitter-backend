import { BillView } from '../bill-view.service';
import { renderBillTable } from './bill-table.renderer';
import { formatDate, formatMoney, formatPercent } from './format';

describe('format', () => {
  it('разбивает суммы на разряды неразрывным пробелом', () => {
    expect(formatMoney(0)).toBe('0');
    expect(formatMoney(999)).toBe('999');
    expect(formatMoney(296_700)).toBe('296 700');
    expect(formatMoney(1_234_567)).toBe('1 234 567');
  });

  it('показывает дату по Ташкенту', () => {
    expect(formatDate(new Date('2026-12-04T18:59:00Z'))).toBe('04.12.2026');
    expect(formatDate(new Date('2026-12-04T19:00:00Z'))).toBe('05.12.2026');
  });

  it('пишет процент без лишних нулей', () => {
    expect(formatPercent(15)).toBe('15');
    expect(formatPercent(12.5)).toBe('12.5');
  });
});

describe('renderBillTable', () => {
  const view = (count: number): BillView => ({
    billId: 'b',
    groupId: 'g',
    createdAt: new Date('2026-12-04T08:00:00Z'),
    chatId: -100,
    threadId: 1,
    summaryMessageId: null,
    payerName: 'Alisher',
    payerCardNumber: '8600123456789012',
    payerCardHolder: 'ALISHER',
    payerCardBank: 'Kapitalbank',
    subtotal: 100_000,
    serviceFeePercent: 15,
    serviceFeeAmount: 15_000,
    totalAmount: 115_000,
    participants: Array.from({ length: count }, (_, i) => ({
      userId: String(i),
      name: `Ishtirokchi ${i + 1} — Toʻxtayev`,
      telegramId: i,
      isPayer: i === 0,
      dishes: ['Хаш', 'Чай с лимоном 1/4', 'Уйгурский лагман'],
      dishShares: [],
      itemsAmount: 10_000,
      serviceFeeAmount: 1_500,
      amountDue: 11_500,
      status: 'PENDING' as const,
    })),
  });

  it('рисует PNG, высота растёт с числом участников', () => {
    const small = renderBillTable(view(2));
    const large = renderBillTable(view(12));
    const pngSignature = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    expect(small.subarray(0, 8)).toEqual(pngSignature);
    // высота PNG — байты 20..23 заголовка IHDR
    expect(large.readUInt32BE(20)).toBeGreaterThan(small.readUInt32BE(20));
    expect(small.readUInt32BE(16)).toBe(1920);
  });
});
