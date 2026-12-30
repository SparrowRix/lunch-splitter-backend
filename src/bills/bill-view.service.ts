import { Injectable, NotFoundException } from '@nestjs/common';
import { BillPaymentStatus } from '@prisma/client';
import { DEFAULT_LANG, Lang, resolveLang, texts } from '../i18n';
import { PrismaService } from '../prisma';
import { decryptCardNumber } from './card-vault';

export interface BillViewParticipant {
  userId: string;
  name: string;
  telegramId: number | null;
  isPayer: boolean;
  /** «Хаш», «Чай с лимоном 1/4» — что человек ел (доля, если позицию делили). */
  dishes: string[];
  /** То же без готовых подписей — чтобы написать «3 dona» / «3 шт.» на языке человека. */
  dishShares: DishShare[];
  itemsAmount: number;
  serviceFeeAmount: number;
  amountDue: number;
  status: BillPaymentStatus;
  /** Разница после правки оплаченного чека: > 0 — доплатить, < 0 — вернуть ему. */
  adjustment?: number | null;
  /** Язык, выбранный человеком в Mini App (для личных сообщений бота). */
  language?: Lang;
}

/** Всё, что нужно для таблицы-картинки и подписи под ней. */
export interface BillView {
  billId: string;
  groupId: string;
  /** Язык группы: на нём таблица, подпись и кнопки под ней (по умолчанию узбекский). */
  groupLang?: Lang;
  createdAt: Date;
  /** Чек исправляли после отправки — подпись в группе это показывает. */
  editedAt?: Date | null;
  chatId: number;
  threadId: number | null;
  summaryMessageId: number | null;
  payerName: string;
  /** Кто внёс чек, если это не сам плательщик: в подписи в группе — «Kiritdi: …». */
  createdByName?: string | null;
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
    const groupLang = resolveLang(bill.group.language);
    const creator =
      bill.createdByUserId && bill.createdByUserId !== bill.payerId
        ? await this.prisma.user.findUnique({ where: { id: bill.createdByUserId }, select: { fullName: true } })
        : null;

    const dishesByUser = new Map<string, DishShare[]>();
    for (const item of bill.items) {
      const ratioSum = item.shares.reduce((acc, s) => acc + s.shareRatio, 0);
      for (const share of item.shares) {
        const dish = dishShare(item.name, item.quantity.toNumber(), share.shareRatio, ratioSum, item.shares.length);
        const list = dishesByUser.get(share.userId) ?? [];
        list.push(dish);
        dishesByUser.set(share.userId, list);
      }
    }

    // Порядок строк — как участники впервые встречаются в чеке.
    const order = [...dishesByUser.keys()];
    const payments = [...bill.payments].sort((a, b) => order.indexOf(a.userId) - order.indexOf(b.userId));

    return {
      billId: bill.id,
      groupId: bill.groupId,
      groupLang,
      createdAt: bill.createdAt,
      editedAt: bill.editedAt,
      chatId: Number(bill.group.telegramChatId),
      threadId: bill.threadId,
      summaryMessageId: bill.summaryMessageId,
      payerName: bill.payerName,
      createdByName: creator?.fullName ?? null,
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
        // В таблице и подписи в группе — на языке группы: сообщение там одно на всех.
        dishes: dishLabels(dishesByUser.get(p.userId) ?? [], groupLang),
        dishShares: dishesByUser.get(p.userId) ?? [],
        itemsAmount: p.itemsAmount,
        serviceFeeAmount: p.serviceFeeAmount,
        amountDue: p.amountDue,
        status: p.status,
        adjustment: p.adjustment,
        language: resolveLang(p.user.language),
      })),
    };
  }

  /** Таблица в группе. false — чек тем временем удалили. */
  async setSummaryMessageId(billId: string, messageId: number): Promise<boolean> {
    const { count } = await this.prisma.bill.updateMany({
      where: { id: billId },
      data: { summaryMessageId: messageId, publishState: null, publishError: null },
    });
    return count > 0;
  }

  /** Состояние отправки; удалённый чек молча пропускается. */
  async setPublishState(billId: string, state: 'QUEUED' | 'SENDING' | 'FAILED' | 'UNKNOWN', error: string | null): Promise<void> {
    await this.prisma.bill.updateMany({
      where: { id: billId, summaryMessageId: null },
      data: { publishState: state, publishError: error?.slice(0, 300) ?? null },
    });
  }

  /** Сообщение с таблицей удалили в группе: чек снова ждёт отправки. */
  async forgetSummaryMessage(billId: string, messageId: number): Promise<void> {
    await this.prisma.bill.updateMany({
      where: { id: billId, summaryMessageId: messageId },
      data: { summaryMessageId: null, publishState: 'QUEUED', publishError: null },
    });
  }

  /**
   * После запуска: оборванные посреди отправки (SENDING) становятся UNKNOWN, слишком
   * старые из очереди — FAILED; остальные из очереди пора отправить.
   */
  async recoverPublishing(createdAfter: Date): Promise<{ queued: string[]; interrupted: string[] }> {
    const pending = await this.prisma.bill.findMany({
      where: { summaryMessageId: null, publishState: { in: ['QUEUED', 'SENDING'] } },
      select: { id: true, publishState: true, createdAt: true, editedAt: true },
      orderBy: { createdAt: 'asc' },
    });
    const queued: string[] = [];
    const interrupted: string[] = [];
    for (const bill of pending) {
      if (bill.publishState === 'SENDING') {
        interrupted.push(bill.id);
        await this.setPublishState(bill.id, 'UNKNOWN', 'app stopped while sending');
      } else if ((bill.editedAt ?? bill.createdAt) < createdAfter) {
        await this.setPublishState(bill.id, 'FAILED', 'too old to send automatically');
      } else {
        queued.push(bill.id);
      }
    }
    return { queued, interrupted };
  }
}

/**
 * Что человек ел из позиции: «Хаш» — один на всю позицию; «Шашлык 3 dona» —
 * делили по штукам (сумма долей = количеству, 1 + 3 + 2 из 6); иначе дробь —
 * «Чай с лимоном 1/4», «Плов 2/4».
 */
export function shareLabel(
  name: string,
  quantity: number,
  ratio: number,
  ratioSum: number,
  sharesCount: number,
  lang: Lang = DEFAULT_LANG,
): string {
  return dishLabel(dishShare(name, quantity, ratio, ratioSum, sharesCount), lang);
}

/** Доля человека в позиции: целиком, штуками или дробью. */
export interface DishShare {
  name: string;
  pieces?: number;
  fraction?: string;
}

export function dishShare(name: string, quantity: number, ratio: number, ratioSum: number, sharesCount: number): DishShare {
  if (sharesCount <= 1) return { name };
  if (Number.isInteger(quantity) && quantity >= 2 && ratioSum === quantity) return { name, pieces: ratio };
  return { name, fraction: fraction(ratio, ratioSum) };
}

export function dishLabel(dish: DishShare, lang: Lang = DEFAULT_LANG): string {
  if (dish.pieces !== undefined) return `${dish.name} ${texts(lang).pieces(dish.pieces)}`;
  return dish.fraction ? `${dish.name} ${dish.fraction}` : dish.name;
}

export function dishLabels(dishes: DishShare[], lang: Lang = DEFAULT_LANG): string[] {
  return dishes.map((dish) => dishLabel(dish, lang));
}

function fraction(numerator: number, denominator: number): string {
  const gcd = (a: number, b: number): number => (b === 0 ? a : gcd(b, a % b));
  const d = gcd(numerator, denominator);
  return `${numerator / d}/${denominator / d}`;
}
