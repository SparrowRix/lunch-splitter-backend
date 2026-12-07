import { Injectable, NotFoundException } from '@nestjs/common';
import { BillPaymentStatus } from '@prisma/client';
import { DEFAULT_LANG, Lang, localizedError, texts } from '../i18n';
import { PrismaService } from '../prisma';
import { decryptCardNumber } from './card-vault';
import { shareLabel } from './bill-view.service';

export const RECENT_BILLS_DEFAULT = 20;
export const RECENT_BILLS_MAX = 50;

export type StatsPeriod = 'week' | 'month' | 'year';
export const STATS_PERIODS: readonly StatsPeriod[] = ['week', 'month', 'year'];

/** Строка «So‘nggi cheklar» на главной. */
export interface RecentBill {
  billId: string;
  createdAt: Date;
  totalAmount: number;
  payerName: string;
  isMePayer: boolean;
  /** Должники без плательщика: «qaytardi 3/4». */
  debtorsCount: number;
  paidCount: number;
  /** Моя доля в чеке (null — я в нём не ел). */
  myAmount: number | null;
  myStatus: BillPaymentStatus | null;
}

/** Подсказка блюда в форме чека. price — за штуку; null, если из чека её не вывести. */
export interface DishSuggestion {
  name: string;
  price: number | null;
  count: number;
}

const DISH_HISTORY_ITEMS = 2000;
const DISH_SUGGESTIONS_MAX = 300;

/** «Chek tafsiloti». */
export interface BillDetails {
  billId: string;
  groupId: string;
  groupTitle: string;
  createdAt: Date;
  payerName: string;
  isMePayer: boolean;
  payerCardNumber: string | null;
  payerCardHolder: string | null;
  payerCardBank: string | null;
  subtotal: number;
  serviceFeePercent: number;
  serviceFeeAmount: number;
  totalAmount: number;
  payerId: string;
  editedAt: Date | null;
  /** Править и удалять чек могут тот, кто его создал, и плательщик. */
  canEdit: boolean;
  /** К чеку прикреплено фото (GET /api/bills/:id/receipt-image). */
  hasReceiptImage: boolean;
  /** shares — кто ел и с каким весом: по ним Mini App заполняет форму правки. */
  items: {
    name: string;
    quantity: number;
    totalPrice: number;
    eaters: string[];
    shares: { userId: string; ratio: number }[];
  }[];
  participants: {
    userId: string;
    name: string;
    isGuest: boolean;
    isPayer: boolean;
    isMe: boolean;
    dishes: string[];
    itemsAmount: number;
    serviceFeeAmount: number;
    amountDue: number;
    status: BillPaymentStatus;
  }[];
}

/** «Statistika» по группе за неделю, месяц или год. */
export interface GroupStats {
  period: StatsPeriod;
  from: Date;
  to: Date;
  /** Сколько я потратил на обеды: сумма моих долей (и когда платил сам). */
  spent: number;
  lunches: number;
  averageLunch: number;
  /** Сколько раз за период я платил за всех. */
  timesPaid: number;
  /** Мои траты по дням (неделя), неделям (месяц) или месяцам (год). */
  buckets: { label: string; from: Date; amount: number }[];
  topDishes: { name: string; count: number }[];
  topPayers: { name: string; isMe: boolean; times: number; amount: number }[];
}

/** Ташкент живёт по UTC+5 без перехода на летнее время. */
const TASHKENT_OFFSET_MS = 5 * 60 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;
const TOP = 5;

/** История группы для Mini App: последние чеки, детали чека, статистика. */
@Injectable()
export class GroupHistoryService {
  constructor(private readonly prisma: PrismaService) {}

  async recentBills(groupId: string, userId: string, limit = RECENT_BILLS_DEFAULT): Promise<RecentBill[]> {
    const bills = await this.prisma.bill.findMany({
      where: { groupId },
      include: { payments: { select: { userId: true, amountDue: true, status: true } } },
      orderBy: { createdAt: 'desc' },
      take: Math.min(Math.max(1, limit), RECENT_BILLS_MAX),
    });
    return bills.map((bill) => {
      const debtors = bill.payments.filter((p) => p.userId !== bill.payerId);
      const mine = bill.payments.find((p) => p.userId === userId) ?? null;
      return {
        billId: bill.id,
        createdAt: bill.createdAt,
        totalAmount: bill.totalAmount,
        payerName: bill.payerName,
        isMePayer: bill.payerId === userId,
        debtorsCount: debtors.length,
        paidCount: debtors.filter((p) => p.status === BillPaymentStatus.PAID).length,
        myAmount: mine?.amountDue ?? null,
        myStatus: mine?.status ?? null,
      };
    });
  }

