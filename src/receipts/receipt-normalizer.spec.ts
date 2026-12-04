import { normalizeReceipt, RawReceipt } from './receipt-normalizer';

const raw = (overrides: Partial<RawReceipt> = {}): RawReceipt => ({
  is_receipt: true,
  items: [
    { name: 'Хаш', quantity: 1, total_price: 45_000 },
    { name: '  Чай   с лимоном ', quantity: 2, total_price: 18_000 },
  ],
  service_fee_percent: 15,
  service_fee_amount: 9_450,
  total: 72_450,
  notes: '',
  ...overrides,
});

describe('normalizeReceipt', () => {
  it('переносит позиции, процент и итог; чистит пробелы в названиях', () => {
    expect(normalizeReceipt(raw())).toEqual({
      items: [
        { name: 'Хаш', quantity: 1, totalPrice: 45_000 },
        { name: 'Чай с лимоном', quantity: 2, totalPrice: 18_000 },
      ],
      serviceFeePercent: 15,
      receiptTotal: 72_450,
      warnings: [],
    });
  });

  it('не чек — пустой результат с пояснением', () => {
    expect(normalizeReceipt(raw({ is_receipt: false }))).toMatchObject({ items: [], warnings: ['Rasmda chek topilmadi'] });
  });

  it('пропускает нечитаемые строки и говорит об этом; округляет суммы и количество', () => {
    const result = normalizeReceipt(
      raw({
        items: [
          { name: 'Норын', quantity: 0.5004, total_price: 24_000.4 },
          { name: 'Компот', quantity: null, total_price: null },
          { name: '', quantity: 1, total_price: 5_000 },
          { name: 'Скидка', quantity: 1, total_price: -3_000 },
          { name: 'Нон', quantity: -2, total_price: 6_000 },
        ],
        total: null,
        service_fee_percent: null,
        service_fee_amount: null,
      }),
    );
    expect(result.items).toEqual([
      { name: 'Норын', quantity: 0.5, totalPrice: 24_000 },
      { name: 'Нон', quantity: 1, totalPrice: 6_000 },
    ]);
    expect(result.warnings).toEqual(['3 ta qatorni o‘qib bo‘lmadi — tekshirib, qo‘lda qo‘shing']);
  });

  it('выводит процент из суммы сбора, если он не напечатан', () => {
    const result = normalizeReceipt(raw({ service_fee_percent: null, service_fee_amount: 9_450 }));
    expect(result.serviceFeePercent).toBe(15);
    expect(result.warnings).toEqual(['Xizmat haqi foizi chekda yo‘q — 15% deb hisoblandi']);
  });

  it('предупреждает, если итог не сходится с процентом', () => {
    const result = normalizeReceipt(raw({ total: 80_000 }));
    expect(result.receiptTotal).toBe(80_000);
    expect(result.warnings[0]).toMatch(/80000.*72450/);
  });

  it('итог меньше суммы позиций не подставляет — иначе расчёт отклонит чек', () => {
    const result = normalizeReceipt(raw({ total: 50_000 }));
    expect(result.receiptTotal).toBeNull();
    expect(result.warnings).toEqual(['Chekdagi jami taomlar yig‘indisidan kam — narxlarni tekshiring']);
  });

  it('процент вне 0–100 игнорирует', () => {
    expect(normalizeReceipt(raw({ service_fee_percent: 150, service_fee_amount: null })).serviceFeePercent).toBeNull();
  });
});
