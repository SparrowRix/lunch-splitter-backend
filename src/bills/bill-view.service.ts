import { Injectable, NotFoundException } from '@nestjs/common';
import { BillPaymentStatus } from '@prisma/client';
import { PrismaService } from '../prisma';
import { decryptCardNumber } from './card-vault';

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
        const label = shareLabel(item.name, item.quantity.toNumber(), share.shareRatio, ratioSum, item.shares.length);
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
      payerCardNumber: decryptCardNumber(bill.payerCardNumber),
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

/**
 * Что человек ел из позиции: «Хаш» — один на всю позицию; «Шашлык 3 dona» —
 * делили по штукам (сумма долей = количеству, 1 + 3 + 2 из 6); иначе дробь —
 * «Чай с лимоном 1/4», «Плов 2/4».
 */
export function shareLabel(name: string, quantity: number, ratio: number, ratioSum: number, sharesCount: number): string {
  if (sharesCount <= 1) return name;
  if (Number.isInteger(quantity) && quantity >= 2 && ratioSum === quantity) return `${name} ${ratio} dona`;
  return `${name} ${fraction(ratio, ratioSum)}`;
}

function fraction(numerator: number, denominator: number): string {
  const gcd = (a: number, b: number): number => (b === 0 ? a : gcd(b, a % b));
  const d = gcd(numerator, denominator);
  return `${numerator / d}/${denominator / d}`;
}