  /**
   * Блюда прошлых чеков группы для подсказок в форме: название (как писали в
   * последний раз), цена за штуку из последнего чека и сколько раз заказывали.
   * Самые частые — первыми.
   */
  async dishSuggestions(groupId: string): Promise<DishSuggestion[]> {
    const items = await this.prisma.billItem.findMany({
      where: { bill: { groupId } },
      select: { name: true, quantity: true, totalPrice: true },
      orderBy: { bill: { createdAt: 'desc' } },
      take: DISH_HISTORY_ITEMS,
    });
    const byName = new Map<string, DishSuggestion>();
    for (const item of items) {
      const key = item.name.trim().toLowerCase();
      const known = byName.get(key);
      if (known) {
        known.count += 1;
        continue;
      }
      // Позиции идут от новых к старым: первая встреча — последняя цена.
      const unit = item.totalPrice / item.quantity.toNumber();
      byName.set(key, { name: item.name.trim(), price: Number.isInteger(unit) ? unit : null, count: 1 });
    }
    return [...byName.values()].sort((a, b) => b.count - a.count).slice(0, DISH_SUGGESTIONS_MAX);
  }

  /** groupId чека — чтобы проверить, что спрашивает участник группы. */
  async billGroupId(billId: string): Promise<string> {
    const bill = await this.prisma.bill.findUnique({ where: { id: billId }, select: { groupId: true } });
    if (!bill) throw new NotFoundException(localizedError('BILL_NOT_FOUND'));
    return bill.groupId;
  }

  async billDetails(billId: string, userId: string, lang: Lang = DEFAULT_LANG): Promise<BillDetails> {
    const bill = await this.prisma.bill.findUnique({
      where: { id: billId },
      include: {
        group: { select: { title: true } },
        items: { orderBy: { position: 'asc' }, include: { shares: { include: { user: true } } } },
        payments: { include: { user: true } },
      },
    });
    if (!bill) throw new NotFoundException(localizedError('BILL_NOT_FOUND'));

    const dishesByUser = new Map<string, string[]>();
    for (const item of bill.items) {
      const ratioSum = item.shares.reduce((acc, s) => acc + s.shareRatio, 0);
      for (const share of item.shares) {
        const label = shareLabel(item.name, item.quantity.toNumber(), share.shareRatio, ratioSum, item.shares.length, lang);
        dishesByUser.set(share.userId, [...(dishesByUser.get(share.userId) ?? []), label]);
      }
    }
    // Порядок: плательщик, потом должники — сначала кто ещё не вернул.
    const payments = [...bill.payments].sort(
      (a, b) =>
        Number(b.userId === bill.payerId) - Number(a.userId === bill.payerId) ||
        Number(a.status === 'PAID') - Number(b.status === 'PAID') ||
        a.user.fullName.localeCompare(b.user.fullName),
    );

    return {
      billId: bill.id,
      groupId: bill.groupId,
      groupTitle: bill.group.title,
      createdAt: bill.createdAt,
      payerName: bill.payerName,
      isMePayer: bill.payerId === userId,
      payerCardNumber: decryptCardNumber(bill.payerCardNumber),
      payerCardHolder: bill.payerCardHolder,
      payerCardBank: bill.payerCardBank,
      subtotal: bill.subtotal,
      serviceFeePercent: bill.serviceFeePercent.toNumber(),
      serviceFeeAmount: bill.serviceFeeAmount,
      totalAmount: bill.totalAmount,
      payerId: bill.payerId,
      editedAt: bill.editedAt,
      canEdit: bill.createdByUserId === userId || bill.payerId === userId,
      hasReceiptImage: bill.receiptImageUrl !== null,
      items: bill.items.map((item) => ({
        name: item.name,
        quantity: item.quantity.toNumber(),
        totalPrice: item.totalPrice,
        eaters: item.shares.map((s) => s.user.fullName),
        shares: item.shares.map((s) => ({ userId: s.userId, ratio: s.shareRatio })),
      })),
      participants: payments.map((p) => ({
        userId: p.userId,
        name: p.user.fullName,
        isGuest: p.user.telegramId === null,
        isPayer: p.userId === bill.payerId,
        isMe: p.userId === userId,
        dishes: dishesByUser.get(p.userId) ?? [],
        itemsAmount: p.itemsAmount,
        serviceFeeAmount: p.serviceFeeAmount,
        amountDue: p.amountDue,
        status: p.status,
      })),
    };
  }

