import { makeBuckets } from './group-history.service';
import { shareLabel } from './bill-view.service';

describe('makeBuckets', () => {
  // 2026-12-06 02:00 UTC = 07:00 по Ташкенту, воскресенье.
  const now = new Date('2026-12-06T02:00:00Z');

  it('неделя — 7 дней по Ташкенту, последний — сегодня', () => {
    const buckets = makeBuckets('week', now);
    expect(buckets.map((b) => b.label)).toEqual(['Du', 'Se', 'Ch', 'Pa', 'Ju', 'Sh', 'Ya']);
    // Полночь по Ташкенту — 19:00 UTC предыдущего дня.
    expect(buckets[6].from.toISOString()).toBe('2026-12-05T19:00:00.000Z');
    expect(buckets[0].from.toISOString()).toBe('2026-11-29T19:00:00.000Z');
  });

  it('месяц — 4 недели, подписи — даты начала', () => {
    expect(makeBuckets('month', now).map((b) => b.label)).toEqual(['09.11', '16.11', '23.11', '30.11']);
  });

  it('год — 12 календарных месяцев, переход через год', () => {
    const buckets = makeBuckets('year', now);
    expect(buckets.map((b) => b.label)).toEqual(['Yan', 'Fev', 'Mar', 'Apr', 'May', 'Iyn', 'Iyl', 'Avg', 'Sen', 'Okt', 'Noy', 'Dek']);
    expect(buckets[0].from.toISOString()).toBe('2025-12-31T19:00:00.000Z');
  });
});

describe('shareLabel', () => {
  it('один едок — просто название', () => {
    expect(shareLabel('Хаш', 1, 1, 1, 1)).toBe('Хаш');
  });

  it('по штукам: доли в сумме дают количество — «N dona»', () => {
    // Шашлык × 6: 1 + 3 + 2.
    expect([1, 3, 2].map((r) => shareLabel('Шашлык', 6, r, 6, 3))).toEqual([
      'Шашлык 1 dona',
      'Шашлык 3 dona',
      'Шашлык 2 dona',
    ]);
    // Хаш × 2 на двоих поровну — тоже по одной порции.
    expect(shareLabel('Хаш', 2, 1, 2, 2)).toBe('Хаш 1 dona');
  });

  it('иначе — дробь', () => {
    expect(shareLabel('Чай с лимоном', 1, 1, 4, 4)).toBe('Чай с лимоном 1/4');
    expect(shareLabel('Плов', 1, 2, 4, 3)).toBe('Плов 1/2');
    expect(shareLabel('Чай', 3, 1, 5, 5)).toBe('Чай 1/5');
  });
});
