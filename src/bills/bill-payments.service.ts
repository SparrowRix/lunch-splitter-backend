import { Injectable } from '@nestjs/common';
import { BillPaymentStatus } from '@prisma/client';
import { PrismaService } from '../prisma';

export type ConfirmPaymentResult =
  | 'CONFIRMED'
  | 'ALREADY_PAID'
  | 'IS_PAYER'
  | 'NOT_PARTICIPANT'
  | 'BILL_NOT_FOUND';

@Injectable()
export class BillPaymentsService {
  constructor(private readonly prisma: PrismaService) {}

  /**
   * «To‘ladim»: участник подтверждает, что перевёл свою долю. Меняется только его
   * строка. Переход PENDING → PAID условный (updateMany по статусу), поэтому
   * двойное нажатие или два одновременных запроса подтверждают оплату один раз.
   */
  async confirmByTelegramUser(billId: string, telegramUserId: number): Promise<ConfirmPaymentResult> {
    const bill = await this.prisma.bill.findUnique({
      where: { id: billId },
      select: { payer: { select: { telegramId: true } } },
    });
    if (!bill) return 'BILL_NOT_FOUND';
    if (bill.payer.telegramId === BigInt(telegramUserId)) return 'IS_PAYER';

    const payment = await this.prisma.billPayment.findFirst({
      where: { billId, user: { telegramId: BigInt(telegramUserId) } },
      select: { id: true },
    });
    if (!payment) return 'NOT_PARTICIPANT';

    const { count } = await this.prisma.billPayment.updateMany({
      where: { id: payment.id, status: BillPaymentStatus.PENDING },
      data: { status: BillPaymentStatus.PAID, paidAt: new Date() },
    });
    return count === 1 ? 'CONFIRMED' : 'ALREADY_PAID';
  }
}