  async stats(
    groupId: string,
    userId: string,
    period: StatsPeriod,
    lang: Lang = DEFAULT_LANG,
    now = new Date(),
  ): Promise<GroupStats> {
    const buckets = makeBuckets(period, now, lang);
    const from = buckets[0].from;
    const createdAt = { gte: from, lte: now };

    const [myPayments, bills, myShares] = await Promise.all([
      this.prisma.billPayment.findMany({
        where: { userId, bill: { groupId, createdAt } },
        select: { amountDue: true, bill: { select: { createdAt: true } } },
      }),
      this.prisma.bill.findMany({
        where: { groupId, createdAt },
        select: { payerId: true, totalAmount: true, payer: { select: { fullName: true } } },
      }),
      this.prisma.billItemShare.findMany({
        where: { userId, billItem: { bill: { groupId, createdAt } } },
        select: { billItem: { select: { name: true } } },
      }),
    ]);

    const amounts = buckets.map(() => 0);
    for (const p of myPayments) {
      const t = p.bill.createdAt.getTime();
      // Последняя корзина, начавшаяся не позже чека.
      let index = buckets.length - 1;
      while (index > 0 && buckets[index].from.getTime() > t) index--;
      amounts[index] += p.amountDue;
    }
    const spent = amounts.reduce((acc, a) => acc + a, 0);

    // Одно блюдо в чеках пишут по-разному («Чай», «чай ») — считаем без регистра и лишних пробелов.
    const dishes = new Map<string, { name: string; count: number }>();
    for (const share of myShares) {
      const name = share.billItem.name.trim().replace(/\s+/g, ' ');
      const key = name.toLowerCase();
      const entry = dishes.get(key) ?? { name, count: 0 };
      entry.count++;
      dishes.set(key, entry);
    }

    // Имя — текущее, а не снимок в чеке: иначе один человек мог бы выглядеть двумя.
    const payers = new Map<string, { name: string; isMe: boolean; times: number; amount: number }>();
    for (const bill of bills) {
      const entry = payers.get(bill.payerId) ?? { name: bill.payer.fullName, isMe: bill.payerId === userId, times: 0, amount: 0 };
      entry.times++;
      entry.amount += bill.totalAmount;
      payers.set(bill.payerId, entry);
    }

    return {
      period,
      from,
      to: now,
      spent,
      lunches: myPayments.length,
      averageLunch: myPayments.length ? Math.round(spent / myPayments.length) : 0,
      timesPaid: bills.filter((b) => b.payerId === userId).length,
      buckets: buckets.map((b, i) => ({ ...b, amount: amounts[i] })),
      topDishes: [...dishes.values()]
        .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name))
        .slice(0, TOP),
      topPayers: [...payers.values()]
        .sort((a, b) => b.times - a.times || b.amount - a.amount || a.name.localeCompare(b.name))
        .slice(0, TOP),
    };
  }
}

/**
 * Корзины для графика по местному времени: неделя — 7 дней, месяц — 4 недели
 * по 7 дней, год — 12 календарных месяцев. Последняя корзина включает «сейчас».
 */
export function makeBuckets(period: StatsPeriod, now: Date, lang: Lang = DEFAULT_LANG): { label: string; from: Date }[] {
  const { weekdays: WEEKDAYS, months: MONTHS } = texts(lang);
  const local = new Date(now.getTime() + TASHKENT_OFFSET_MS);
  const todayLocal = Date.UTC(local.getUTCFullYear(), local.getUTCMonth(), local.getUTCDate());
  const toUtc = (localMs: number) => new Date(localMs - TASHKENT_OFFSET_MS);

  if (period === 'year') {
    return Array.from({ length: 12 }, (_, i) => {
      const start = Date.UTC(local.getUTCFullYear(), local.getUTCMonth() - 11 + i, 1);
      return { label: MONTHS[new Date(start).getUTCMonth()], from: toUtc(start) };
    });
  }
  if (period === 'month') {
    return Array.from({ length: 4 }, (_, i) => {
      const start = todayLocal - (27 - i * 7) * DAY_MS;
      const d = new Date(start);
      const label = `${String(d.getUTCDate()).padStart(2, '0')}.${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
      return { label, from: toUtc(start) };
    });
  }
  return Array.from({ length: 7 }, (_, i) => {
    const start = todayLocal - (6 - i) * DAY_MS;
    return { label: WEEKDAYS[new Date(start).getUTCDay()], from: toUtc(start) };
  });
}
