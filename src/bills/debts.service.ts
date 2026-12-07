import { Injectable } from '@nestjs/common';
import { BillPaymentStatus } from '@prisma/client';
import { PrismaService } from '../prisma';
import { decryptCardNumber } from './card-vault';

/** Сколько дней показывать уже закрытые долги (для истории). */
const PAID_HISTORY_DAYS = 30;
const LIMIT = 50;

export interface MyDebt {
  billId: string;
  groupTitle: string;
  createdAt: Date;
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
      groupTitle: p.bill.group.title,
      createdAt: p.bill.createdAt,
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
}

function daysAgo(now: Date, days: number): Date {
  return new Date(now.getTime() - days * 24 * 60 * 60 * 1000);
}
