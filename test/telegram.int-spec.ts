import { ConfigModule } from '@nestjs/config';
import { Test } from '@nestjs/testing';
import { GrammyError } from 'grammy';
import type { ChatMemberUpdated, Message, User } from 'grammy/types';
import { BillsService } from '../src/bills';
import { GroupsService } from '../src/groups';
import { PrismaModule, PrismaService } from '../src/prisma';
import { buildWelcome } from '../src/telegram/bill-caption';
import {
  BillPublisherService,
  TELEGRAM_API,
  TelegramModule,
  TelegramUpdateHandler,
} from '../src/telegram';

const CHAT = { id: -1001111111111, type: 'supergroup' as const, title: 'Ofis', is_forum: true as const };
const tgUser = (id: number, first_name: string, extra: Partial<User> = {}): User => ({ id, is_bot: false, first_name, ...extra });
const ALI = tgUser(7_000_000_001, 'Ali', { last_name: 'Valiyev', username: 'ali' });
const BEK = tgUser(7_000_000_002, 'Bek');
const DILYA = tgUser(7_000_000_003, 'Dilya');
const BOT = tgUser(9_000_000_000, 'LunchBot', { is_bot: true });

let messageId = 100;
const message = (from: User, extra: Partial<Message> = {}): Message =>
  ({ message_id: messageId++, date: 0, chat: CHAT, from, ...extra }) as Message;

