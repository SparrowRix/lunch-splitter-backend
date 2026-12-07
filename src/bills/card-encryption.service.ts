import { Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { PrismaService } from '../prisma';
import { cardCipher } from './card-vault';
import { isEncryptedCard } from './domain/card-cipher';

/**
 * При запуске проверяет ключ CARD_ENCRYPTION_KEY и шифрует номера карт,
 * записанные в базу открытым текстом (до включения шифрования или мимо
 * приложения). Без ключа приложение не стартует: иначе карты нельзя ни сохранить,
 * ни показать. Повторные запуски ничего не меняют.
 */
@Injectable()
export class CardEncryptionService implements OnModuleInit {
  private readonly logger = new Logger(CardEncryptionService.name);

  constructor(private readonly prisma: PrismaService) {}

  async onModuleInit(): Promise<void> {
    const { cards, bills } = await this.encryptPlainNumbers();
    if (cards + bills > 0) this.logger.log(`Зашифрованы номера карт: карт — ${cards}, чеков — ${bills}`);
  }

  async encryptPlainNumbers(): Promise<{ cards: number; bills: number }> {
    const cipher = cardCipher();

    // Строка без хеша — карта, записанная до шифрования (или с потерянным хешем).
    const cards = await this.prisma.userCard.findMany({
      where: { OR: [{ numberHash: null }, { NOT: { number: { startsWith: 'enc:v1:' } } }] },
      select: { id: true, number: true },
    });
    for (const card of cards) {
      const number = cipher.decrypt(card.number);
      await this.prisma.userCard.update({
        where: { id: card.id },
        data: {
          number: isEncryptedCard(card.number) ? card.number : cipher.encrypt(number),
          numberHash: cipher.hash(number),
        },
      });
    }

    const bills = await this.prisma.bill.findMany({
      where: { payerCardNumber: { not: null }, NOT: { payerCardNumber: { startsWith: 'enc:v1:' } } },
      select: { id: true, payerCardNumber: true },
    });
    for (const bill of bills) {
      await this.prisma.bill.update({
        where: { id: bill.id },
        data: { payerCardNumber: cipher.encrypt(bill.payerCardNumber!) },
      });
    }

    return { cards: cards.length, bills: bills.length };
  }
}
