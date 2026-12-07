import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { BillPaymentStatus, Prisma } from '@prisma/client';
import { PrismaService } from '../prisma';
import { decryptCardNumber, encryptCardNumber } from './card-vault';
import { CARD_ORDER, rememberUsedCard } from './cards.service';
import { normalizeCardNumber, splitBill, SplitResult, SplitValidationError } from './domain';
import { CardInput, CreateBillInput } from './dto';

type Tx = Prisma.TransactionClient;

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

      const userIdByParticipant: Record<string, string> = {};
      for (const key of existingUserIds) userIdByParticipant[key] = key;
      const payerGuestKey = 'guestKey' in input.payer ? input.payer.guestKey : undefined;
      for (const guest of input.guests ?? []) {
        const used = guest.key === payerGuestKey || split.participants.some((p) => p.participantKey === guest.key);
        if (!used) continue;
        userIdByParticipant[guest.key] = await this.createGuest(tx, group.id, guest.fullName);
      }

      const payerId =
        'userId' in input.payer
          ? input.payer.userId
          : 'guestKey' in input.payer
            ? userIdByParticipant[input.payer.guestKey]
            : await this.createGuest(tx, group.id, input.payer.fullName);
      const payer = await tx.user.findUniqueOrThrow({
        where: { id: payerId },
        // Без карты в запросе — основная карта плательщика (или последняя использованная).
        include: { cards: { orderBy: CARD_ORDER, take: 1 } },
      });
      const card = this.resolveCard(input.payerCard, payer.cards[0]);
      const now = new Date();
      if (input.saveCardAsDefault !== false) {
        // Карта попадает в список карт плательщика (или поднимается в нём наверх).
        await rememberUsedCard(tx, payerId, card, input.payerCard !== undefined, now);
      }

      const bill = await tx.bill.create({
        data: {
          groupId: group.id,
          threadId: group.obetiThreadId,
          payerId,
          payerName: payer.fullName,
          payerCardNumber: encryptCardNumber(card.number),
          payerCardHolder: card.holder ?? null,
          payerCardBank: card.bank ?? null,
          subtotal: split.subtotal,
          serviceFeePercent: new Prisma.Decimal(input.serviceFeePercent),
          serviceFeeAmount: split.serviceFeeAmount,
          totalAmount: split.totalAmount,
          receiptImageUrl: input.receiptImageUrl ?? null,
          createdByUserId: input.createdByUserId ?? null,
          clientRequestId: input.clientRequestId ?? null,
        },
      });

      for (const [index, item] of input.items.entries()) {
        const sharesForItem = split.participants.flatMap((p) =>
          p.shares
            .filter((s) => s.itemIndex === index)
            .map((s) => ({ userId: userIdByParticipant[p.participantKey], shareRatio: s.ratio, amount: s.amount })),
        );
        await tx.billItem.create({
          data: {
            billId: bill.id,
            position: index + 1,
            name: item.name.trim(),
            quantity: new Prisma.Decimal(item.quantity ?? 1),
            totalPrice: item.totalPrice,
            shares: { create: sharesForItem },
          },
        });
      }

      // Строка долга есть у каждого, кому есть что платить; плательщик свою долю
      // уже оплатил сам.
      await tx.billPayment.createMany({
        data: split.participants
          .filter((p) => p.totalDue > 0)
          .map((p) => {
            const userId = userIdByParticipant[p.participantKey];
            const isPayer = userId === payerId;
            return {
              billId: bill.id,
              userId,
              itemsAmount: p.itemsAmount,
              serviceFeeAmount: p.serviceFeeAmount,
              amountDue: p.totalDue,
              status: isPayer ? BillPaymentStatus.PAID : BillPaymentStatus.PENDING,
              paidAt: isPayer ? now : null,
            };
          }),
      });

      return { billId: bill.id, split, userIdByParticipant, duplicate: false };
    });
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

  private async createGuest(tx: Tx, groupId: string, fullName: string): Promise<string> {
    const user = await tx.user.create({
      data: {
        fullName: fullName.trim(),
        memberships: { create: { groupId, isGroupMember: false } },
      },
    });
    return user.id;
  }

  private resolveCard(
    input: CardInput | undefined,
    lastCard: { number: string; holder: string | null; bank: string | null } | undefined,
  ): { number: string; holder?: string; bank?: string } {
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
    if (!lastCard) {
      throw new BadRequestException('Укажите номер карты плательщика');
    }
    return {
      number: decryptCardNumber(lastCard.number),
      holder: lastCard.holder ?? undefined,
      bank: lastCard.bank ?? undefined,
    };
  }
}
