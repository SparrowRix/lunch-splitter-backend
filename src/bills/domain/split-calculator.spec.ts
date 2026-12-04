import { splitBill, SplitInput } from './split-calculator';
import { SplitValidationError } from './split-validation.error';

const eaters = (...keys: string[]) => keys.map((participantKey) => ({ participantKey }));

/** Обед из ТЗ: четыре человека, общие лепёшки, чай и долма. */
const lunch: SplitInput = {
  serviceFeePercent: 15,
  items: [
    { name: 'Патыр', totalPrice: 12_000, shares: eaters('ali', 'bek', 'dilya') },
    { name: 'Чай с лимоном', totalPrice: 18_000, shares: eaters('ali', 'bek', 'dilya', 'jasur') },
    { name: 'Хаш', totalPrice: 45_000, shares: eaters('ali') },
    { name: 'Уйгурский лагман', totalPrice: 42_000, shares: eaters('bek') },
    { name: 'Норын', totalPrice: 48_000, shares: eaters('dilya') },
    { name: 'Гушт сай', totalPrice: 55_000, shares: eaters('jasur') },
    { name: 'Ток дулма', totalPrice: 38_000, shares: eaters('dilya', 'jasur') },
  ],
};

const byKey = (result: ReturnType<typeof splitBill>) =>
  Object.fromEntries(result.participants.map((p) => [p.participantKey, p]));

