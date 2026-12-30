import { BadRequestException, PipeTransform } from '@nestjs/common';
import { z } from 'zod';
import { LANGS } from '../i18n';

const uuid = z.string().uuid();
const name = z.string().trim().min(1).max(100);

export const billCalculationSchema = z.object({
  serviceFeePercent: z.number().min(0).max(100),
  receiptTotal: z.number().int().min(0).max(1_000_000_000).optional(),
  items: z
    .array(
      z.object({
        name: z.string().trim().min(1).max(120),
        quantity: z.number().positive().max(1000).optional(),
        totalPrice: z.number().int().min(0).max(1_000_000_000),
        shared: z.boolean().optional(),
        shares: z
          .array(
            z.object({
              participant: z.string().min(1).max(40),
              ratio: z.number().int().min(1).max(100).optional(),
            }),
          )
          .min(1)
          .max(50),
      }),
    )
    .min(1)
    .max(100),
});

export const createBillSchema = billCalculationSchema.extend({
  clientRequestId: uuid.optional(),
  /** imageId из ответа распознавания: фото прикрепляется к чеку. */
  receiptImageId: uuid.optional(),
  payer: z.union([
    z.object({ userId: uuid }),
    z.object({ fullName: name }),
    z.object({ guestKey: z.string().min(1).max(40) }),
  ]),
  // Карта не обязательна: null — чек без карты, поля нет — сохранённая карта плательщика.
  payerCard: z
    .object({
      number: z.string().max(30),
      holder: z.string().trim().max(100).optional(),
      bank: z.string().trim().max(60).optional(),
    })
    .nullish(),
  saveCardAsDefault: z.boolean().optional(),
  // username гостя (с @ или без) — по нему гость сам станет участником, когда появится.
  guests: z
    .array(z.object({ key: z.string().min(1).max(40), fullName: name, username: z.string().trim().max(60).optional() }))
    .max(30)
    .optional(),
});

export const setPaymentStatusSchema = z.object({ status: z.enum(['PENDING', 'PAID']) });

export const settleSchema = z.object({
  userId: uuid,
  groupId: uuid.optional(),
  expectedAmount: z.number().int().min(0).max(1_000_000_000),
});
export type SettleBody = z.infer<typeof settleSchema>;

/** month — «2026-12»; пусто — текущий месяц по Ташкенту. */
export const reportSchema = z.object({ month: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/).optional() });
export type ReportBody = z.infer<typeof reportSchema>;

/** force — чек мог дойти до группы, но человек проверил и просит отправить ещё раз. */
export const resendSchema = z.object({ force: z.boolean().optional() });
export type ResendBody = z.infer<typeof resendSchema>;

/** threadId темы форума или null — слать чеки в сам чат. */
export const setTopicSchema = z.object({ threadId: z.number().int().positive().nullable() });
export type SetTopicBody = z.infer<typeof setTopicSchema>;

export const setLanguageSchema = z.object({ language: z.enum(LANGS) });
export type SetLanguageBody = z.infer<typeof setLanguageSchema>;

export type BillCalculationBody =z.infer<typeof billCalculationSchema>;
export type CreateBillBody = z.infer<typeof createBillSchema>;
export type SetPaymentStatusBody = z.infer<typeof setPaymentStatusSchema>;

/** Проверяет тело запроса схемой zod; ошибка — 400 с понятным путём до поля. */
export class ZodPipe<T> implements PipeTransform<unknown, T> {
  constructor(private readonly schema: z.ZodType<T>) {}

  transform(value: unknown): T {
    const result = this.schema.safeParse(value);
    if (result.success) return result.data;
    const issue = result.error.issues[0];
    const path = issue.path.length ? `${issue.path.join('.')}: ` : '';
    throw new BadRequestException(`${path}${issue.message}`);
  }
}
