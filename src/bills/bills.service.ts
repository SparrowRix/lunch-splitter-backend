import { BadRequestException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { BillPaymentStatus, Prisma } from '@prisma/client';
import { normalizeUsername } from '../groups/groups.service';
import { localizedError } from '../i18n';
import { PrismaService } from '../prisma';
import { cardNumberHash, decryptCardNumber, encryptCardNumber } from './card-vault';
import { CARD_ORDER, rememberUsedCard } from './cards.service';
import { normalizeCardNumber, splitBill, SplitResult, SplitValidationError } from './domain';
import { CardInput, CreateBillInput } from './dto';

type Tx = Prisma.TransactionClient;

/** Кто есть кто в чеке: участники запроса → userId, плательщик и его карта. */
interface BillPeople {
  userIdByParticipant: Record<string, string>;
  payerId: string;
  payerName: string;
  /** null — чек без карты: должники договариваются с плательщиком сами. */
  card: { number: string; holder?: string; bank?: string } | null;
  /** Правка: в запросе та же карта, что уже записана в чеке, — её поля не трогаем. */
  keepCard?: boolean;
  now: Date;
}

interface PaidBefore {
  /** Сколько человек на самом деле перевёл (сумма долга на момент оплаты). */
  paid: number;
  paidAt: Date | null;
  /** Разница, о которой ему уже сообщали (после прошлой правки). */
  adjustment: number | null;
}

/** Разница после правки: человек оплатил `paid`, а по исправленному чеку должен `due`. */
export interface PaymentAdjustment {
  userId: string;
  paid: number;
  due: number;
}

export interface UpdatedBill extends CreatedBill {
  /** У кого после этой правки появилась или изменилась разница — им нужно сообщить. */
  adjustments: PaymentAdjustment[];
}

/**
 * Что можно делать с чеком: закрытый (все должники вернули деньги и разниц не осталось)
 * нельзя ни править, ни удалять; удалять нельзя и тот, по которому хоть кто-то оплатил.
 */
export function billEditState(
  payments: { userId: string; status: BillPaymentStatus; adjustment: number | null }[],
  payerId: string,
): { closed: boolean; anyonePaid: boolean } {
  const debtors = payments.filter((p) => p.userId !== payerId);
  return {
    closed: debtors.length > 0 && debtors.every((p) => p.status === BillPaymentStatus.PAID && p.adjustment === null),
    anyonePaid: debtors.some((p) => p.status === BillPaymentStatus.PAID),
  };
}

export interface CreatedBill {
  billId: string;
  split: SplitResult;
  /** participantKey из запроса (userId или key гостя) → userId в БД. */
  userIdByParticipant: Record<string, string>;
  /** true — чек с этим clientRequestId уже был создан раньше; ничего нового не записано. */
  duplicate: boolean;
}

@Injectable()
export class BillsService {
  constructor(private readonly prisma: PrismaService) {}

  /** Предпросмотр расчёта для Mini App, без записи в БД. */
  preview(input: Pick<CreateBillInput, 'items' | 'serviceFeePercent' | 'receiptTotal'>): SplitResult {
    return this.split(input);
  }

  /**
   * Сохраняет подтверждённый чек: позиции, доли, долги участников. Гости и внешний
   * плательщик создаются как пользователи без telegramId и запоминаются в группе.
   * Всё пишется в одной транзакции.
   */
  async createBill(input: CreateBillInput): Promise<CreatedBill> {
    const split = this.split(input);
    const guestKeys = this.validateGuests(input);

    const existing = await this.findByRequestId(input);
    if (existing) return { billId: existing, split, userIdByParticipant: {}, duplicate: true };
    try {
      return await this.insertBill(input, split, guestKeys);
    } catch (error) {
      // Два одновременных повтора: второй упирается в уникальный clientRequestId.
      const raced =
        error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002'
          ? await this.findByRequestId(input)
          : null;
      if (raced) return { billId: raced, split, userIdByParticipant: {}, duplicate: true };
      throw error;
    }
  }

  private async findByRequestId(input: CreateBillInput): Promise<string | null> {
    if (!input.clientRequestId) return null;
    const bill = await this.prisma.bill.findUnique({
      where: { clientRequestId: input.clientRequestId },
      select: { id: true, groupId: true, createdByUserId: true },
    });
    if (!bill) return null;
    if (bill.groupId !== input.groupId || bill.createdByUserId !== (input.createdByUserId ?? null)) {
      throw new BadRequestException('clientRequestId уже использован для другого чека');
    }
    return bill.id;
  }

  private async insertBill(input: CreateBillInput, split: SplitResult, guestKeys: Set<string>): Promise<CreatedBill> {
    return this.prisma.$transaction(async (tx) => {
      const group = await tx.group.findUnique({ where: { id: input.groupId } });
      if (!group) throw new NotFoundException('Группа не найдена');

      const existingUserIds = [
        ...new Set(
          split.participants.map((p) => p.participantKey).filter((key) => !guestKeys.has(key)),
        ),
      ];
      if ('userId' in input.payer) existingUserIds.push(input.payer.userId);
      await this.assertGroupMembers(tx, group.id, existingUserIds);

      const people = await this.resolvePeople(tx, group.id, input, split, existingUserIds, input.createdByUserId);
      const bill = await tx.bill.create({
        data: {
          groupId: group.id,
          threadId: group.obetiThreadId,
          ...this.billData(input, split, people),
          receiptImageUrl: input.receiptImageUrl ?? null,
          createdByUserId: input.createdByUserId ?? null,
          clientRequestId: input.clientRequestId ?? null,
          // В той же транзакции, что и чек: очередь отправки переживает падение приложения.
          publishState: input.queuePublish ? 'QUEUED' : null,
        },
      });
      await this.writeContent(tx, bill.id, input, split, people, new Map());
      return { billId: bill.id, split, userIdByParticipant: people.userIdByParticipant, duplicate: false };
    });
  }

  /**
   * Исправляет чек целиком (те же данные, что при создании): позиции, доли и долги
   * пересчитываются заново. Править может тот, кто создал чек, и плательщик — пока
   * чек не закрыт (не все вернули деньги).
   *
   * Кто уже оплатил, остаётся оплатившим: если его сумма изменилась, в строке долга
   * появляется разница (adjustment) — доплатить или получить обратно. Она возвращается
   * в `adjustments`, чтобы человеку сообщили. Поэтому сменить плательщика, когда
   * кто-то уже перевёл деньги прежнему, нельзя.
   */
  async updateBill(billId: string, input: Omit<CreateBillInput, 'groupId'>, actorUserId: string): Promise<UpdatedBill> {
    const split = this.split(input);
    return this.prisma.$transaction(async (tx) => {
      const bill = await this.lockEditable(tx, billId, actorUserId);
      const state = billEditState(bill.payments, bill.payerId);
      if (state.closed) throw new BadRequestException(localizedError('BILL_CLOSED'));
      const full: CreateBillInput = { ...input, groupId: bill.groupId };
      const guestKeys = this.validateGuests(full);

      const existingUserIds = [
        ...new Set(split.participants.map((p) => p.participantKey).filter((key) => !guestKeys.has(key))),
      ];
      if ('userId' in full.payer) existingUserIds.push(full.payer.userId);
      await this.assertGroupMembers(tx, bill.groupId, existingUserIds);
      const people = await this.resolvePeople(tx, bill.groupId, full, split, existingUserIds, actorUserId, {
        payerId: bill.payerId,
        card: decryptCardNumber(bill.payerCardNumber),
      });

      if (state.anyonePaid && people.payerId !== bill.payerId) {
        throw new BadRequestException(localizedError('BILL_PAYER_LOCKED'));
      }

      // Кто из должников уже оплатил и сколько на самом деле перевёл.
      const paidBefore = new Map<string, PaidBefore>();
      for (const p of bill.payments) {
        if (p.userId === bill.payerId || p.status !== BillPaymentStatus.PAID) continue;
        paidBefore.set(p.userId, { paid: p.amountDue - (p.adjustment ?? 0), paidAt: p.paidAt, adjustment: p.adjustment });
      }

      await tx.billItem.deleteMany({ where: { billId } });
      await tx.billPayment.deleteMany({ where: { billId } });
      await tx.bill.update({
        where: { id: billId },
        data: {
          ...this.billData(full, split, people),
          editedAt: new Date(),
          // Фото чека остаётся прежним, если при правке не сканировали новое.
          ...(full.receiptImageUrl ? { receiptImageUrl: full.receiptImageUrl } : {}),
        },
      });
      const adjustments = await this.writeContent(tx, billId, full, split, people, paidBefore);
      return { billId, split, userIdByParticipant: people.userIdByParticipant, duplicate: false, adjustments };
    });
  }

  /**
   * Удаляет чек со всеми долями и долгами (тот, кто создал, или плательщик) — пока
   * никто из должников не оплатил: иначе чьи-то переводы остались бы без чека.
   * Возвращает, где лежит сообщение с таблицей, — чтобы убрать его из группы.
   */
  async deleteBill(
    billId: string,
    actorUserId: string,
  ): Promise<{ chatId: number; summaryMessageId: number | null; groupLanguage: string | null }> {
    return this.prisma.$transaction(async (tx) => {
      const bill = await this.lockEditable(tx, billId, actorUserId);
      if (billEditState(bill.payments, bill.payerId).anyonePaid) {
        throw new BadRequestException(localizedError('BILL_HAS_PAYMENTS'));
      }
      await tx.bill.delete({ where: { id: billId } });
      return {
        chatId: Number(bill.group.telegramChatId),
        summaryMessageId: bill.summaryMessageId,
        groupLanguage: bill.group.language,
      };
    });
  }

  /** Блокирует строку чека на время правки и проверяет право: создатель или плательщик. */
  private async lockEditable(tx: Tx, billId: string, actorUserId: string) {
    await tx.$queryRaw`SELECT id FROM bills WHERE id = ${billId}::uuid FOR UPDATE`;
    const bill = await tx.bill.findUnique({ where: { id: billId }, include: { group: true, payments: true } });
    if (!bill) throw new NotFoundException(localizedError('BILL_NOT_FOUND'));
    if (bill.createdByUserId !== actorUserId && bill.payerId !== actorUserId) {
      throw new ForbiddenException(localizedError('BILL_EDIT_FORBIDDEN'));
    }
    return bill;
  }

  /**
   * Создаёт гостей чека, находит плательщика и его карту (и запоминает её).
   *
   * Новую карту можно ввести только себе или человеку без Telegram (гость, «Boshqa
   * odam…»): участнику группы подставили бы чужой номер под его именем. Для другого
   * участника годится только карта из его сохранённых (иначе 403 `CARD_NOT_YOURS`).
   * `current` — что записано в чеке сейчас (при правке): ту же карту можно оставить,
   * даже если владелец её уже удалил и в чеке она замаскирована.
   */
  private async resolvePeople(
    tx: Tx,
    groupId: string,
    input: CreateBillInput,
    split: SplitResult,
    existingUserIds: string[],
    actorUserId?: string,
    current?: { payerId: string; card: string | null },
  ): Promise<BillPeople> {
    const userIdByParticipant: Record<string, string> = {};
    for (const key of existingUserIds) userIdByParticipant[key] = key;
    const payerGuestKey = 'guestKey' in input.payer ? input.payer.guestKey : undefined;
    for (const guest of input.guests ?? []) {
      const used = guest.key === payerGuestKey || split.participants.some((p) => p.participantKey === guest.key);
      if (!used) continue;
      userIdByParticipant[guest.key] = await this.createGuest(tx, groupId, guest.fullName, normalizeUsername(guest.username));
    }
    // Гость с @username может оказаться человеком, который уже выбран в этом чеке.
    const inBill = split.participants.map((p) => userIdByParticipant[p.participantKey]);
    if (new Set(inBill).size !== inBill.length) throw new BadRequestException(localizedError('PERSON_TWICE_IN_BILL'));

    const payerId =
      'userId' in input.payer
        ? input.payer.userId
        : 'guestKey' in input.payer
          ? userIdByParticipant[input.payer.guestKey]
          : await this.createGuest(tx, groupId, input.payer.fullName);
    const payer = await tx.user.findUniqueOrThrow({
      where: { id: payerId },
      // Без карты в запросе — основная карта плательщика (или последняя использованная).
      include: { cards: { orderBy: CARD_ORDER, take: 1 } },
    });
    const now = new Date();
    const base = { userIdByParticipant, payerId, payerName: payer.fullName, now };

    const sameAsNow =
      input.payerCard != null &&
      current?.payerId === payerId &&
      current.card !== null &&
      input.payerCard.number.replace(/[\s-]/g, '') === current.card;
    if (sameAsNow) return { ...base, card: null, keepCard: true };

    let card = this.resolveCard(input.payerCard, payer.cards[0]);
    let updateDetails = input.payerCard != null;
    const mayEnterCard = payer.telegramId === null || actorUserId === undefined || payerId === actorUserId;
    if (card && input.payerCard && !mayEnterCard) {
      const saved = await tx.userCard.findUnique({
        where: { userId_numberHash: { userId: payerId, numberHash: cardNumberHash(card.number) } },
      });
      if (!saved) throw new ForbiddenException(localizedError('CARD_NOT_YOURS'));
      // Держатель и банк — как у владельца, а не из запроса.
      card = { number: card.number, holder: saved.holder ?? undefined, bank: saved.bank ?? undefined };
      updateDetails = false;
    }
    if (card && input.saveCardAsDefault !== false) {
      // Карта попадает в список карт плательщика (или поднимается в нём наверх).
      await rememberUsedCard(tx, payerId, card, updateDetails, now);
    }
    return { ...base, card };
  }

  /** Поля чека, которые задаются и при создании, и при правке. */
  private billData(input: CreateBillInput, split: SplitResult, people: BillPeople) {
    return {
      payerId: people.payerId,
      payerName: people.payerName,
      ...(people.keepCard
        ? {}
        : {
            payerCardNumber: people.card ? encryptCardNumber(people.card.number) : null,
            payerCardHolder: people.card?.holder ?? null,
            payerCardBank: people.card?.bank ?? null,
          }),
      subtotal: split.subtotal,
      serviceFeePercent: new Prisma.Decimal(input.serviceFeePercent),
      serviceFeeAmount: split.serviceFeeAmount,
      totalAmount: split.totalAmount,
    };
  }

  /** Позиции, доли и долги чека. paidBefore — кто уже оплатил до правки (userId → сумма). */
  private async writeContent(
    tx: Tx,
    billId: string,
    input: CreateBillInput,
    split: SplitResult,
    people: BillPeople,
    paidBefore: Map<string, PaidBefore>,
  ): Promise<PaymentAdjustment[]> {
    const { userIdByParticipant, payerId, now } = people;
    for (const [index, item] of input.items.entries()) {
      const sharesForItem = split.participants.flatMap((p) =>
        p.shares
          .filter((s) => s.itemIndex === index)
          .map((s) => ({ userId: userIdByParticipant[p.participantKey], shareRatio: s.ratio, amount: s.amount })),
      );
      await tx.billItem.create({
        data: {
          billId,
          position: index + 1,
          name: item.name.trim(),
          quantity: new Prisma.Decimal(item.quantity ?? 1),
          totalPrice: item.totalPrice,
          shared: item.shared ?? false,
          shares: { create: sharesForItem },
        },
      });
    }

    // Строка долга есть у каждого, кому есть что платить; плательщик свою долю
    // уже оплатил сам.
    const rows = split.participants
      .filter((p) => p.totalDue > 0)
      .map((p) => {
        const userId = userIdByParticipant[p.participantKey];
        const isPayer = userId === payerId;
        // Кто уже оплатил, остаётся оплатившим; изменилась сумма — запоминаем разницу.
        const before = isPayer ? undefined : paidBefore.get(userId);
        const difference = before ? p.totalDue - before.paid : 0;
        return {
          billId,
          userId,
          itemsAmount: p.itemsAmount,
          serviceFeeAmount: p.serviceFeeAmount,
          amountDue: p.totalDue,
          status: isPayer || before ? BillPaymentStatus.PAID : BillPaymentStatus.PENDING,
          paidAt: isPayer || before ? (before?.paidAt ?? now) : null,
          adjustment: difference === 0 ? null : difference,
        };
      });
    // Оплатил, а после правки в чеке его больше нет: вся его сумма — к возврату.
    const present = new Set(rows.map((row) => row.userId));
    for (const [userId, before] of paidBefore) {
      if (present.has(userId) || userId === payerId || before.paid === 0) continue;
      rows.push({
        billId,
        userId,
        itemsAmount: 0,
        serviceFeeAmount: 0,
        amountDue: 0,
        status: BillPaymentStatus.PAID,
        paidAt: before.paidAt ?? now,
        adjustment: -before.paid,
      });
    }
    await tx.billPayment.createMany({ data: rows });

    // Сообщать нужно только о новой или изменившейся разнице.
    return rows
      .filter((row) => row.adjustment !== null && row.adjustment !== (paidBefore.get(row.userId)?.adjustment ?? null))
      .map((row) => ({ userId: row.userId, paid: row.amountDue - row.adjustment!, due: row.amountDue }));
  }

  private split(input: Pick<CreateBillInput, 'items' | 'serviceFeePercent' | 'receiptTotal'>): SplitResult {
    try {
      return splitBill({
        serviceFeePercent: input.serviceFeePercent,
        receiptTotal: input.receiptTotal,
        items: input.items.map((item) => ({
          name: item.name,
          totalPrice: item.totalPrice,
          shares: item.shares.map((s) => ({ participantKey: s.participant, ratio: s.ratio })),
        })),
      });
    } catch (error) {
      if (error instanceof SplitValidationError) throw new BadRequestException(error.message);
      throw error;
    }
  }

  private validateGuests(input: CreateBillInput): Set<string> {
    const keys = new Set<string>();
    for (const guest of input.guests ?? []) {
      if (keys.has(guest.key)) throw new BadRequestException(`Гость с ключом «${guest.key}» указан дважды`);
      if (!guest.fullName.trim()) throw new BadRequestException('У гостя должно быть имя');
      if (normalizeUsername(guest.username) === undefined) {
        throw new BadRequestException(localizedError('GUEST_USERNAME_INVALID'));
      }
      keys.add(guest.key);
    }
    if ('fullName' in input.payer && !input.payer.fullName.trim()) {
      throw new BadRequestException('Укажите имя плательщика');
    }
    if ('guestKey' in input.payer && !keys.has(input.payer.guestKey)) {
      throw new BadRequestException('Плательщик-гость не найден среди гостей чека');
    }
    return keys;
  }

  private async assertGroupMembers(tx: Tx, groupId: string, userIds: string[]): Promise<void> {
    const unique = [...new Set(userIds)];
    if (unique.length === 0) return;
    const found = await tx.groupMember.findMany({
      where: { groupId, userId: { in: unique } },
      select: { userId: true },
    });
    const foundIds = new Set(found.map((m) => m.userId));
    const missing = unique.filter((id) => !foundIds.has(id));
    if (missing.length > 0) {
      throw new BadRequestException(`Участники не состоят в группе: ${missing.join(', ')}`);
    }
  }

  /**
   * Гость чека. С username сначала ищем уже известного человека: настоящего участника
   * Telegram (тогда чек сразу записывается на него) или гостя с тем же username —
   * чтобы один человек не превращался в несколько записей.
   */
  private async createGuest(tx: Tx, groupId: string, fullName: string, username?: string | null): Promise<string> {
    if (username) {
      const known = await tx.user.findMany({
        where: { username: { equals: username, mode: 'insensitive' } },
        orderBy: { createdAt: 'asc' },
        select: { id: true, telegramId: true },
      });
      const existing = known.find((user) => user.telegramId !== null) ?? known[0];
      if (existing) {
        await tx.groupMember.upsert({
          where: { groupId_userId: { groupId, userId: existing.id } },
          create: { groupId, userId: existing.id, isGroupMember: false },
          update: {},
        });
        return existing.id;
      }
    }
    const user = await tx.user.create({
      data: {
        fullName: fullName.trim(),
        username: username ?? null,
        memberships: { create: { groupId, isGroupMember: false } },
      },
    });
    return user.id;
  }

  /**
   * Карта чека: из запроса; null в запросе — без карты; поля нет — сохранённая карта
   * плательщика, а если её нет — тоже без карты (карта не обязательна).
   */
  private resolveCard(
    input: CardInput | null | undefined,
    lastCard: { number: string; holder: string | null; bank: string | null } | undefined,
  ): { number: string; holder?: string; bank?: string } | null {
    if (input === null) return null;
    if (input) {
      try {
        return {
          number: normalizeCardNumber(input.number),
          holder: input.holder?.trim() || undefined,
          bank: input.bank?.trim() || undefined,
        };
      } catch (error) {
        if (error instanceof SplitValidationError) throw new BadRequestException(error.message);
        throw error;
      }
    }
    if (!lastCard) return null;
    return {
      number: decryptCardNumber(lastCard.number),
      holder: lastCard.holder ?? undefined,
      bank: lastCard.bank ?? undefined,
    };
  }
}
