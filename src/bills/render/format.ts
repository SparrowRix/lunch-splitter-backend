/** 296700 → «296 700». Пробел — неразрывный, чтобы сумма не переносилась. */
export function formatMoney(amount: number): string {
  const sign = amount < 0 ? '-' : '';
  return sign + String(Math.abs(amount)).replace(/\B(?=(\d{3})+(?!\d))/g, ' ');
}

const TASHKENT = 'Asia/Tashkent';

/** Дата чека по Ташкенту: «04.12.2026». */
export function formatDate(date: Date): string {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: TASHKENT,
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
  }).formatToParts(date);
  const get = (type: string) => parts.find((p) => p.type === type)!.value;
  return `${get('day')}.${get('month')}.${get('year')}`;
}

/** «15» или «12.5» — без лишних нулей. */
export function formatPercent(percent: number): string {
  return String(Number(percent.toFixed(2)));
}