describe('Telegram-бот (PostgreSQL + фейковый Bot API)', () => {
  let prisma: PrismaService;
  let handler: TelegramUpdateHandler;
  let publisher: BillPublisherService;
  let bills: BillsService;
  let close: () => Promise<void>;
  let moduleRefGet: <T>(token: new (...args: never[]) => T) => T;
  const api = {
    sendPhoto: jest.fn(),
    getMe: jest.fn(),
    editMessageCaption: jest.fn(),
    getChatAdministrators: jest.fn(),
    getChatMember: jest.fn(),
    sendMessage: jest.fn(),
    editMessageReplyMarkup: jest.fn(),
  };

  // Модуль собирается заново для каждого теста: обработчик кеширует недавно
  // записанных участников в памяти, а база между тестами очищается.
  beforeEach(async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [ConfigModule.forRoot({ isGlobal: true, ignoreEnvVars: false }), PrismaModule, TelegramModule],
    })
      .overrideProvider(TELEGRAM_API)
      .useValue(api)
      .compile();
    await moduleRef.init();
    prisma = moduleRef.get(PrismaService);
    handler = moduleRef.get(TelegramUpdateHandler);
    publisher = moduleRef.get(BillPublisherService);
    bills = moduleRef.get(BillsService);
    moduleRefGet = (token) => moduleRef.get(token, { strict: false });
    close = () => moduleRef.close();
  });

  afterEach(async () => close());

  beforeEach(async () => {
    jest.resetAllMocks();
    api.sendPhoto.mockResolvedValue({ message_id: 555 });
    api.editMessageCaption.mockResolvedValue(true);
    await prisma.$executeRawUnsafe(
      'TRUNCATE bill_payments, bill_item_shares, bill_items, bills, group_members, users, groups CASCADE',
    );
  });

  const userByTg = (tg: User) => prisma.user.findUniqueOrThrow({ where: { telegramId: BigInt(tg.id) } });

  it('бота добавили: запоминает группу, добавившего и админов (без ботов)', async () => {
    api.getChatAdministrators.mockResolvedValue([
      { status: 'creator', user: ALI },
      { status: 'administrator', user: BOT },
      { status: 'administrator', user: DILYA },
    ]);
    await handler.onMyChatMember({
      chat: CHAT,
      from: BEK,
      date: 0,
      old_chat_member: { status: 'left', user: BOT },
      new_chat_member: { status: 'member', user: BOT },
    } as ChatMemberUpdated);

    const group = await prisma.group.findUniqueOrThrow({
      where: { telegramChatId: BigInt(CHAT.id) },
      include: { members: { include: { user: true } } },
    });
    expect(group.title).toBe('Ofis');
    expect(group.members.map((m) => m.user.fullName).sort()).toEqual(['Ali Valiyev', 'Bek', 'Dilya']);

    // Бот здоровается в группе; он не администратор — просит сделать его им.
    const [chatId, text] = api.sendMessage.mock.calls[0];
    expect(chatId).toBe(CHAT.id);
    expect(text).toContain('👋 Salom!');
    expect(text).toContain('Boshlash uchun «📱 Ilova» tugmasini bosing.');
    expect(text).toContain('Meni administrator qiling');
    // Распознавание чеков в тестах выключено — чтение с фото не обещаем.
    expect(text).not.toContain('rasmidan');

    // Сделали администратором — второй раз не здоровается.
    await handler.onMyChatMember({
      chat: CHAT,
      from: BEK,
      date: 0,
      old_chat_member: { status: 'member', user: BOT },
      new_chat_member: { status: 'administrator', user: BOT },
    } as ChatMemberUpdated);
    expect(api.sendMessage).toHaveBeenCalledTimes(1);
  });

  it('текст приветствия: чтение с фото — только когда оно включено; администратору — без просьбы', () => {
    const t = { welcome: 'Salom.', welcomePhoto: 'Rasm.', welcomeStart: 'Boshlash.', welcomeAdmin: 'Admin.' };
    expect(buildWelcome(t, { photo: true, isAdmin: true })).toBe('Salom. Rasm.\n\nBoshlash.');
    expect(buildWelcome(t, { photo: false, isAdmin: false })).toBe('Salom.\n\nBoshlash.\n\nAdmin.');
  });

  it('сообщения пополняют состав; вышедший участник помечается неактивным', async () => {
    await handler.onGroupMessage(message(ALI, { text: 'salom' }));
    await handler.onGroupMessage(message(ALI, { new_chat_members: [BEK, BOT] }));
    await handler.onGroupMessage(message(BEK, { left_chat_member: BEK }));

    const members = await prisma.groupMember.findMany({ include: { user: true } });
    const byName = Object.fromEntries(members.map((m) => [m.user.fullName, m]));
    expect(Object.keys(byName).sort()).toEqual(['Ali Valiyev', 'Bek']);
    expect(byName['Bek'].isActive).toBe(false);
    expect((await userByTg(ALI)).username).toBe('ali');
  });

  it('находит тему «Obeti»: при создании, по сообщению внутри темы и по /obeti от админа', async () => {
    const threadOf = async () =>
      (await prisma.group.findUnique({ where: { telegramChatId: BigInt(CHAT.id) } }))?.obetiThreadId;

    await handler.onGroupMessage(message(ALI, { message_thread_id: 10, forum_topic_created: { name: 'Futbol', icon_color: 0 } }));
    expect(await threadOf()).toBeNull();

    await handler.onGroupMessage(message(ALI, { message_thread_id: 11, forum_topic_created: { name: ' obeti ', icon_color: 0 } }));
    expect(await threadOf()).toBe(11);

    // Тема создана до бота: сообщение в ней ссылается на служебное «тема создана».
    await handler.onGroupMessage(
      message(BEK, {
        message_thread_id: 12,
        is_topic_message: true,
        reply_to_message: message(ALI, {
          message_thread_id: 12,
          forum_topic_created: { name: 'Obeti', icon_color: 0 },
        }) as Message & { reply_to_message: undefined },
      }),
    );
    expect(await threadOf()).toBe(12);

    api.getChatMember.mockResolvedValueOnce({ status: 'member', user: BEK });
    expect(await handler.onObetiCommand(message(BEK, { message_thread_id: 20, is_topic_message: true }))).toMatch(
      /administratorlari/,
    );
    expect(await threadOf()).toBe(12);

    api.getChatMember.mockResolvedValueOnce({ status: 'administrator', user: ALI });
    expect(await handler.onObetiCommand(message(ALI, { message_thread_id: 20, is_topic_message: true }))).toMatch(/Tayyor/);
    expect(await threadOf()).toBe(20);
  });

  async function publishedBill() {
    await handler.onGroupMessage(message(ALI, { message_thread_id: 11, forum_topic_created: { name: 'Obeti', icon_color: 0 } }));
    await handler.onGroupMessage(message(BEK, { text: 'men ham' }));
    await handler.onGroupMessage(message(DILYA, { text: 'men ham' }));
    const group = await prisma.group.findUniqueOrThrow({ where: { telegramChatId: BigInt(CHAT.id) } });
    const [ali, bek, dilya] = await Promise.all([userByTg(ALI), userByTg(BEK), userByTg(DILYA)]);

    const { billId } = await bills.createBill({
      groupId: group.id,
      payer: { userId: ali.id },
      payerCard: { number: '8600123456789012' },
      serviceFeePercent: 15,
      items: [
        { name: 'Хаш', totalPrice: 45_000, shares: [{ participant: ali.id }] },
        { name: 'Лагман', totalPrice: 42_000, shares: [{ participant: bek.id }] },
        { name: 'Норын', totalPrice: 48_000, shares: [{ participant: dilya.id }] },
      ],
    });
    await publisher.publish(billId);
    return billId;
  }

  it('публикует PNG в тему «Obeti» с кнопкой «To‘ladim» и запоминает message_id', async () => {
    const billId = await publishedBill();

    expect(api.sendPhoto).toHaveBeenCalledTimes(1);
    const [chatId, photo, options] = api.sendPhoto.mock.calls[0];
    expect(chatId).toBe(CHAT.id);
    expect(photo.filename).toBe('tushlik.png');
    expect(options.message_thread_id).toBe(11);
    expect(options.parse_mode).toBe('HTML');
    expect(options.caption).toContain('⛔ Bek — 48 300\n⛔ Dilya — 55 200');
    expect(options.caption).toContain('To‘ladi: 0/2.');
    // Своя сумма — в личку по «Mening summam»; карта копируется без пробелов.
    expect(options.reply_markup.inline_keyboard).toEqual([
      [{ text: 'To‘ladim', callback_data: `paid:${billId}` }],
      [{ text: '📋 Mening summam', callback_data: `my:${billId}` }],
      [{ text: '💳 8600 1234 5678 9012', copy_text: { text: '8600123456789012' } }],
    ]);
    expect((await prisma.bill.findUniqueOrThrow({ where: { id: billId } })).summaryMessageId).toBe(555);
  });

  it('«To‘ladim» отмечает оплату только нажавшего; повтор, плательщик и чужой получают свой ответ', async () => {
    const billId = await publishedBill();
    const press = (from: User) => handler.onCallbackQuery({ id: 'q', from, chat_instance: 'c', data: `paid:${billId}` });

    expect(await press(BEK)).toEqual({ text: '✅ To‘lov tasdiqlandi. Rahmat!' });
    const statuses = async () =>
      Object.fromEntries(
        (await prisma.billPayment.findMany({ where: { billId }, include: { user: true } })).map((p) => [p.user.fullName, p.status]),
      );
    expect(await statuses()).toEqual({ 'Ali Valiyev': 'PAID', Bek: 'PAID', Dilya: 'PENDING' });

    expect(api.editMessageCaption).toHaveBeenCalledTimes(1);
    const [chatId, msgId, edit] = api.editMessageCaption.mock.calls[0];
    expect([chatId, msgId]).toEqual([CHAT.id, 555]);
    expect(edit.caption).toContain('✅ Bek — 48 300\n⛔ Dilya — 55 200');
    expect(edit.caption).toContain('To‘ladi: 1/2.');
    // Нажавшему — квитанция в личку: кому, за что, сколько.
    expect(api.sendMessage).toHaveBeenCalledTimes(1);
    const [receiptChat, receipt] = api.sendMessage.mock.calls[0];
    expect(receiptChat).toBe(BEK.id);
    expect(receipt).toContain('Kimga: <b>Ali Valiyev</b> (8600 1234 5678 9012)');
    expect(receipt).toContain('Nima uchun: tushlik');
    expect(receipt).toContain('Лагман');
    expect(receipt).toContain('Qancha: <b>48 300 so‘m</b>');
    // Кнопка общая для всех — обычная, без значка и цвета.
    expect(edit.reply_markup.inline_keyboard[0][0]).toEqual({ text: 'To‘ladim', callback_data: `paid:${billId}` });

    expect(await press(BEK)).toEqual({ text: 'Siz ushbu chek uchun to‘lovni allaqachon tasdiqlagansiz' });
    expect(await press(ALI)).toEqual({ text: 'Bu chekni o‘zingiz to‘lagansiz — sizdan qarz yo‘q' });
    expect(await press(tgUser(1, 'Begona'))).toEqual({ text: 'Siz bu tushlik ishtirokchilari ro‘yxatida yo‘qsiz' });
    expect(api.editMessageCaption).toHaveBeenCalledTimes(1);

    await press(DILYA);
    const allPaid = api.editMessageCaption.mock.calls[1][2];
    expect(allPaid.caption).toContain('🎉 Hamma to‘ladi!');
    // Заплатили все — остаётся только «📱 Ilova» (в тестах Mini App не настроен — кнопок нет).
    expect(allPaid.reply_markup.inline_keyboard.flat()).toEqual([]);
  });

  it('«Mening summam» шлёт в личку только свою сумму; кто не открывал бота — ссылка на /start', async () => {
    const billId = await publishedBill();
    const press = (from: User) => handler.onCallbackQuery({ id: 'q', from, chat_instance: 'c', data: `my:${billId}` });
    api.sendMessage.mockResolvedValue({ message_id: 1 });

    expect(await press(BEK)).toEqual({ text: '📩 Summangiz botdan shaxsiy xabarda yuborildi' });
    const [chatId, text, options] = api.sendMessage.mock.calls[0];
    expect(chatId).toBe(BEK.id);
    expect(text).toContain('Sizning ulushingiz: <b>48 300 so‘m</b>');
    expect(text).not.toContain('55 200');
    expect(options.reply_markup.inline_keyboard).toEqual([
      [{ text: '📋 48 300 so‘m', copy_text: { text: '48300' } }],
      [{ text: '💳 8600 1234 5678 9012', copy_text: { text: '8600123456789012' } }],
      [{ text: '⛔ To‘ladim', callback_data: `paid:${billId}`, style: 'danger' }],
    ]);

    // Бот не может написать первым → Telegram откроет чат с ботом, а /start пришлёт сумму.
    api.sendMessage.mockRejectedValueOnce(
      new GrammyError('403', { ok: false, error_code: 403, description: "Forbidden: bot can't initiate conversation with a user" }, 'sendMessage', {}),
    );
    expect(await press(DILYA)).toEqual({ url: `https://t.me/lunch_test_bot?start=my_${billId}` });
    const start = (from: User, payload?: string) =>
      handler.onPrivateStart({ message_id: 1, date: 0, chat: { id: from.id, type: 'private', first_name: from.first_name }, from } as Message, payload);
    expect(await start(DILYA, `my_${billId}`)).toBe('');
    expect(api.sendMessage).toHaveBeenLastCalledWith(DILYA.id, expect.stringContaining('55 200'), expect.anything());
    expect(await start(DILYA)).toContain('Salom!');

    expect(await press(ALI)).toEqual({ text: 'Bu chekni o‘zingiz to‘lagansiz — sizdan qarz yo‘q', showAlert: false });
    expect(await press(tgUser(1, 'Begona'))).toEqual({ text: 'Siz bu tushlik ishtirokchilari ro‘yxatida yo‘qsiz', showAlert: false });
    // «⛔ To‘ladim» в личном сообщении: оплата отмечена, кнопка там стала зелёной «✅ To‘ladim».
    const dm = {
      message_id: 77,
      date: 0,
      chat: { id: BEK.id, type: 'private', first_name: 'Bek' },
      reply_markup: { inline_keyboard: options.reply_markup.inline_keyboard },
    } as unknown as Message;
    await handler.onCallbackQuery({ id: 'q', from: BEK, chat_instance: 'c', data: `paid:${billId}`, message: dm });
    const [dmChat, dmId, markup] = api.editMessageReplyMarkup.mock.calls[0];
    expect([dmChat, dmId]).toEqual([BEK.id, 77]);
    expect(markup.reply_markup.inline_keyboard.at(-1)).toEqual([{ text: '✅ To‘ladim', callback_data: `paid:${billId}`, style: 'success' }]);
    expect(await press(BEK)).toEqual({
      text: 'Siz bu chek uchun 48 300 so‘m to‘lovni allaqachon tasdiqlagansiz',
      showAlert: true,
    });
  });

  it('одновременные нажатия подтверждают оплату один раз', async () => {
    const billId = await publishedBill();
    const results = await Promise.all(
      Array.from({ length: 5 }, () => handler.onCallbackQuery({ id: 'q', from: BEK, chat_instance: 'c', data: `paid:${billId}` })),
    );
    expect(results.filter((r) => r?.text?.startsWith('✅'))).toHaveLength(1);
  });

  it('темы форума: бот запоминает увиденные, чеки идут в выбранную; удалённая тема — в сам чат', async () => {
    const groups = moduleRefGet(GroupsService);
    await handler.onGroupMessage(message(ALI, { message_thread_id: 30, forum_topic_created: { name: 'Cheklar', icon_color: 1 } }));
    // О теме, созданной до бота, он узнаёт из первого сообщения в ней.
    await handler.onGroupMessage(
      message(BEK, {
        message_thread_id: 31,
        is_topic_message: true,
        text: 'salom',
        reply_to_message: { forum_topic_created: { name: 'Umumiy gap', icon_color: 1 } } as Message['reply_to_message'],
      }),
    );
    const group = await prisma.group.findUniqueOrThrow({ where: { telegramChatId: BigInt(CHAT.id) } });
    expect(await groups.topics(group.id)).toEqual({
      current: null,
      topics: [
        { threadId: 30, name: 'Cheklar' },
        { threadId: 31, name: 'Umumiy gap' },
      ],
    });

    expect(await groups.chooseTopic(group.id, 99)).toBe(false);
    expect(await groups.chooseTopic(group.id, 30)).toBe(true);
    // Выбор сделан руками: тема с названием «Obeti» его больше не перебивает.
    await handler.onGroupMessage(message(ALI, { message_thread_id: 40, forum_topic_created: { name: 'Obeti', icon_color: 1 } }));
    expect((await groups.topics(group.id)).current).toBe(30);

    const ali = await userByTg(ALI);
    const create = () =>
      bills.createBill({
        groupId: group.id,
        payer: { userId: ali.id },
        payerCard: { number: '8600123456789012' },
        serviceFeePercent: 0,
        items: [{ name: 'Choy', totalPrice: 5_000, shares: [{ participant: ali.id }] }],
      });
    await publisher.publish((await create()).billId);
    expect(api.sendPhoto.mock.calls[0][2].message_thread_id).toBe(30);

    // Тему удалили: чек всё равно доходит — в сам чат, а тема забывается.
    api.sendPhoto.mockRejectedValueOnce(
      new GrammyError('400', { ok: false, error_code: 400, description: 'Bad Request: message thread not found' }, 'sendPhoto', {}),
    );
    await publisher.publish((await create()).billId);
    expect(api.sendPhoto.mock.calls[2][2]).not.toHaveProperty('message_thread_id');
    expect(await groups.topics(group.id)).toMatchObject({ current: null, topics: [{ name: 'Obeti' }, { name: 'Umumiy gap' }] });
  });

  it('чужие callback-кнопки игнорирует; без темы «Obeti» чек уходит в сам чат; группа переживает превращение в супергруппу', async () => {
    expect(await handler.onCallbackQuery({ id: 'q', from: BEK, chat_instance: 'c', data: 'something' })).toBeNull();

    await handler.onGroupMessage(message(ALI, { text: 'salom' }));
    const group = await prisma.group.findUniqueOrThrow({ where: { telegramChatId: BigInt(CHAT.id) } });
    const ali = await userByTg(ALI);
    const { billId } = await bills.createBill({
      groupId: group.id,
      payer: { userId: ali.id },
      payerCard: { number: '8600123456789012' },
      serviceFeePercent: 0,
      items: [{ name: 'Choy', totalPrice: 5_000, shares: [{ participant: ali.id }] }],
    });
    // Обычная группа или форум без темы «Obeti»: таблица уходит в чат без message_thread_id.
    await publisher.publish(billId);
    const [chatId, , options] = api.sendPhoto.mock.calls[0];
    expect(chatId).toBe(CHAT.id);
    expect(options).not.toHaveProperty('message_thread_id');

    // Группу сделали супергруппой — id чата сменился, группа и её чеки те же.
    const NEW_CHAT_ID = -1003333333333;
    await handler.onGroupMessage(message(ALI, { migrate_to_chat_id: NEW_CHAT_ID }));
    const moved = await prisma.group.findUniqueOrThrow({ where: { id: group.id } });
    expect(Number(moved.telegramChatId)).toBe(NEW_CHAT_ID);
    expect(await prisma.group.count()).toBe(1);
  });
});