describe('splitBill', () => {
  it('считает обед из ТЗ: доли, 15% и итог', () => {
    const result = splitBill(lunch);

    expect(result.subtotal).toBe(258_000);
    expect(result.serviceFeeAmount).toBe(38_700);
    expect(result.totalAmount).toBe(296_700);
    expect(result.totalDifference).toBe(0);

    const p = byKey(result);
    // ali: патыр 4000 + чай 4500 + хаш 45000
    expect(p.ali).toMatchObject({ itemsAmount: 53_500, serviceFeeAmount: 8_025, totalDue: 61_525 });
    // bek: 4000 + 4500 + 42000
    expect(p.bek).toMatchObject({ itemsAmount: 50_500, serviceFeeAmount: 7_575, totalDue: 58_075 });
    // dilya: 4000 + 4500 + 48000 + 19000
    expect(p.dilya).toMatchObject({ itemsAmount: 75_500, serviceFeeAmount: 11_325, totalDue: 86_825 });
    // jasur: 4500 + 55000 + 19000
    expect(p.jasur).toMatchObject({ itemsAmount: 78_500, serviceFeeAmount: 11_775, totalDue: 90_275 });
  });

  it('возвращает участников в порядке появления и их доли по позициям', () => {
    const result = splitBill(lunch);
    expect(result.participants.map((p) => p.participantKey)).toEqual(['ali', 'bek', 'dilya', 'jasur']);
    expect(byKey(result).jasur.shares).toEqual([
      { itemIndex: 1, ratio: 1, amount: 4_500 },
      { itemIndex: 5, ratio: 1, amount: 55_000 },
      { itemIndex: 6, ratio: 1, amount: 19_000 },
    ]);
  });

  it('сумма к оплате сходится с итогом при неделящихся ценах', () => {
    const result = splitBill({
      serviceFeePercent: 15,
      items: [
        { name: 'Чай', totalPrice: 10_000, shares: eaters('a', 'b', 'c') },
        { name: 'Нон', totalPrice: 7_001, shares: eaters('a', 'b', 'c') },
        { name: 'Салат', totalPrice: 23_333, shares: eaters('b', 'c') },
      ],
    });
    const sum = (f: (p: (typeof result.participants)[number]) => number) =>
      result.participants.reduce((acc, p) => acc + f(p), 0);

    expect(sum((p) => p.itemsAmount)).toBe(result.subtotal);
    expect(sum((p) => p.serviceFeeAmount)).toBe(result.serviceFeeAmount);
    expect(sum((p) => p.totalDue)).toBe(result.totalAmount);
    expect(result.totalAmount).toBe(40_334 + 6_050);
  });

  it('лишний сум от равного деления разных позиций достаётся по очереди', () => {
    const result = splitBill({
      serviceFeePercent: 0,
      items: [
        { name: 'Чай', totalPrice: 10, shares: eaters('a', 'b', 'c') },
        { name: 'Нон', totalPrice: 10, shares: eaters('a', 'b', 'c') },
        { name: 'Сок', totalPrice: 10, shares: eaters('a', 'b', 'c') },
      ],
    });
    expect(result.participants.map((p) => p.itemsAmount)).toEqual([10, 10, 10]);
  });

  it('делит позицию по весам долей', () => {
    const result = splitBill({
      serviceFeePercent: 10,
      items: [
        {
          name: 'Патыр ×3',
          totalPrice: 18_000,
          shares: [
            { participantKey: 'a', ratio: 2 },
            { participantKey: 'b', ratio: 1 },
          ],
        },
      ],
    });
    const p = byKey(result);
    expect(p.a).toMatchObject({ itemsAmount: 12_000, serviceFeeAmount: 1_200, totalDue: 13_200 });
    expect(p.b).toMatchObject({ itemsAmount: 6_000, serviceFeeAmount: 600, totalDue: 6_600 });
  });

  it('округляет сбор по проценту половиной вверх и принимает дробный процент', () => {
    const result = splitBill({
      serviceFeePercent: 12.5,
      items: [{ name: 'Плов', totalPrice: 1_004, shares: eaters('a') }],
    });
    // 1004 × 12.5% = 125.5 → 126
    expect(result.serviceFeeAmount).toBe(126);
    expect(result.totalAmount).toBe(1_130);
  });

  it('берёт итог из чека, если он отличается от расчётного, и сообщает разницу', () => {
    const result = splitBill({ ...lunch, receiptTotal: 296_800 });
    expect(result.totalAmount).toBe(296_800);
    expect(result.serviceFeeAmount).toBe(38_800);
    expect(result.expectedTotal).toBe(296_700);
    expect(result.totalDifference).toBe(100);
    expect(result.participants.reduce((acc, p) => acc + p.totalDue, 0)).toBe(296_800);
  });

  it('без сбора каждый платит только за свои блюда', () => {
    const result = splitBill({ ...lunch, serviceFeePercent: 0 });
    expect(result.serviceFeeAmount).toBe(0);
    expect(result.participants.every((p) => p.serviceFeeAmount === 0)).toBe(true);
  });

  describe('проверка входа', () => {
    const one = (overrides: Partial<SplitInput> = {}): SplitInput => ({
      serviceFeePercent: 15,
      items: [{ name: 'Хаш', totalPrice: 45_000, shares: eaters('a') }],
      ...overrides,
    });

    it.each<[string, SplitInput]>([
      ['пустой чек', one({ items: [] })],
      ['позиция без едоков', one({ items: [{ name: 'Хаш', totalPrice: 45_000, shares: [] }] })],
      ['отрицательная цена', one({ items: [{ name: 'Скидка', totalPrice: -1, shares: eaters('a') }] })],
      ['дробная цена', one({ items: [{ name: 'Хаш', totalPrice: 100.5, shares: eaters('a') }] })],
      ['нулевой чек', one({ items: [{ name: 'Вода', totalPrice: 0, shares: eaters('a') }] })],
      ['участник дважды в позиции', one({ items: [{ name: 'Чай', totalPrice: 100, shares: eaters('a', 'a') }] })],
      [
        'нулевой вес доли',
        one({ items: [{ name: 'Чай', totalPrice: 100, shares: [{ participantKey: 'a', ratio: 0 }] }] }),
      ],
      ['процент больше 100', one({ serviceFeePercent: 101 })],
      ['отрицательный процент', one({ serviceFeePercent: -1 })],
      ['три знака в проценте', one({ serviceFeePercent: 12.345 })],
      ['итог меньше суммы позиций', one({ receiptTotal: 44_999 })],
      ['дробный итог', one({ receiptTotal: 51_750.5 })],
    ])('%s → ошибка', (_, input) => {
      expect(() => splitBill(input)).toThrow(SplitValidationError);
    });
  });

  it('на случайных чеках суммы сходятся, а доли отличаются от точных меньше чем на сум', () => {
    let seed = 42;
    const random = (max: number) => {
      seed = (seed * 1_103_515_245 + 12_345) % 2_147_483_648;
      return seed % max;
    };
    const people = ['a', 'b', 'c', 'd', 'e', 'f', 'g'];

    for (let run = 0; run < 500; run++) {
      const items = Array.from({ length: 1 + random(10) }, (_, i) => {
        const eatersCount = 1 + random(people.length);
        const start = random(people.length);
        return {
          name: `item${i}`,
          totalPrice: 1 + random(150_000),
          shares: Array.from({ length: eatersCount }, (_, k) => ({
            participantKey: people[(start + k) % people.length],
            ratio: 1 + random(3),
          })),
        };
      });
      const input: SplitInput = { serviceFeePercent: random(2_001) / 100, items };
      const result = splitBill(input);

      const sum = (f: (p: (typeof result.participants)[number]) => number) =>
        result.participants.reduce((acc, p) => acc + f(p), 0);
      expect(sum((p) => p.itemsAmount)).toBe(result.subtotal);
      expect(sum((p) => p.serviceFeeAmount)).toBe(result.serviceFeeAmount);
      expect(sum((p) => p.totalDue)).toBe(result.totalAmount);

      items.forEach((item, itemIndex) => {
        const ratioSum = item.shares.reduce((acc, s) => acc + s.ratio, 0);
        const amounts = result.participants.flatMap((p) => p.shares.filter((s) => s.itemIndex === itemIndex));
        expect(amounts.reduce((acc, s) => acc + s.amount, 0)).toBe(item.totalPrice);
        for (const s of amounts) {
          expect(Math.abs(s.amount - (item.totalPrice * s.ratio) / ratioSum)).toBeLessThan(1);
        }
      });
      for (const p of result.participants) {
        expect(p.serviceFeeAmount).toBeGreaterThanOrEqual(0);
        const exactFee = (p.itemsAmount * result.serviceFeeAmount) / result.subtotal;
        expect(Math.abs(p.serviceFeeAmount - exactFee)).toBeLessThan(1);
      }
    }
  });
});
