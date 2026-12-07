import { Injectable } from '@nestjs/common';
import { BillPaymentStatus } from '@prisma/client';
import { DEFAULT_LANG, Lang, texts } from '../../i18n';
import { PrismaService } from '../../prisma';
import { formatDate } from '../render/format';
import { buildXlsx, Cell } from './xlsx';

/** Ташкент живёт по UTC+5 без перехода на летнее время. */
const TASHKENT_OFFSET_MS = 5 * 60 * 60 * 1000;

export interface MonthReport {
  /** «2026-12». */
  month: string;
  /** Сколько чеков попало в отчёт. */
  bills: number;
  /** Готовый .xlsx. */
  file: Buffer;
}

interface PersonRow {
  name: string;
  lunches: number;
  spent: number;
  timesPaid: number;
  paidTotal: number;
  stillOwes: number;
}

/**
 * Отчёт группы за календарный месяц (по Ташкенту) в Excel: лист по людям —
 * сколько обедов, сколько потратил, сколько раз платил и сколько ещё должен;
 * лист по чекам. Подписи — на языке того, кто запросил.
 */
@Injectable()
export class GroupReportService {
  constructor(private readonly prisma: PrismaService) {}

  async monthReport(
    groupId: string,
    month: string | undefined,
    lang: Lang = DEFAULT_LANG,
    now = new Date(),
  ): Promise<MonthReport> {
    const { label, from, to } = monthRange(month, now);
    const bills = await this.prisma.bill.findMany({
      where: { groupId, createdAt: { gte: from, lt: to } },
      include: {
        payer: { select: { fullName: true } },
        payments: { include: { user: { select: { fullName: true } } } },
        items: { orderBy: { position: 'asc' }, select: { name: true } },
      },
      orderBy: { createdAt: 'asc' },
    });

    const people = new Map<string, PersonRow>();
    const person = (userId: string, name: string): PersonRow => {
      const row = people.get(userId) ?? { name, lunches: 0, spent: 0, timesPaid: 0, paidTotal: 0, stillOwes: 0 };
      people.set(userId, row);
      return row;
    };
    for (const bill of bills) {
      // Плательщик мог не есть сам — строки долга у него тогда нет.
      const payer = person(bill.payerId, bill.payer.fullName);
      payer.timesPaid += 1;
      payer.paidTotal += bill.totalAmount;
      for (const payment of bill.payments) {
        const row = person(payment.userId, payment.user.fullName);
        row.lunches += 1;
        row.spent += payment.amountDue;
        if (payment.userId !== bill.payerId && payment.status === BillPaymentStatus.PENDING) {
          row.stillOwes += payment.amountDue;
        }
      }
    }

    const t = texts(lang).report;
    const rows = [...people.values()].sort((a, b) => b.spent - a.spent || a.name.localeCompare(b.name));
    const sum = (pick: (row: PersonRow) => number) => rows.reduce((acc, row) => acc + pick(row), 0);
    const file = buildXlsx([
      {
        name: t.sheetPeople,
        widths: [28, 12, 16, 22, 24, 18],
        header: [t.person, t.lunches, t.spent, t.timesPaid, t.paidTotal, t.stillOwes],
        rows: rows.map((r): Cell[] => [r.name, r.lunches, r.spent, r.timesPaid, r.paidTotal, r.stillOwes]),
        total: [t.totalRow, '', sum((r) => r.spent), bills.length, sum((r) => r.paidTotal), sum((r) => r.stillOwes)],
      },
      {
        name: t.sheetBills,
        widths: [12, 26, 14, 14, 12, 60],
        header: [t.date, t.payer, t.billTotal, t.eaters, t.returned, t.dishes],
        rows: bills.map((bill): Cell[] => {
          const debtors = bill.payments.filter((p) => p.userId !== bill.payerId);
          const returned = debtors.filter((p) => p.status === BillPaymentStatus.PAID).length;
          return [
            formatDate(bill.createdAt),
            bill.payerName,
            bill.totalAmount,
            bill.payments.length,
            `${returned}/${debtors.length}`,
            bill.items.map((item) => item.name).join(', '),
          ];
        }),
        total: [t.totalRow, '', bills.reduce((acc, bill) => acc + bill.totalAmount, 0)],
      },
    ]);
    return { month: label, bills: bills.length, file };
  }
}

/** Границы календарного месяца по Ташкенту; без month — текущий месяц. */
export function monthRange(month: string | undefined, now: Date): { label: string; from: Date; to: Date } {
  const local = new Date(now.getTime() + TASHKENT_OFFSET_MS);
  const [year, monthNumber] = month
    ? month.split('-').map(Number)
    : [local.getUTCFullYear(), local.getUTCMonth() + 1];
  return {
    label: `${year}-${String(monthNumber).padStart(2, '0')}`,
    from: new Date(Date.UTC(year, monthNumber - 1, 1) - TASHKENT_OFFSET_MS),
    to: new Date(Date.UTC(year, monthNumber, 1) - TASHKENT_OFFSET_MS),
  };
}
