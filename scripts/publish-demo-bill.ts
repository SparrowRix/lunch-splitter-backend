/**
 * Живая проверка бота, пока нет Mini App: создаёт демо-чек из известных боту
 * участников группы и отправляет таблицу в тему «Obeti».
 *
 *   pnpm demo:publish -- <telegram_chat_id> [карта_плательщика]
 *
 * Плательщик — первый участник; каждому достаётся своё блюдо, чай и лепёшки — на всех.
 * Нужны BOT_TOKEN в .env и известная боту тема «Obeti» (см. README).
 */
import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import { AppModule } from '../src/app.module';
import { BillsService } from '../src/bills';
import { PrismaService } from '../src/prisma';
import { BillPublisherService } from '../src/telegram';

async function main(): Promise<void> {
  const [chatIdArg, card = '8600123456789012'] = process.argv.slice(2).filter((a) => a !== '--');
  if (!chatIdArg) throw new Error('Укажите telegram_chat_id группы, например -1001234567890');
  process.env.BOT_POLLING = 'false';

  const app = await NestFactory.createApplicationContext(AppModule, { logger: ['error', 'warn'] });
  try {
    const prisma = app.get(PrismaService);
    const group = await prisma.group.findUnique({
      where: { telegramChatId: BigInt(chatIdArg) },
      include: { members: { where: { isActive: true, isGroupMember: true }, include: { user: true } } },
    });
    if (!group) throw new Error('Бот ещё не знает эту группу: добавьте его и напишите в группу сообщение');
    const people = group.members.map((m) => m.user).slice(0, 6);
    if (people.length === 0) throw new Error('Бот ещё не видел участников группы');

    const dishes = ['Хаш', 'Уйгурский лагман', 'Норын', 'Гушт сай', 'Ток дулма', 'Плов'];
    const everyone = people.map((p) => ({ participant: p.id }));
    const { billId } = await app.get(BillsService).createBill({
      groupId: group.id,
      payer: { userId: people[0].id },
      payerCard: { number: card },
      serviceFeePercent: 15,
      items: [
        { name: 'Патыр', quantity: people.length, totalPrice: 6_000 * people.length, shares: everyone },
        { name: 'Чай с лимоном', totalPrice: 18_000, shares: everyone },
        ...people.map((p, i) => ({ name: dishes[i], totalPrice: 38_000 + i * 4_000, shares: [{ participant: p.id }] })),
      ],
    });
    const messageId = await app.get(BillPublisherService).publish(billId);
    console.log(`Чек ${billId} отправлен в «${group.title}», message_id ${messageId}`);
  } finally {
    await app.close();
  }
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
