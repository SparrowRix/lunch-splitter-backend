import { z } from 'zod';

/**
 * Что модель возвращает по фото чека (structured outputs гарантируют эту форму,
 * но значения всё равно проверяем: модель может ошибиться в цифрах).
 */
export const rawReceiptSchema = z.object({
  is_receipt: z.boolean(),
  items: z.array(
    z.object({
      name: z.string(),
      quantity: z.number().nullable(),
      total_price: z.number().nullable(),
    }),
  ),
  service_fee_percent: z.number().nullable(),
  service_fee_amount: z.number().nullable(),
  total: z.number().nullable(),
  notes: z.string(),
});

export type RawReceipt = z.infer<typeof rawReceiptSchema>;

/** JSON Schema для output_config.format — та же форма, что rawReceiptSchema. */
export const RAW_RECEIPT_JSON_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['is_receipt', 'items', 'service_fee_percent', 'service_fee_amount', 'total', 'notes'],
  properties: {
    is_receipt: { type: 'boolean' },
    items: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['name', 'quantity', 'total_price'],
        properties: {
          name: { type: 'string' },
          quantity: { type: ['number', 'null'] },
          total_price: { type: ['number', 'null'] },
        },
      },
    },
    service_fee_percent: { type: ['number', 'null'] },
    service_fee_amount: { type: ['number', 'null'] },
    total: { type: ['number', 'null'] },
    notes: { type: 'string' },
  },
} as const;

export interface RecognizedItem {
  name: string;
  quantity: number;
  totalPrice: number;
}

export interface RecognizedReceipt {
  items: RecognizedItem[];
  /** Процент обслуживания, если он напечатан или выводится из суммы сбора. */
  serviceFeePercent: number | null;
  /** «Итого к оплате», если оно не меньше суммы позиций. */
  receiptTotal: number | null;
  /** Предупреждения для пользователя (по-узбекски): что стоит проверить руками. */
  warnings: string[];
}

const MAX_ITEMS = 100;
const MAX_PRICE = 1_000_000_000;

/**
 * Превращает ответ модели в данные для формы чека: отбрасывает пустые и
 * нечитаемые строки, округляет суммы до целых сумов, выводит процент из суммы
 * сбора и предупреждает о расхождениях. Решение остаётся за пользователем —
 * форма заполняется, но не отправляется.
 */
export function normalizeReceipt(raw: RawReceipt): RecognizedReceipt {
  const warnings: string[] = [];
  if (!raw.is_receipt) {
    return { items: [], serviceFeePercent: null, receiptTotal: null, warnings: ['Rasmda chek topilmadi'] };
  }

  let skipped = 0;
  const items: RecognizedItem[] = [];
  for (const item of raw.items) {
    const name = item.name.replace(/\s+/g, ' ').trim().slice(0, 120);
    const price = item.total_price === null ? null : Math.round(item.total_price);
    if (!name || price === null || !Number.isFinite(price) || price <= 0 || price > MAX_PRICE) {
      skipped += 1;
      continue;
    }
    const quantity =
      item.quantity !== null && Number.isFinite(item.quantity) && item.quantity > 0 && item.quantity <= 1000
        ? Math.round(item.quantity * 1000) / 1000
        : 1;
    items.push({ name, quantity, totalPrice: price });
  }
  if (items.length > MAX_ITEMS) {
    items.length = MAX_ITEMS;
    warnings.push(`Faqat birinchi ${MAX_ITEMS} ta pozitsiya olindi`);
  }
  if (skipped > 0) warnings.push(`${skipped} ta qatorni o‘qib bo‘lmadi — tekshirib, qo‘lda qo‘shing`);
  if (items.length === 0 && raw.items.length > 0) warnings.push('Taomlar narxini o‘qib bo‘lmadi');

  const subtotal = items.reduce((acc, it) => acc + it.totalPrice, 0);

  let serviceFeePercent: number | null = null;
  if (raw.service_fee_percent !== null && raw.service_fee_percent >= 0 && raw.service_fee_percent <= 100) {
    serviceFeePercent = Math.round(raw.service_fee_percent * 100) / 100;
  } else if (raw.service_fee_amount !== null && raw.service_fee_amount > 0 && subtotal > 0) {
    // Процент не напечатан — выводим из суммы сбора и округляем до 0.5%.
    serviceFeePercent = Math.round((raw.service_fee_amount / subtotal) * 200) / 2;
    warnings.push(`Xizmat haqi foizi chekda yo‘q — ${serviceFeePercent}% deb hisoblandi`);
  }

  let receiptTotal: number | null = null;
  if (raw.total !== null && Number.isFinite(raw.total) && raw.total > 0) {
    const total = Math.round(raw.total);
    if (total < subtotal) {
      warnings.push('Chekdagi jami taomlar yig‘indisidan kam — narxlarni tekshiring');
    } else {
      receiptTotal = total;
      if (serviceFeePercent !== null) {
        const expected = subtotal + Math.round((subtotal * serviceFeePercent) / 100);
        if (Math.abs(expected - total) > Math.max(10, total * 0.005)) {
          warnings.push(
            `Chekdagi jami (${total}) hisoblangandan (${expected}) farq qiladi — biror pozitsiya noto‘g‘ri o‘qilgan bo‘lishi mumkin`,
          );
        }
      }
    }
  }

  return { items, serviceFeePercent, receiptTotal, warnings };
}
