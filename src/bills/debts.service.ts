import { Injectable } from '@nestjs/common';
import { BillPaymentStatus } from '@prisma/client';
import { PrismaService } from '../prisma';
import { decryptCardNumber } from './card-vault';

/** Сколько дней показывать уже закрытые долги (для истории). */
const PAID_HISTORY_DAYS = 30;
const LIMIT = 50;

export interface MyDebt {
  billId: string;
  groupId: string;
  groupTitle: string;
  createdAt: Date;
  payerId: string;
  payerName: string;
  payerCardNumber: string | null;
  payerCardHolder: string | null;
  payerCardBank: string | null;
  dishes: string[];
  itemsAmount: number;
  serviceFeeAmount: number;
  amountDue: number;
  status: BillPaymentStatus;
  paidAt: Date | null;
}

export interface OwedToMeBill {
  billId: string;
  groupId: string;
  groupTitle: string;
  createdAt: Date;
  totalAmount: number;
  /** Сколько ещё не вернули. */
  pendingAmount: number;
  debtors: {
    userId: string;
    name: string;
    isGuest: boolean;
    amountDue: number;
    status: BillPaymentStatus;
    paidAt: Date | null;
  }[];
}

/** Личный баланс для Mini App: кому я должен и кто должен мне. */
@Injectable()
export class DebtsService {
  constructor(private readonly prisma: PrismaService) {}

  async myDebts(userId: string, now = new Date()): Promise<MyDebt[]> {
    const since = daysAgo(now, PAID_HISTORY_DAYS);
    const payments = await this.prisma.billPayment.findMany({
      where: {
        userId,
        bill: { payerId: { not: userId } },
        OR: [{ status: BillPaymentStatus.PENDING }, { paidAt: { gte: since } }],
      },
      include: {
        bill: {
          include: {
            group: { select: { title: true } },
            items: { orderBy: { position: 'asc' }, include: { shares: true } },
          },
        },
      },
      orderBy: [{ status: 'asc' }, { bill: { createdAt: 'desc' } }],
      take: LIMIT,
    });

    return payments.map((p) => ({
      billId: p.billId,
      groupId: p.bill.groupId,
      groupTitle: p.bill.group.title,
      createdAt: p.bill.createdAt,
      payerId: p.bill.payerId,
      payerName: p.bill.payerName,
      payerCardNumber: decryptCardNumber(p.bill.payerCardNumber),
      payerCardHolder: p.bill.payerCardHolder,
      payerCardBank: p.bill.payerCardBank,
      dishes: p.bill.items.filter((item) => item.shares.some((s) => s.userId === userId)).map((item) => item.name),
      itemsAmount: p.itemsAmount,
      serviceFeeAmount: p.serviceFeeAmount,
      amountDue: p.amountDue,
      status: p.status,
      paidAt: p.paidAt,
    }));
  }

  async owedToMe(userId: string, now = new Date()): Promise<OwedToMeBill[]> {
    const since = daysAgo(now, PAID_HISTORY_DAYS);
    const bills = await this.prisma.bill.findMany({
      where: {
        payerId: userId,
        payments: { some: { userId: { not: userId } } },
        OR: [{ payments: { some: { status: BillPaymentStatus.PENDING } } }, { createdAt: { gte: since } }],
      },
      include: {
        group: { select: { title: true } },
        payments: { where: { userId: { not: userId } }, include: { user: true } },
      },
      orderBy: { createdAt: 'desc' },
      take: LIMIT,
    });

    return bills.map((bill) => ({
      billId: bill.id,
      groupId: bill.groupId,
      groupTitle: bill.group.title,
      createdAt: bill.createdAt,
      totalAmount: bill.totalAmount,
      pendingAmount: bill.payments
        .filter((p) => p.status === BillPaymentStatus.PENDING)
        .reduce((acc, p) => acc + p.amountDue, 0),
      debtors: bill.payments
        .sort((a, b) => Number(a.status === 'PAID') - Number(b.status === 'PAID') || a.user.fullName.localeCompare(b.user.fullName))
        .map((p) => ({
          userId: p.userId,
          name: p.user.fullName,
          isGuest: p.user.telegramId === null,
          amountDue: p.amountDue,
          status: p.status,
          paidAt: p.paidAt,
        })),
    }));
  }

  /**
   * Закрывает одним действием все мои долги одному человеку. Взаимозачёт: если и он
   * должен мне (по чекам, где платил я), его долги закрываются тоже, а перевести
   * нужно только разницу. Нажимает тот, кто должен больше (или поровну): отметить
   * чужой долг «возвращён» может только плательщик чека — здесь это я сам.
   * expectedAmount — сумма, которую человек видел на экране: если долги за это
   * время изменились, ничего не трогаем.
   */
  async settleWith(
    userId: string,
    otherUserId: string,
    expectedAmount: number,
    groupId?: string,
  ): Promise<SettleResult> {
    if (otherUserId === userId) return { result: 'NOTHING_TO_SETTLE' };
    return this.prisma.$transaction(async (tx) => {
      const pending = { status: BillPaymentStatus.PENDING };
      const [mine, theirs] = await Promise.all([
        tx.billPayment.findMany({
          where: { ...pending, userId, bill: { payerId: otherUserId, groupId } },
          select: { id: true, billId: true, amountDue: true },
        }),
        tx.billPayment.findMany({
          where: { ...pending, userId: otherUserId, bill: { payerId: userId, groupId } },
          select: { id: true, billId: true, amountDue: true },
        }),
      ]);
      if (mine.length === 0) return { result: 'NOTHING_TO_SETTLE' as const };
      const iOwe = mine.reduce((acc, p) => acc + p.amountDue, 0);
      const offset = theirs.reduce((acc, p) => acc + p.amountDue, 0);
      if (offset > iOwe) return { result: 'OTHER_OWES_MORE' as const };
      if (iOwe - offset !== expectedAmount) return { result: 'AMOUNT_CHANGED' as const };

      const { count } = await tx.billPayment.updateMany({
        where: { id: { in: [...mine, ...theirs].map((p) => p.id) }, ...pending },
        data: { status: BillPaymentStatus.PAID, paidAt: new Date() },
      });
      // Кто-то успел отметить один из долгов — суммы уже другие, откатываемся.
      if (count !== mine.length + theirs.length) throw new SettleRaceError();
      return {
        result: 'SETTLED' as const,
        transferred: iOwe - offset,
        offset,
        billIds: [...new Set([...mine, ...theirs].map((p) => p.billId))],
      };
    }).catch((error: unknown) => {
      if (error instanceof SettleRaceError) return { result: 'AMOUNT_CHANGED' as const };
      throw error;
    });
  }
}

export type SettleResult =
  | { result: 'NOTHING_TO_SETTLE' | 'OTHER_OWES_MORE' | 'AMOUNT_CHANGED' }
  /** transferred — сколько переведено деньгами, offset — сколько зачтено встречным долгом. */
  | { result: 'SETTLED'; transferred: number; offset: number; billIds: string[] };

class SettleRaceError extends Error {}

function daysAgo(now: Date, days: number): Date {
  return new Date(now.getTime() - days * 24 * 60 * 60 * 1000);
}
