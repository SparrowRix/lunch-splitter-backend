/**
 * Делит целое `total` на целые части пропорционально `weights` так, что сумма
 * частей равна `total` ровно (метод наибольших остатков, метод Гамильтона).
 *
 * Каждая часть отличается от точной доли `total * w / Σw` меньше чем на 1.
 * Сначала каждый получает округлённую вниз долю, затем оставшиеся единицы
 * по одной раздаются тем, у кого больше дробный остаток.
 *
 * При равных остатках выигрывает индекс, ближайший к `tieBreakStart` по кругу.
 * Если сдвигать `tieBreakStart` от позиции к позиции, лишний сум при
 * равном делении (чай на троих) не будет всегда доставаться одному человеку.
 *
 * Считает в BigInt: цена × вес и сумма × сервисный сбор могут выйти за 2^53.
 */
export function allocateByLargestRemainder(
  total: number,
  weights: readonly number[],
  tieBreakStart = 0,
): number[] {
  if (!Number.isSafeInteger(total) || total < 0) {
    throw new RangeError(`total must be a non-negative safe integer, got ${total}`);
  }
  if (weights.length === 0) {
    if (total === 0) return [];
    throw new RangeError('cannot allocate a non-zero total between zero weights');
  }
  for (const w of weights) {
    if (!Number.isSafeInteger(w) || w < 0) {
      throw new RangeError(`weights must be non-negative safe integers, got ${w}`);
    }
  }

  const weightSum = weights.reduce((acc, w) => acc + BigInt(w), 0n);
  if (weightSum === 0n) {
    if (total === 0) return weights.map(() => 0);
    throw new RangeError('cannot allocate a non-zero total when all weights are zero');
  }

  const bigTotal = BigInt(total);
  const floors: bigint[] = [];
  const remainders: bigint[] = [];
  let allocated = 0n;
  for (const w of weights) {
    const product = bigTotal * BigInt(w);
    const floor = product / weightSum;
    floors.push(floor);
    remainders.push(product % weightSum);
    allocated += floor;
  }

  const n = weights.length;
  const start = ((tieBreakStart % n) + n) % n;
  const order = weights
    .map((_, index) => index)
    .sort((a, b) => {
      if (remainders[a] !== remainders[b]) return remainders[a] > remainders[b] ? -1 : 1;
      return ((a - start + n) % n) - ((b - start + n) % n);
    });

  // Остаток (total − Σfloor) всегда меньше числа ненулевых весов, поэтому
  // каждая единица уходит участнику с положительным остатком.
  let leftover = Number(bigTotal - allocated);
  const result = floors.map(Number);
  for (const index of order) {
    if (leftover === 0) break;
    result[index] += 1;
    leftover -= 1;
  }
  return result;
}
