import { makeBuckets } from './group-history.service';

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
