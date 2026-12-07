import { Injectable } from '@nestjs/common';
import { BillPaymentStatus, Prisma } from '@prisma/client';
import { PrismaService } from '../prisma';

export type ConfirmPaymentResult =
  | 'CONFIRMED'
  | 'ALREADY_PAID'
  | 'IS_PAYER'
  | 'NOT_PARTICIPANT'
  | 'BILL_NOT_FOUND';

export type SetStatusResult = 'UPDATED' | 'UNCHANGED' | 'NOT_PAYER' | 'NOT_PARTICIPANT' | 'BILL_NOT_FOUND';

export type ResolveAdjustmentResult = 'RESOLVED' | 'NOTHING';

@Injectable()
export class BillPaymentsService {
  constructor(private readonly prisma: PrismaService) {}

  /** Кнопка «To‘ladim» под фото в группе. */
  async confirmByTelegramUser(billId: string, telegramUserId: number): Promise<ConfirmPaymentResult> {
    return this.confirm(billId, { telegramId: BigInt(telegramUserId) });
  }

  /** «To‘ladim» из Mini App. */
  async confirmByUser(billId: string, userId: string): Promise<ConfirmPaymentResult> {
    return this.confirm(billId, { id: userId });
  }

  /**
   * Плательщик сам отмечает, кто вернул ему деньги (например, гость без Telegram),
   * или снимает ошибочную отметку.
   */
  async setStatusByPayer(
    billId: string,
    payerUserId: string,
    debtorUserId: string,
    status: BillPaymentStatus,
  ): Promise<SetStatusResult> {
    const bill = await this.prisma.bill.findUnique({ where: { id: billId }, select: { payerId: true } });
    if (!bill) return 'BILL_NOT_FOUND';
    if (bill.payerId !== payerUserId) return 'NOT_PAYER';
    if (debtorUserId === payerUserId) return 'NOT_PARTICIPANT';

    const { count } = await this.prisma.billPayment.updateMany({
      where: { billId, userId: debtorUserId, status: { not: status } },
      // Плательщик отметил заново — разница после правки чека больше не висит.
      data: { status, paidAt: status === BillPaymentStatus.PAID ? new Date() : null, adjustment: null },
    });
    if (count === 1) return 'UPDATED';
    const exists = await this.prisma.billPayment.count({ where: { billId, userId: debtorUserId } });
    return exists ? 'UNCHANGED' : 'NOT_PARTICIPANT';
  }

  /** «Farq to‘g‘irlandi» из Mini App: человек доплатил или получил возврат после правки чека. */
  async resolveAdjustmentByUser(billId: string, userId: string): Promise<ResolveAdjustmentResult> {
    return this.resolveAdjustment(billId, { id: userId });
  }

  /** То же по кнопке в личном сообщении бота. */
  async resolveAdjustmentByTelegramUser(billId: string, telegramUserId: number): Promise<ResolveAdjustmentResult> {
    return this.resolveAdjustment(billId, { telegramId: BigInt(telegramUserId) });
  }

  /**
   * Снимает разницу. Строка с нулевой суммой (человека убрали из чека, а он платил)
   * после этого не нужна — удаляется.
   */
  private async resolveAdjustment(billId: string, user: Prisma.UserWhereInput): Promise<ResolveAdjustmentResult> {
    const payment = await this.prisma.billPayment.findFirst({
      where: { billId, user, adjustment: { not: null } },
      select: { id: true, amountDue: true },
    });
    if (!payment) return 'NOTHING';
    if (payment.amountDue === 0) {
      await this.prisma.billPayment.deleteMany({ where: { id: payment.id } });
    } else {
      await this.prisma.billPayment.updateMany({ where: { id: payment.id }, data: { adjustment: null } });
    }
    return 'RESOLVED';
  }

  /**
   * Участник подтверждает, что перевёл свою долю. Меняется только его строка.
   * Переход PENDING → PAID условный (updateMany по статусу), поэтому двойное
   * нажатие или два одновременных запроса подтверждают оплату один раз.
   */
  private async confirm(billId: string, user: Prisma.UserWhereInput): Promise<ConfirmPaymentResult> {
    const bill = await this.prisma.bill.findUnique({
      where: { id: billId },
      select: { payer: { select: { id: true, telegramId: true } } },
    });
    if (!bill) return 'BILL_NOT_FOUND';
    const payment = await this.prisma.billPayment.findFirst({
      where: { billId, user },
      select: { id: true, userId: true },
    });
    const isPayer =
      (user.id !== undefined && user.id === bill.payer.id) ||
      (user.telegramId !== undefined && bill.payer.telegramId !== null && user.telegramId === bill.payer.telegramId);
    if (isPayer || payment?.userId === bill.payer.id) return 'IS_PAYER';
    if (!payment) return 'NOT_PARTICIPANT';

    const { count } = await this.prisma.billPayment.updateMany({
      where: { id: payment.id, status: BillPaymentStatus.PENDING },
      data: { status: BillPaymentStatus.PAID, paidAt: new Date() },
    });
    return count === 1 ? 'CONFIRMED' : 'ALREADY_PAID';
  }
}
