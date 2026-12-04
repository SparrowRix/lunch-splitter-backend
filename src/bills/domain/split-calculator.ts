import { allocateByLargestRemainder } from './largest-remainder';
import { SplitValidationError } from './split-validation.error';

export interface SplitShareInput {
  /** Идентификатор участника в рамках расчёта (userId или ключ гостя). */
  participantKey: string;
  /** Целый вес доли; 1 по умолчанию = поровну с остальными едоками позиции. */
  ratio?: number;
}

export interface SplitItemInput {
  name: string;
  /** Цена строки чека целиком (количество × цена за единицу), в сумах. */
  totalPrice: number;
  shares: readonly SplitShareInput[];
}

export interface SplitInput {
  items: readonly SplitItemInput[];
  /** Процент обслуживания, например 15 или 12.5 (не больше двух знаков после запятой). */
  serviceFeePercent: number;
  /**
   * «Итого к оплате» из чека. Если задано, это и есть итоговая сумма, а сервисный
   * сбор = total − subtotal: заведение может округлить сбор по-своему, а участники
   * должны в сумме вернуть ровно то, что заплатил плательщик. Если не задано,
   * сбор = round(subtotal × percent / 100).
   */
  receiptTotal?: number;
}

export interface ItemShareResult {
  itemIndex: number;
  ratio: number;
  amount: number;
}

export interface ParticipantSplit {
  participantKey: string;
  /** Сумма долей в блюдах. */
  itemsAmount: number;
  /** Доля сервисного сбора, пропорциональная itemsAmount. */
  serviceFeeAmount: number;
  /** К оплате = itemsAmount + serviceFeeAmount. */
  totalDue: number;
  shares: ItemShareResult[];
}

export interface SplitResult {
  subtotal: number;
  serviceFeeAmount: number;
  totalAmount: number;
  /** subtotal + round(subtotal × percent / 100): что ожидалось по проценту. */
  expectedTotal: number;
  /** receiptTotal − expectedTotal; не ноль, если чек не сходится с процентом (стоит показать в UI). */
  totalDifference: number;
  /** Участники в порядке первого появления в позициях. */
  participants: ParticipantSplit[];
}

/**
 * Делит чек между участниками. Все суммы — целые сумы. Гарантии:
 *  - доли каждой позиции в сумме дают её цену;
 *  - Σ itemsAmount = subtotal, Σ serviceFeeAmount = сбор, Σ totalDue = totalAmount;
 *  - каждая доля отличается от точной меньше чем на 1 сум.
 *
 * Сбор делится пропорционально уже округлённым itemsAmount, поэтому в таблице
 * у каждого видно ровно «блюда + их процент».
 */
export function splitBill(input: SplitInput): SplitResult {
  const feeBasisPoints = validate(input);

  const participantKeys: string[] = [];
  const indexByKey = new Map<string, number>();
  for (const item of input.items) {
    for (const share of item.shares) {
      if (!indexByKey.has(share.participantKey)) {
        indexByKey.set(share.participantKey, participantKeys.length);
        participantKeys.push(share.participantKey);
      }
    }
  }

  const itemsAmounts = participantKeys.map(() => 0);
  const sharesByParticipant: ItemShareResult[][] = participantKeys.map(() => []);

  input.items.forEach((item, itemIndex) => {
    const ratios = item.shares.map((s) => s.ratio ?? 1);
    // Сдвиг тай-брейка по номеру позиции: лишний сум от равного деления
    // достаётся участникам по очереди, а не всегда первому.
    const amounts = allocateByLargestRemainder(item.totalPrice, ratios, itemIndex);
    item.shares.forEach((share, i) => {
      const p = indexByKey.get(share.participantKey)!;
      itemsAmounts[p] += amounts[i];
      sharesByParticipant[p].push({ itemIndex, ratio: ratios[i], amount: amounts[i] });
    });
  });

  const subtotal = input.items.reduce((acc, item) => acc + item.totalPrice, 0);
  const expectedFee = roundHalfUpDiv(BigInt(subtotal) * BigInt(feeBasisPoints), 10_000n);
  const expectedTotal = subtotal + expectedFee;
  const totalAmount = input.receiptTotal ?? expectedTotal;
  const serviceFeeAmount = totalAmount - subtotal;

  const fees =
    subtotal === 0
      ? itemsAmounts.map(() => 0)
      : allocateByLargestRemainder(serviceFeeAmount, itemsAmounts);

  return {
    subtotal,
    serviceFeeAmount,
    totalAmount,
    expectedTotal,
    totalDifference: totalAmount - expectedTotal,
    participants: participantKeys.map((participantKey, p) => ({
      participantKey,
      itemsAmount: itemsAmounts[p],
      serviceFeeAmount: fees[p],
      totalDue: itemsAmounts[p] + fees[p],
      shares: sharesByParticipant[p],
    })),
  };
}

/** Проверяет вход и возвращает процент сбора в базисных пунктах (15% → 1500). */
function validate(input: SplitInput): number {
  if (input.items.length === 0) {
    throw new SplitValidationError('В чеке нет ни одной позиции');
  }

  input.items.forEach((item, index) => {
    const label = `Позиция ${index + 1} («${item.name}»)`;
    if (!Number.isSafeInteger(item.totalPrice) || item.totalPrice < 0) {
      throw new SplitValidationError(`${label}: цена должна быть целым неотрицательным числом сумов`);
    }
    if (item.shares.length === 0) {
      throw new SplitValidationError(`${label}: не выбрано, кто её ел`);
    }
    const seen = new Set<string>();
    for (const share of item.shares) {
      if (seen.has(share.participantKey)) {
        throw new SplitValidationError(`${label}: участник указан дважды`);
      }
      seen.add(share.participantKey);
      const ratio = share.ratio ?? 1;
      if (!Number.isSafeInteger(ratio) || ratio < 1) {
        throw new SplitValidationError(`${label}: вес доли должен быть целым числом от 1`);
      }
    }
  });

  const subtotal = input.items.reduce((acc, item) => acc + item.totalPrice, 0);
  if (!Number.isSafeInteger(subtotal) || subtotal === 0) {
    throw new SplitValidationError('Сумма позиций чека должна быть больше нуля');
  }

  const percent = input.serviceFeePercent;
  const basisPoints = Math.round(percent * 100);
  if (!Number.isFinite(percent) || percent < 0 || percent > 100 || Math.abs(percent * 100 - basisPoints) > 1e-6) {
    throw new SplitValidationError('Процент обслуживания должен быть от 0 до 100, не больше двух знаков после запятой');
  }

  if (input.receiptTotal !== undefined) {
    if (!Number.isSafeInteger(input.receiptTotal)) {
      throw new SplitValidationError('Итог чека должен быть целым числом сумов');
    }
    if (input.receiptTotal < subtotal) {
      throw new SplitValidationError(
        `Итог чека (${input.receiptTotal}) меньше суммы позиций (${subtotal}): проверьте цены`,
      );
    }
  }

  return basisPoints;
}

function roundHalfUpDiv(numerator: bigint, denominator: bigint): number {
  return Number((numerator * 2n + denominator) / (denominator * 2n));
}
