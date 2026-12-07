/**
 * Локальная проверка Mini App в обычном браузере, без Telegram.
 *
 *   pnpm dev:seed
 *
 * Создаёт демо-группу с участниками и парой чеков, а затем печатает ссылки, по
 * которым приложение открывается от имени разных участников: initData в ссылке
 * подписан BOT_TOKEN из .env так же, как это делает Telegram, а
 * telegram-web-app.js читает его из #tgWebAppData.
 *
 * Только для разработки: повторный запуск пересоздаёт демо-группу.
 */
import 'dotenv/config';
import { BillPaymentStatus, PrismaClient } from '@prisma/client';
import { signInitData } from '../src/auth/init-data';
import { cardNumberHash, encryptCardNumber } from '../src/bills/card-vault';
import { createPgAdapter } from '../src/prisma/prisma.service';

const DEMO_CHAT_ID = -1009999999999n;
const PEOPLE = [
  { telegramId: 990_000_001, first_name: 'Alisher', last_name: 'Valiyev', card: '8600123456789012', bank: 'Kapitalbank' },
  { telegramId: 990_000_002, first_name: 'Bekzod', last_name: 'Karimov', card: '9860111122223333', bank: 'Hamkorbank' },
  { telegramId: 990_000_003, first_name: 'Dilnoza', last_name: undefined, card: undefined, bank: undefined },
];

async function main(): Promise<void> {
  if (process.env.NODE_ENV === 'production') throw new Error('dev:seed не запускается в production');
  const token = process.env.BOT_TOKEN;
  if (!token) throw new Error('Нужен BOT_TOKEN в .env (для локальной проверки подойдёт любой, например 123456:LOCAL)');
  const baseUrl = process.argv[2] ?? `http://localhost:${process.env.PORT ?? 3000}`;

  const prisma = new PrismaClient({ adapter: createPgAdapter(process.env.DATABASE_URL!) });
  try {
    const old = await prisma.group.findUnique({ where: { telegramChatId: DEMO_CHAT_ID } });
    if (old) {
      await prisma.bill.deleteMany({ where: { groupId: old.id } });
      await prisma.group.delete({ where: { id: old.id } });
    }
    const group = await prisma.group.create({
      data: { telegramChatId: DEMO_CHAT_ID, title: 'Ofis (demo)', obetiThreadId: 1 },
    });

    const users = [];
    for (const p of PEOPLE) {
      const fullName = [p.first_name, p.last_name].filter(Boolean).join(' ');
      const user = await prisma.user.upsert({
        where: { telegramId: BigInt(p.telegramId) },
        create: { telegramId: BigInt(p.telegramId), fullName },
        update: { fullName },
      });
      if (p.card) {
        await prisma.userCard.upsert({
          where: { userId_numberHash: { userId: user.id, numberHash: cardNumberHash(p.card) } },
          create: { userId: user.id, number: encryptCardNumber(p.card), numberHash: cardNumberHash(p.card), bank: p.bank ?? null },
          update: { bank: p.bank ?? null, lastUsedAt: new Date() },
        });
      }
      await prisma.groupMember.create({ data: { groupId: group.id, userId: user.id } });
      users.push({ ...user, cardNumber: p.card ?? null, cardBank: p.bank ?? null });
    }
    const [ali, bek, dilnoza] = users;
    const guest = {
      ...(await prisma.user.create({
        data: { fullName: 'Timur', memberships: { create: { groupId: group.id, isGroupMember: false } } },
      })),
      cardNumber: null,
      cardBank: null,
    };

    // Вчера платил Бекзод: Алишер и Дильноза ему должны, Дильноза уже вернула.
    await bill(prisma, group.id, bek, daysAgo(1), [
      { name: 'Плов', price: 35_000, eaters: [ali] },
      { name: 'Лагман', price: 38_000, eaters: [bek] },
      { name: 'Шашлык', price: 42_000, eaters: [dilnoza] },
      { name: 'Чай', price: 9_000, eaters: [ali, bek, dilnoza] },
    ], [dilnoza.id]);
    // Сегодня платил Алишер: должны Бекзод, Дильноза и гость Тимур.
    await bill(prisma, group.id, ali, new Date(), [
      { name: 'Хаш', price: 45_000, eaters: [ali] },
      { name: 'Уйгурский лагман', price: 42_000, eaters: [bek] },
      { name: 'Норын', price: 48_000, eaters: [dilnoza] },
      { name: 'Гушт сай', price: 55_000, eaters: [guest] },
      { name: 'Патыр', price: 12_000, eaters: [ali, bek, dilnoza, guest] },
    ], []);

    console.log(`Демо-группа «${group.title}» создана.\nОткрыть Mini App (ссылки действуют сутки):`);
    for (const p of PEOPLE) {
      const initData = signInitData(
        {
          user: JSON.stringify({ id: p.telegramId, first_name: p.first_name, last_name: p.last_name, language_code: 'uz' }),
          auth_date: String(Math.floor(Date.now() / 1000)),
          query_id: 'DEV',
          start_param: group.id,
        },
        token,
      );
      // platform=unknown: приложение понимает, что открыто не в Telegram, и
      // показывает браузерные окна подтверждения вместо нативных.
      const hash = new URLSearchParams({ tgWebAppData: initData, tgWebAppVersion: '8.0', tgWebAppPlatform: 'unknown' });
      console.log(`  ${p.first_name}: ${baseUrl}/#${hash.toString()}`);
    }
  } finally {
    await prisma.$disconnect();
  }
}

type Person = { id: string; fullName: string; cardNumber: string | null; cardBank: string | null };

async function bill(
  prisma: PrismaClient,
  groupId: string,
  payer: Person,
  createdAt: Date,
  items: { name: string; price: number; eaters: { id: string }[] }[],
  alreadyPaid: string[],
): Promise<void> {
  // Расчёт — тем же калькулятором, что и в приложении.
  const { splitBill } = await import('../src/bills/domain');
  const split = splitBill({
    serviceFeePercent: 15,
    items: items.map((i) => ({ name: i.name, totalPrice: i.price, shares: i.eaters.map((e) => ({ participantKey: e.id })) })),
  });
  await prisma.bill.create({
    data: {
      groupId,
      threadId: 1,
      payerId: payer.id,
      payerName: payer.fullName,
      payerCardNumber: payer.cardNumber ? encryptCardNumber(payer.cardNumber) : null,
      payerCardBank: payer.cardBank,
      subtotal: split.subtotal,
      serviceFeePercent: 15,
      serviceFeeAmount: split.serviceFeeAmount,
      totalAmount: split.totalAmount,
      createdAt,
      items: {
        create: items.map((item, index) => ({
          position: index + 1,
          name: item.name,
          totalPrice: item.price,
          shares: {
            create: split.participants.flatMap((p) =>
              p.shares.filter((s) => s.itemIndex === index).map((s) => ({ userId: p.participantKey, amount: s.amount })),
            ),
          },
        })),
      },
      payments: {
        create: split.participants.map((p) => {
          const paid = p.participantKey === payer.id || alreadyPaid.includes(p.participantKey);
          return {
            userId: p.participantKey,
            itemsAmount: p.itemsAmount,
            serviceFeeAmount: p.serviceFeeAmount,
            amountDue: p.totalDue,
            status: paid ? BillPaymentStatus.PAID : BillPaymentStatus.PENDING,
            paidAt: paid ? createdAt : null,
          };
        }),
      },
    },
  });
}

function daysAgo(days: number): Date {
  return new Date(Date.now() - days * 24 * 60 * 60 * 1000);
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
