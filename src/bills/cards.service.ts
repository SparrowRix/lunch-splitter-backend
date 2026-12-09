import { BadRequestException, Injectable } from '@nestjs/common';
import { BillPaymentStatus, Prisma } from '@prisma/client';
import { localizedError } from '../i18n';
import { PrismaService } from '../prisma';
import { cardNumberHash, decryptCardNumber, encryptCardNumber } from './card-vault';
import { maskCardNumber, normalizeCardNumber } from './domain/card-number';
import { SplitValidationError } from './domain/split-validation.error';

/** Порядок карт везде: основная, затем последние использованные. */
export const CARD_ORDER: Prisma.UserCardOrderByWithRelationInput[] = [{ isPrimary: 'desc' }, { lastUsedAt: 'desc' }];

/** Больше карт одному человеку не храним. */
export const MAX_CARDS_PER_USER = 10;

export interface SavedCard {
  id: string;
  number: string;
  holder: string | null;
  bank: string | null;
  isPrimary: boolean;
}

export interface NewCardInput {
  number: string;
  holder?: string;
  bank?: string;
  makePrimary?: boolean;
}

type Db = PrismaService | Prisma.TransactionClient;

/**
 * Карта, с которой только что создан чек: добавляется в список или поднимается в нём
 * (lastUsedAt). Если основной карты у человека ещё нет, эта становится основной.
 * Вызывается внутри транзакции создания чека.
 */
export async function rememberUsedCard(
  db: Db,
  userId: string,
  card: { number: string; holder?: string; bank?: string },
  updateDetails: boolean,
  now: Date,
): Promise<void> {
  const hasPrimary = (await db.userCard.count({ where: { userId, isPrimary: true } })) > 0;
  const numberHash = cardNumberHash(card.number);
  await db.userCard.upsert({
    where: { userId_numberHash: { userId, numberHash } },
    create: {
      userId,
      number: encryptCardNumber(card.number),
      numberHash,
      holder: card.holder ?? null,
      bank: card.bank ?? null,
      isPrimary: !hasPrimary,
      lastUsedAt: now,
    },
    update: {
      lastUsedAt: now,
      ...(updateDetails ? { holder: card.holder ?? null, bank: card.bank ?? null } : {}),
      ...(hasPrimary ? {} : { isPrimary: true }),
    },
  });
}

/** Раздел Mini App «Mening kartalarim»: свои карты — добавить, удалить, сделать основной. */
@Injectable()
export class CardsService {
  constructor(private readonly prisma: PrismaService) {}

  async list(userId: string): Promise<SavedCard[]> {
    const cards = await this.prisma.userCard.findMany({ where: { userId }, orderBy: CARD_ORDER });
    return cards.map(toSavedCard);
  }

  /** Добавляет карту (или обновляет уже сохранённую с тем же номером). */
  async add(userId: string, input: NewCardInput): Promise<SavedCard[]> {
    let number: string;
    try {
      number = normalizeCardNumber(input.number);
    } catch (error) {
      if (error instanceof SplitValidationError) throw new BadRequestException(localizedError('CARD_NUMBER_INVALID'));
      throw error;
    }
    await this.prisma.$transaction(async (tx) => {
      const numberHash = cardNumberHash(number);
      const existing = await tx.userCard.findMany({ where: { userId }, select: { numberHash: true, isPrimary: true } });
      const isNew = !existing.some((c) => c.numberHash === numberHash);
      if (isNew && existing.length >= MAX_CARDS_PER_USER) {
        throw new BadRequestException(localizedError('CARD_LIMIT', { max: MAX_CARDS_PER_USER }));
      }
      const makePrimary = input.makePrimary === true || !existing.some((c) => c.isPrimary);
      if (makePrimary) await tx.userCard.updateMany({ where: { userId, isPrimary: true }, data: { isPrimary: false } });
      const details = { holder: input.holder?.trim() || null, bank: input.bank?.trim() || null };
      await tx.userCard.upsert({
        where: { userId_numberHash: { userId, numberHash } },
        create: { userId, number: encryptCardNumber(number), numberHash, ...details, isPrimary: makePrimary },
        update: { ...details, ...(makePrimary ? { isPrimary: true } : {}) },
      });
    });
    return this.list(userId);
  }

  /** Делает карту основной; false — такой карты у человека нет. */
  async setPrimary(userId: string, cardId: string): Promise<boolean> {
    return this.prisma.$transaction(async (tx) => {
      const card = await tx.userCard.findFirst({ where: { id: cardId, userId } });
      if (!card) return false;
      await tx.userCard.updateMany({ where: { userId, isPrimary: true }, data: { isPrimary: false } });
      await tx.userCard.update({ where: { id: cardId }, data: { isPrimary: true } });
      return true;
    });
  }

  /**
   * Удаляет карту из списка. В чеках, где человек платил этой картой, номер был
   * скопирован — там он маскируется: остаются последние 4 цифры (`maskCardNumber`),
   * полный номер из базы пропадает совсем. Если удалена основная, основной становится
   * последняя использованная.
   *
   * null — такой карты у человека нет. Иначе — незакрытые чеки с этой картой, уже
   * отправленные в группу: их таблицу и подпись нужно обновить.
   */
  async remove(userId: string, cardId: string): Promise<{ openBillIds: string[] } | null> {
    return this.prisma.$transaction(async (tx) => {
      const card = await tx.userCard.findFirst({ where: { id: cardId, userId } });
      if (!card) return null;
      await tx.userCard.delete({ where: { id: cardId } });
      if (card.isPrimary) {
        const next = await tx.userCard.findFirst({ where: { userId }, orderBy: { lastUsedAt: 'desc' } });
        if (next) await tx.userCard.update({ where: { id: next.id }, data: { isPrimary: true } });
      }

      // В bills нет хеша номера — сравниваем расшифрованные номера чеков этого плательщика.
      const number = decryptCardNumber(card.number);
      const masked = encryptCardNumber(maskCardNumber(number));
      const bills = await tx.bill.findMany({
        where: { payerId: userId, payerCardNumber: { not: null } },
        select: {
          id: true,
          payerCardNumber: true,
          summaryMessageId: true,
          payments: { select: { status: true, adjustment: true } },
        },
      });
      const openBillIds: string[] = [];
      for (const bill of bills) {
        if (decryptCardNumber(bill.payerCardNumber) !== number) continue;
        await tx.bill.update({ where: { id: bill.id }, data: { payerCardNumber: masked } });
        const open = bill.payments.some((p) => p.status === BillPaymentStatus.PENDING || p.adjustment !== null);
        if (open && bill.summaryMessageId !== null) openBillIds.push(bill.id);
      }
      return { openBillIds };
    });
  }
}

/** Строка user_cards → карта для API: номер расшифровывается здесь. */
export function toSavedCard(card: {
  id: string;
  number: string;
  holder: string | null;
  bank: string | null;
  isPrimary: boolean;
}): SavedCard {
  return {
    id: card.id,
    number: decryptCardNumber(card.number),
    holder: card.holder,
    bank: card.bank,
    isPrimary: card.isPrimary,
  };
}
