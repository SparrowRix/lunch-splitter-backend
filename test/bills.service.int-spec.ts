import { BadRequestException } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { Test } from '@nestjs/testing';
import { BillsModule, BillsService, CardEncryptionService, cardNumberHash, decryptCardNumber } from '../src/bills';
import { PrismaModule, PrismaService } from '../src/prisma';

describe('BillsService (PostgreSQL)', () => {
  let prisma: PrismaService;
  let bills: BillsService;
  let encryption: CardEncryptionService;
  let close: () => Promise<void>;

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [ConfigModule.forRoot({ isGlobal: true }), PrismaModule, BillsModule],
    }).compile();
    await moduleRef.init();
    prisma = moduleRef.get(PrismaService);
    bills = moduleRef.get(BillsService);
    encryption = moduleRef.get(CardEncryptionService);
    close = () => moduleRef.close();
  });

  afterAll(async () => close());

  beforeEach(async () => {
    await prisma.$executeRawUnsafe(
      'TRUNCATE bill_payments, bill_item_shares, bill_items, bills, group_members, users, groups CASCADE',
    );
  });

  async function seedGroup() {
    const group = await prisma.group.create({
      data: { telegramChatId: -1001234567890n, title: 'Офис', obetiThreadId: 42 },
    });
    const member = (telegramId: bigint, fullName: string) =>
      prisma.user.create({
        data: { telegramId, fullName, memberships: { create: { groupId: group.id } } },
      });
    return {
      group,
      ali: await member(5_000_000_001n, 'Али'),
      bek: await member(5_000_000_002n, 'Бек'),
      dilya: await member(5_000_000_003n, 'Диля'),
    };
  }

  it('сохраняет чек: позиции, доли, долги; плательщик свою долю уже оплатил', async () => {
    const { group, ali, bek, dilya } = await seedGroup();

    const created = await bills.createBill({
      groupId: group.id,
      createdByUserId: ali.id,
      payer: { userId: ali.id },
      payerCard: { number: '8600 1234 5678 9012', holder: 'ALI V', bank: 'Kapitalbank' },
      serviceFeePercent: 15,
      guests: [{ key: 'g1', fullName: 'Гость Тимур' }],
      items: [
        { name: 'Чай с лимоном', totalPrice: 18_000, shares: [ali.id, bek.id, dilya.id, 'g1'].map((participant) => ({ participant })) },
        { name: 'Хаш', totalPrice: 45_000, shares: [{ participant: ali.id }] },
        { name: 'Уйгурский лагман', totalPrice: 42_000, shares: [{ participant: bek.id }] },
        { name: 'Норын', quantity: 2, totalPrice: 96_000, shares: [{ participant: dilya.id }, { participant: 'g1' }] },
      ],
    });

    const bill = await prisma.bill.findUniqueOrThrow({
      where: { id: created.billId },
      include: { items: { include: { shares: true }, orderBy: { position: 'asc' } }, payments: true },
    });

    expect(bill).toMatchObject({
      threadId: 42,
      payerId: ali.id,
      payerName: 'Али',
      subtotal: 201_000,
      serviceFeeAmount: 30_150,
      totalAmount: 231_150,
    });
    // Номер карты в базе зашифрован; открытого номера там нет.
    expect(bill.payerCardNumber).toMatch(/^enc:v1:/);
    expect(decryptCardNumber(bill.payerCardNumber)).toBe('8600123456789012');
    expect(bill.serviceFeePercent.toString()).toBe('15');
    expect(bill.items.map((i) => i.name)).toEqual(['Чай с лимоном', 'Хаш', 'Уйгурский лагман', 'Норын']);
    for (const item of bill.items) {
      expect(item.shares.reduce((acc, s) => acc + s.amount, 0)).toBe(item.totalPrice);
    }

    const guestId = created.userIdByParticipant.g1;
    const due = Object.fromEntries(bill.payments.map((p) => [p.userId, p]));
    expect(due[ali.id]).toMatchObject({ amountDue: 56_925, status: 'PAID' });
    expect(due[ali.id].paidAt).toBeInstanceOf(Date);
    expect(due[bek.id]).toMatchObject({ amountDue: 53_475, status: 'PENDING', paidAt: null });
    expect(due[dilya.id]).toMatchObject({ amountDue: 60_375, status: 'PENDING' });
    expect(due[guestId]).toMatchObject({ amountDue: 60_375, status: 'PENDING' });
    expect(bill.payments.reduce((acc, p) => acc + p.amountDue, 0)).toBe(bill.totalAmount);

    // Гость запомнен в группе, но не как участник Telegram.
    const guestMembership = await prisma.groupMember.findUniqueOrThrow({
      where: { groupId_userId: { groupId: group.id, userId: guestId } },
    });
    expect(guestMembership.isGroupMember).toBe(false);

    // Карта сохранена в списке карт плательщика.
    const savedCards = await prisma.userCard.findMany({ where: { userId: ali.id } });
    expect(savedCards).toEqual([expect.objectContaining({ holder: 'ALI V', bank: 'Kapitalbank' })]);
    expect(savedCards[0].number).toMatch(/^enc:v1:/);
    expect(decryptCardNumber(savedCards[0].number)).toBe('8600123456789012');
    expect(savedCards[0].numberHash).toBe(cardNumberHash('8600123456789012'));
  });

  it('при запуске шифрует номера, записанные открытым текстом; повторный запуск ничего не меняет', async () => {
    const { group, ali } = await seedGroup();
    const card = await prisma.userCard.create({ data: { userId: ali.id, number: '8600123456789012', isPrimary: true } });
    const bill = await prisma.bill.create({
      data: {
        groupId: group.id,
        payerId: ali.id,
        payerName: 'Али',
        payerCardNumber: '8600123456789012',
        subtotal: 0,
        serviceFeePercent: 0,
        serviceFeeAmount: 0,
        totalAmount: 0,
      },
    });
    const withoutCard = await prisma.bill.create({
      data: { groupId: group.id, payerId: ali.id, payerName: 'Али', subtotal: 0, serviceFeePercent: 0, serviceFeeAmount: 0, totalAmount: 0 },
    });

    expect(await encryption.encryptPlainNumbers()).toEqual({ cards: 1, bills: 1 });

    const storedCard = await prisma.userCard.findUniqueOrThrow({ where: { id: card.id } });
    expect(storedCard.number).toMatch(/^enc:v1:/);
    expect(decryptCardNumber(storedCard.number)).toBe('8600123456789012');
    expect(storedCard.numberHash).toBe(cardNumberHash('8600123456789012'));
    const storedBill = await prisma.bill.findUniqueOrThrow({ where: { id: bill.id } });
    expect(storedBill.payerCardNumber).toMatch(/^enc:v1:/);
    expect(decryptCardNumber(storedBill.payerCardNumber)).toBe('8600123456789012');
    expect((await prisma.bill.findUniqueOrThrow({ where: { id: withoutCard.id } })).payerCardNumber).toBeNull();

    expect(await encryption.encryptPlainNumbers()).toEqual({ cards: 0, bills: 0 });
    expect((await prisma.userCard.findUniqueOrThrow({ where: { id: card.id } })).number).toBe(storedCard.number);

    // Старая карта находится по хешу: чек с тем же номером не создаёт вторую.
    await bills.createBill({
      groupId: group.id,
      payer: { userId: ali.id },
      payerCard: { number: '8600 1234 5678 9012' },
      serviceFeePercent: 0,
      items: [{ name: 'Чай', totalPrice: 5_000, shares: [{ participant: ali.id }] }],
    });
    expect(await prisma.userCard.count({ where: { userId: ali.id } })).toBe(1);
  });

  it('у плательщика несколько карт: новая добавляется, повторная поднимается наверх', async () => {
    const { group, ali, bek } = await seedGroup();
    const create = (number: string) =>
      bills.createBill({
        groupId: group.id,
        payer: { userId: ali.id },
        payerCard: { number },
        serviceFeePercent: 0,
        items: [{ name: 'Чай', totalPrice: 5_000, shares: [{ participant: bek.id }] }],
      });
    await create('8600123456789012');
    await create('9860 1234 5678 9012');
    await create('8600123456789012');

    const cards = await prisma.userCard.findMany({ where: { userId: ali.id }, orderBy: { lastUsedAt: 'desc' } });
    expect(cards.map((c) => decryptCardNumber(c.number))).toEqual(['8600123456789012', '9860123456789012']);

    // Первая карта стала основной; без карты в запросе берётся основная.
    expect(decryptCardNumber(cards.find((c) => c.isPrimary)!.number)).toBe('8600123456789012');
    const last = await bills.createBill({
      groupId: group.id,
      payer: { userId: ali.id },
      serviceFeePercent: 0,
      items: [{ name: 'Чай', totalPrice: 5_000, shares: [{ participant: bek.id }] }],
    });
    const lastBill = await prisma.bill.findUniqueOrThrow({ where: { id: last.billId } });
    expect(decryptCardNumber(lastBill.payerCardNumber)).toBe('8600123456789012');
  });

  it('внешний плательщик становится гостем группы; во второй раз его карта берётся из сохранённой', async () => {
    const { group, bek } = await seedGroup();
    const first = await bills.createBill({
      groupId: group.id,
      payer: { fullName: 'Кассир Ахмад' },
      payerCard: { number: '9860123456789012' },
      serviceFeePercent: 10,
      items: [{ name: 'Плов', totalPrice: 30_000, shares: [{ participant: bek.id }] }],
    });
    const payerId = (await prisma.bill.findUniqueOrThrow({ where: { id: first.billId } })).payerId;

    const second = await bills.createBill({
      groupId: group.id,
      payer: { userId: payerId },
      serviceFeePercent: 10,
      items: [{ name: 'Самса', totalPrice: 8_000, shares: [{ participant: bek.id }] }],
    });

    const secondBill = await prisma.bill.findUniqueOrThrow({
      where: { id: second.billId },
      include: { payments: true },
    });
    expect(secondBill.payerName).toBe('Кассир Ахмад');
    expect(decryptCardNumber(secondBill.payerCardNumber)).toBe('9860123456789012');
    // Плательщик не ел — строка долга только у Бека.
    expect(secondBill.payments).toHaveLength(1);
    expect(secondBill.payments[0]).toMatchObject({ userId: bek.id, amountDue: 8_800, status: 'PENDING' });
  });

  it('отклоняет участника не из группы и не пишет ничего в БД', async () => {
    const { group, ali } = await seedGroup();
    const stranger = await prisma.user.create({ data: { fullName: 'Чужой' } });

    await expect(
      bills.createBill({
        groupId: group.id,
        payer: { userId: ali.id },
        payerCard: { number: '8600123456789012' },
        serviceFeePercent: 15,
        guests: [{ key: 'g1', fullName: 'Гость' }],
        items: [{ name: 'Хаш', totalPrice: 45_000, shares: [{ participant: 'g1' }, { participant: stranger.id }] }],
      }),
    ).rejects.toBeInstanceOf(BadRequestException);

    expect(await prisma.bill.count()).toBe(0);
    expect(await prisma.user.count({ where: { fullName: 'Гость' } })).toBe(0);
  });

  it('карта не обязательна: чек без карты создаётся, сохранённая карта не подставляется при null', async () => {
    const { group, ali } = await seedGroup();
    const base = {
      groupId: group.id,
      payer: { userId: ali.id },
      serviceFeePercent: 15,
      items: [{ name: 'Хаш', totalPrice: 45_000, shares: [{ participant: ali.id }] }],
    };

    // Карты нет ни в запросе, ни у плательщика — чек без карты, в список карт ничего не попало.
    const first = await bills.createBill(base);
    const stored = await prisma.bill.findUniqueOrThrow({ where: { id: first.billId } });
    expect(stored).toMatchObject({ payerCardNumber: null, payerCardHolder: null, payerCardBank: null });
    expect(await prisma.userCard.count({ where: { userId: ali.id } })).toBe(0);

    // С картой — она сохраняется у плательщика и подставляется, когда поля в запросе нет.
    await bills.createBill({ ...base, payerCard: { number: '8600123456789012' } });
    const fromSaved = await bills.createBill(base);
    expect(
      decryptCardNumber((await prisma.bill.findUniqueOrThrow({ where: { id: fromSaved.billId } })).payerCardNumber),
    ).toBe('8600123456789012');

    // null — явно «без карты», даже если у плательщика есть сохранённая.
    const explicit = await bills.createBill({ ...base, payerCard: null });
    expect((await prisma.bill.findUniqueOrThrow({ where: { id: explicit.billId } })).payerCardNumber).toBeNull();
  });
});
