import { Injectable, NotFoundException } from '@nestjs/common';
import { BillPaymentStatus } from '@prisma/client';
import { PrismaService } from '../prisma';

export interface BillViewParticipant {
  userId: string;
  name: string;
  telegramId: number | null;
  isPayer: boolean;
  /** «Хаш», «Чай с лимоном 1/4» — что человек ел (доля, если позицию делили). */
  dishes: string[];
  itemsAmount: number;
  serviceFeeAmount: number;
  amountDue: number;
  status: BillPaymentStatus;
}

/** Всё, что нужно для таблицы-картинки и подписи под ней. */
export interface BillView {
  billId: string;
  groupId: string;
  createdAt: Date;
  chatId: number;
  threadId: number | null;
  summaryMessageId: number | null;
  payerName: string;
  payerCardNumber: string | null;
  payerCardHolder: string | null;
  payerCardBank: string | null;
  subtotal: number;
  serviceFeePercent: number;
  serviceFeeAmount: number;
  totalAmount: number;
  participants: BillViewParticipant[];
}

@Injectable()
export class BillViewService {
  constructor(private readonly prisma: PrismaService) {}

  async getBillView(billId: string): Promise<BillView> {
    const bill = await this.prisma.bill.findUnique({
      where: { id: billId },
      include: {
        group: true,
        items: { include: { shares: true }, orderBy: { position: 'asc' } },
        payments: { include: { user: true } },
      },
    });
    if (!bill) throw new NotFoundException('Чек не найден');

    const dishesByUser = new Map<string, string[]>();
    for (const item of bill.items) {
      const ratioSum = item.shares.reduce((acc, s) => acc + s.shareRatio, 0);
      for (const share of item.shares) {
        const label = item.shares.length > 1 ? `${item.name} ${fraction(share.shareRatio, ratioSum)}` : item.name;
        const list = dishesByUser.get(share.userId) ?? [];
        list.push(label);
        dishesByUser.set(share.userId, list);
      }
    }

    // Порядок строк — как участники впервые встречаются в чеке.
    const order = [...dishesByUser.keys()];
    const payments = [...bill.payments].sort((a, b) => order.indexOf(a.userId) - order.indexOf(b.userId));

    return {
      billId: bill.id,
      groupId: bill.groupId,
      createdAt: bill.createdAt,
      chatId: Number(bill.group.telegramChatId),
      threadId: bill.threadId,
      summaryMessageId: bill.summaryMessageId,
      payerName: bill.payerName,
      payerCardNumber: bill.payerCardNumber,
      payerCardHolder: bill.payerCardHolder,
      payerCardBank: bill.payerCardBank,
      subtotal: bill.subtotal,
      serviceFeePercent: bill.serviceFeePercent.toNumber(),
      serviceFeeAmount: bill.serviceFeeAmount,
      totalAmount: bill.totalAmount,
      participants: payments.map((p) => ({
        userId: p.userId,
        name: p.user.fullName,
        telegramId: p.user.telegramId === null ? null : Number(p.user.telegramId),
        isPayer: p.userId === bill.payerId,
        dishes: dishesByUser.get(p.userId) ?? [],
        itemsAmount: p.itemsAmount,
        serviceFeeAmount: p.serviceFeeAmount,
        amountDue: p.amountDue,
        status: p.status,
      })),
    };
  }

  async setSummaryMessageId(billId: string, messageId: number): Promise<void> {
    await this.prisma.bill.update({ where: { id: billId }, data: { summaryMessageId: messageId } });
  }
}

function fraction(numerator: number, denominator: number): string {
  const gcd = (a: number, b: number): number => (b === 0 ? a : gcd(b, a % b));
  const d = gcd(numerator, denominator);
  return `${numerator / d}/${denominator / d}`;
}
