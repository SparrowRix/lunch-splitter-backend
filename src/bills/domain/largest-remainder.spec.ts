import { allocateByLargestRemainder } from './largest-remainder';

describe('allocateByLargestRemainder', () => {
  it('делит поровну без остатка', () => {
    expect(allocateByLargestRemainder(9000, [1, 1, 1])).toEqual([3000, 3000, 3000]);
  });

  it('раздаёт остаток по одной единице, сумма сходится', () => {
    const parts = allocateByLargestRemainder(10, [1, 1, 1]);
    expect(parts).toEqual([4, 3, 3]);
    expect(parts.reduce((a, b) => a + b)).toBe(10);
  });

  it('при равных остатках начинает с tieBreakStart и идёт по кругу', () => {
    expect(allocateByLargestRemainder(10, [1, 1, 1], 1)).toEqual([3, 4, 3]);
    expect(allocateByLargestRemainder(11, [1, 1, 1], 2)).toEqual([4, 3, 4]);
    expect(allocateByLargestRemainder(10, [1, 1, 1], 5)).toEqual([3, 3, 4]);
  });

  it('больший остаток важнее порядка', () => {
    // точные доли: 3.33…, 6.66… → остаток у второго больше
    expect(allocateByLargestRemainder(10, [1, 2])).toEqual([3, 7]);
  });

  it('учитывает веса', () => {
    expect(allocateByLargestRemainder(9000, [2, 1])).toEqual([6000, 3000]);
  });

  it('нулевой вес получает ноль', () => {
    expect(allocateByLargestRemainder(100, [0, 1, 1])).toEqual([0, 50, 50]);
    expect(allocateByLargestRemainder(101, [0, 1, 1])).toEqual([0, 51, 50]);
  });

  it('ноль на ноль весов — пустой результат, иначе ошибка', () => {
    expect(allocateByLargestRemainder(0, [])).toEqual([]);
    expect(allocateByLargestRemainder(0, [0, 0])).toEqual([0, 0]);
    expect(() => allocateByLargestRemainder(1, [])).toThrow(RangeError);
    expect(() => allocateByLargestRemainder(1, [0, 0])).toThrow(RangeError);
  });

  it('не принимает дробные и отрицательные значения', () => {
    expect(() => allocateByLargestRemainder(1.5, [1])).toThrow(RangeError);
    expect(() => allocateByLargestRemainder(-1, [1])).toThrow(RangeError);
    expect(() => allocateByLargestRemainder(1, [-1, 2])).toThrow(RangeError);
  });

  it('не теряет точность на больших числах', () => {
    const total = 9_007_199_254_740_000;
    const parts = allocateByLargestRemainder(total, [3, 7, 1_000_003]);
    expect(parts.reduce((a, b) => a + b)).toBe(total);
  });
});
