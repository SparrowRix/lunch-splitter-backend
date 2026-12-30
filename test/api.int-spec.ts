import { NestFastifyApplication } from '@nestjs/platform-fastify';
import { Test } from '@nestjs/testing';
import { AppModule } from '../src/app.module';
import { signInitData } from '../src/auth';
import { decryptCardNumber } from '../src/bills';
import { createHttpAdapter } from '../src/http-adapter';
import { PrismaService } from '../src/prisma';
import { ANTHROPIC_CLIENT, ReceiptImageStore } from '../src/receipts';
import { TELEGRAM_API } from '../src/telegram';

const BOT_TOKEN = '123456:TEST-api-token';
const CHAT_ID = -1002222222222;
const ALI = { id: 8_000_000_001, first_name: 'Ali', last_name: 'Valiyev' };
const BEK = { id: 8_000_000_002, first_name: 'Bek' };
const STRANGER = { id: 8_000_000_009, first_name: 'Begona' };

function auth(user: { id: number; first_name: string }, startParam?: string): string {
  const fields: Record<string, string> = {
    user: JSON.stringify(user),
    auth_date: String(Math.floor(Date.now() / 1000)),
    query_id: 'AAH',
  };
  if (startParam) fields.start_param = startParam;
  return `tma ${signInitData(fields, BOT_TOKEN)}`;
}

describe('HTTP API Mini App (PostgreSQL + фейковый Bot API)', () => {
  let app: NestFastifyApplication;
  let prisma: PrismaService;
  let groupId: string;
  const api = {
    sendPhoto: jest.fn(),
    editMessageCaption: jest.fn(),
    editMessageMedia: jest.fn(),
    deleteMessage: jest.fn(),
    sendDocument: jest.fn(),
    sendMessage: jest.fn(),
    getChatMember: jest.fn(),
    getChatAdministrators: jest.fn(),
    getMe: jest.fn(),
  };
  // Фейковый клиент Claude: настоящий вызов модели стоит денег и требует ключа.
  const claudeCreate = jest.fn();
  const claude = { beta: { messages: { create: claudeCreate } } };

  const savedEnv = { ...process.env };

  beforeAll(async () => {
    process.env.BOT_TOKEN = BOT_TOKEN;
    process.env.BOT_POLLING = 'false';
    process.env.MINI_APP_SHORT_NAME = 'tushlik';
    process.env.BOT_USERNAME = 'lunch_test_bot';
    process.env.RECEIPT_RECOGNITION_PER_HOUR = '3';
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(TELEGRAM_API)
      .useValue(api)
      .overrideProvider(ANTHROPIC_CLIENT)
      .useValue(claude)
      .compile();
    app = moduleRef.createNestApplication<NestFastifyApplication>(createHttpAdapter());
    await app.init();
    await app.getHttpAdapter().getInstance().ready();
    prisma = app.get(PrismaService);
  });

  afterAll(async () => {
    await app.close();
    process.env = savedEnv;
  });

  beforeEach(async () => {
    jest.resetAllMocks();
    api.sendPhoto.mockResolvedValue({ message_id: 777 });
    api.editMessageCaption.mockResolvedValue(true);
    // По умолчанию Telegram говорит «в группе» только про Али и Бека.
    api.getChatMember.mockImplementation(async (_chat: number, userId: number) => ({
      status: [ALI.id, BEK.id].includes(userId) ? 'member' : 'left',
      user: { id: userId },
    }));
    await prisma.$executeRawUnsafe(
      'TRUNCATE bill_payments, bill_item_shares, bill_items, bills, group_members, users, groups CASCADE',
    );
    groupId = (
      await prisma.group.create({ data: { telegramChatId: BigInt(CHAT_ID), title: 'Ofis', obetiThreadId: 5 } })
    ).id;
  });

  const call = (method: 'GET' | 'POST' | 'PUT' | 'DELETE', url: string, authorization?: string, payload?: object) =>
    app.inject({ method, url, headers: authorization ? { authorization } : {}, payload });

  it('распознавание чека: фото → позиции для формы; только участникам и с лимитом', async () => {
    claudeCreate.mockResolvedValue({
      model: 'claude-opus-5-5',
      stop_reason: 'end_turn',
      stop_details: null,
      content: [
        {
          type: 'text',
          text: JSON.stringify({
            is_receipt: true,
            items: [
              { name: 'Хаш', quantity: 1, total_price: 45000 },
              { name: 'Патыр', quantity: 2, total_price: 12000 },
            ],
            service_fee_percent: 15,
            service_fee_amount: 8550,
            total: 65550,
            notes: '',
          }),
        },
      ],
      usage: { input_tokens: 1800, output_tokens: 150 },
    });
    const me = (await call('GET', '/api/me', auth(ALI, groupId))).json();
    expect(me.features).toEqual({ receiptRecognition: true });

    // Фото больше лимита Fastify по умолчанию (1 МБ) должно проходить.
    const image = Buffer.alloc(2 * 1024 * 1024, 7).toString('base64');
    const url = `/api/groups/${groupId}/receipts/recognize`;
    const ok = await call('POST', url, auth(ALI), { mediaType: 'image/jpeg', image });
    expect(ok.statusCode).toBe(200);
    expect(ok.json()).toEqual({
      items: [
        { name: 'Хаш', quantity: 1, totalPrice: 45_000 },
        { name: 'Патыр', quantity: 2, totalPrice: 12_000 },
      ],
      serviceFeePercent: 15,
      receiptTotal: 65_550,
      warnings: [],
      imageId: expect.any(String),
    });
    const sent = claudeCreate.mock.calls[0][0].messages[0].content[0].source;
    expect(sent).toEqual({ type: 'base64', media_type: 'image/jpeg', data: image });

    expect((await call('POST', url, auth(STRANGER), { mediaType: 'image/jpeg', image })).statusCode).toBe(403);
    expect((await call('POST', url, auth(ALI), { mediaType: 'image/gif', image })).statusCode).toBe(400);
    expect((await call('POST', url, auth(ALI), { mediaType: 'image/jpeg', image: 'not base64!!' })).statusCode).toBe(400);

    // Лимит 3 в час (RECEIPT_RECOGNITION_PER_HOUR): 1 уже потрачен.
    await call('POST', url, auth(ALI), { mediaType: 'image/jpeg', image: 'AAAAAAAAAAAAAAAAAAAA' });
    await call('POST', url, auth(ALI), { mediaType: 'image/jpeg', image: 'AAAAAAAAAAAAAAAAAAAA' });
    const limited = await call('POST', url, auth(ALI), { mediaType: 'image/jpeg', image: 'AAAAAAAAAAAAAAAAAAAA' });
    expect(limited.statusCode).toBe(429);
    expect(claudeCreate).toHaveBeenCalledTimes(3);

    // Ошибка модели — понятный 422, а не 500.
    claudeCreate.mockResolvedValueOnce({ stop_reason: 'refusal', stop_details: null, content: [], usage: {} });
    await call('GET', '/api/me', auth(BEK, groupId));
    const refused = await call('POST', url, auth(BEK), { mediaType: 'image/png', image: 'AAAAAAAAAAAAAAAAAAAA' });
    expect(refused.statusCode).toBe(422);
    expect(refused.json().message).toBe('Bu rasmni o‘qib bo‘lmadi');
  });

  it('язык: по умолчанию из Telegram, выбор в Mini App сохраняется; ошибки и подписи — на языке человека', async () => {
    const RU_ALI = { ...ALI, language_code: 'ru' };
    // Язык Telegram: ru и en — наши, остальные и отсутствие — узбекский.
    expect((await call('GET', '/api/me', auth(RU_ALI, groupId))).json().language).toBe('ru');
    expect((await call('GET', '/api/me', auth({ ...BEK, language_code: 'de' } as typeof BEK, groupId))).json().language).toBe('uz');
    expect((await call('GET', '/api/me', auth(BEK))).json().language).toBe('uz');

    // Ошибка с кодом — на языке запроса.
    const missing = '3f2b8c1e-5d4a-4b7e-9c1d-2a3b4c5d6e7f';
    const ruError = await call('GET', `/api/bills/${missing}`, auth(RU_ALI));
    expect(ruError.statusCode).toBe(404);
    expect(ruError.json()).toMatchObject({ code: 'BILL_NOT_FOUND', message: 'Чек не найден' });
    expect((await call('GET', `/api/bills/${missing}`, auth(BEK))).json().message).toBe('Chek topilmadi');
    expect((await call('POST', '/api/cards', auth(RU_ALI), { number: '1234' })).json().message).toBe(
      'Номер карты должен состоять из 16 цифр',
    );

    // Выбор в Mini App важнее языка Telegram и сохраняется.
    const chosen = await call('PUT', '/api/me/language', auth(RU_ALI), { language: 'en' });
    expect(chosen.statusCode).toBe(200);
    expect(chosen.json()).toEqual({ language: 'en' });
    expect((await call('GET', '/api/me', auth(RU_ALI))).json().language).toBe('en');
    expect((await call('GET', `/api/bills/${missing}`, auth(RU_ALI))).json().message).toBe('Bill not found');
    expect((await call('PUT', '/api/me/language', auth(RU_ALI), { language: 'de' })).statusCode).toBe(400);

    // Подписи графика статистики — тоже на языке человека.
    const week = (await call('GET', `/api/groups/${groupId}/stats?period=week`, auth(RU_ALI))).json();
    expect(['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']).toContain(week.buckets[0].label);
  });

  it('без initData или с чужой подписью — 401', async () => {
    expect((await call('GET', '/api/me')).statusCode).toBe(401);
    const forged = auth(ALI).replace('Ali', 'Bob');
    expect((await call('GET', '/api/me', forged)).statusCode).toBe(401);
  });

  it('/me: открыто из группы — участник проверяется в Telegram и запоминается', async () => {
    const response = await call('GET', '/api/me', auth(ALI, groupId));
    expect(response.statusCode).toBe(200);
    const body = response.json();
    expect(body.user.fullName).toBe('Ali Valiyev');
    expect(body.startGroupId).toBe(groupId);
    expect(body.groups).toEqual([{ id: groupId, title: 'Ofis', language: 'uz' }]);
    expect(api.getChatMember).toHaveBeenCalledWith(CHAT_ID, ALI.id);

    // Повторно в Telegram уже не ходим.
    await call('GET', '/api/me', auth(ALI, groupId));
    expect(api.getChatMember).toHaveBeenCalledTimes(1);
  });

  it('чужой группы не видно: 403, а /me не подставляет её', async () => {
    expect((await call('GET', `/api/groups/${groupId}/members`, auth(STRANGER))).statusCode).toBe(403);
    const me = (await call('GET', '/api/me', auth(STRANGER, groupId))).json();
    expect(me.startGroupId).toBeNull();
    expect(me.groups).toEqual([]);
  });

  async function createLunch() {
    await call('GET', '/api/me', auth(BEK, groupId));
    const members = (await call('GET', `/api/groups/${groupId}/members`, auth(ALI))).json();
    const ali = members.members.find((m: { fullName: string }) => m.fullName === 'Ali Valiyev').userId;
    const bek = members.members.find((m: { fullName: string }) => m.fullName === 'Bek').userId;
    const response = await call('POST', `/api/groups/${groupId}/bills`, auth(ALI), {
      payer: { userId: ali },
      payerCard: { number: '8600 1234 5678 9012', bank: 'Kapitalbank' },
      serviceFeePercent: 15,
      guests: [{ key: 'g1', fullName: 'Timur' }],
      items: [
        { name: 'Хаш', totalPrice: 45_000, shares: [{ participant: ali }] },
        { name: 'Лагман', totalPrice: 42_000, shares: [{ participant: bek }] },
        // «Umumiy» — на всех поровну; в «Sevimli taomlar» не попадает.
        { name: 'Чай', totalPrice: 12_000, shared: true, shares: [{ participant: ali }, { participant: bek }, { participant: 'g1' }] },
      ],
    });
    return { response, ali, bek };
  }

  it('участники, предпросмотр, создание и публикация чека', async () => {
    const { response, ali } = await createLunch();
    expect(response.statusCode).toBe(201);
    expect(response.json()).toMatchObject({ published: true, totalAmount: 113_850 });

    const [, , options] = api.sendPhoto.mock.calls[0];
    expect(options.message_thread_id).toBe(5);
    expect(options.reply_markup.inline_keyboard[0]).toEqual([
      { text: 'To‘ladim', callback_data: `paid:${response.json().billId}` },
      { text: '📱 Ilova', url: `https://t.me/lunch_test_bot/tushlik?startapp=${groupId}` },
    ]);

    const members = (await call('GET', `/api/groups/${groupId}/members`, auth(ALI))).json();
    expect(members.group).toEqual({ id: groupId, title: 'Ofis', hasObetiTopic: true });
    expect(members.members.map((m: { fullName: string; isGuest: boolean }) => [m.fullName, m.isGuest])).toEqual([
      ['Ali Valiyev', false],
      ['Bek', false],
      ['Timur', true],
    ]);
    // lunchCount — сколько раз обедал с группой: по нему Mini App показывает частых первыми.
    expect(members.members.map((m: { lunchCount: number }) => m.lunchCount)).toEqual([1, 1, 1]);
    expect(members.members[0]).toMatchObject({
      isMe: true,
      card: { number: '8600123456789012', bank: 'Kapitalbank' },
      cards: [{ number: '8600123456789012', holder: null, bank: 'Kapitalbank' }],
    });

    const preview = await call('POST', `/api/groups/${groupId}/bills/preview`, auth(ALI), {
      serviceFeePercent: 10,
      receiptTotal: 50_000,
      items: [{ name: 'Плов', totalPrice: 45_000, shares: [{ participant: ali }] }],
    });
    expect(preview.statusCode).toBe(200);
    expect(preview.json()).toMatchObject({ totalAmount: 50_000, expectedTotal: 49_500, totalDifference: 500 });
  });

  it('ошибки ввода — 400 с понятным сообщением', async () => {
    await call('GET', '/api/me', auth(ALI, groupId));
    const noEaters = await call('POST', `/api/groups/${groupId}/bills/preview`, auth(ALI), {
      serviceFeePercent: 15,
      items: [{ name: 'Хаш', totalPrice: 45_000, shares: [] }],
    });
    expect(noEaters.statusCode).toBe(400);
    expect(noEaters.json().message).toMatch(/^items\.0\.shares/);

    const tooLow = await call('POST', `/api/groups/${groupId}/bills/preview`, auth(ALI), {
      serviceFeePercent: 15,
      receiptTotal: 1,
      items: [{ name: 'Хаш', totalPrice: 45_000, shares: [{ participant: 'x' }] }],
    });
    expect(tooLow.statusCode).toBe(400);
    expect(tooLow.json().message).toMatch(/меньше суммы позиций/);
  });

  it('гость, добавленный в этом же чеке, может быть плательщиком', async () => {
    await call('GET', '/api/me', auth(ALI, groupId));
    const me = (await call('GET', '/api/me', auth(ALI))).json();
    const response = await call('POST', `/api/groups/${groupId}/bills`, auth(ALI), {
      payer: { guestKey: 'g1' },
      payerCard: { number: '9860123456789012' },
      serviceFeePercent: 0,
      guests: [{ key: 'g1', fullName: 'Kassir' }],
      items: [{ name: 'Плов', totalPrice: 40_000, shares: [{ participant: me.user.id }, { participant: 'g1' }] }],
    });
    expect(response.statusCode).toBe(201);
    const bill = await prisma.bill.findUniqueOrThrow({ where: { id: response.json().billId }, include: { payments: true } });
    expect(bill.payerName).toBe('Kassir');
    // Чек внёс не плательщик — в подписи в группе видно, кто.
    expect(api.sendPhoto.mock.calls[0][2].caption).toContain('✍️ Kiritdi: Ali Valiyev');
    expect(bill.payments.find((p) => p.userId === bill.payerId)?.status).toBe('PAID');
    expect(await prisma.user.count({ where: { fullName: 'Kassir' } })).toBe(1);
  });

  it('гость с @username: человек появился — чеки гостя переходят к нему, второй записи нет', async () => {
    const TIMUR = { id: 8_000_000_003, first_name: 'Timur', last_name: 'T', username: 'Timur_T' };
    const me = (await call('GET', '/api/me', auth(ALI, groupId))).json();
    const lunch = (guests: object[], shares: object[]) =>
      call('POST', `/api/groups/${groupId}/bills`, auth(ALI), {
        payer: { userId: me.user.id },
        payerCard: null,
        serviceFeePercent: 0,
        guests,
        items: [{ name: 'Плов', totalPrice: 40_000, shares: [{ participant: me.user.id }, ...shares] }],
      });

    const wrong = await lunch([{ key: 'g1', fullName: 'Timur', username: '@ти' }], [{ participant: 'g1' }]);
    expect(wrong.statusCode).toBe(400);

    const first = await lunch([{ key: 'g1', fullName: 'Timur', username: ' @timur_t ' }], [{ participant: 'g1' }]);
    expect(first.statusCode).toBe(201);
    // Тот же username в следующем чеке — тот же гость, а не новый.
    expect((await lunch([{ key: 'g1', fullName: 'Тимур', username: 't.me/Timur_T' }], [{ participant: 'g1' }])).statusCode).toBe(201);
    const guest = await prisma.user.findFirstOrThrow({ where: { telegramId: null } });
    expect(guest).toMatchObject({ fullName: 'Timur', username: 'timur_t' });
    expect(await prisma.billPayment.count({ where: { userId: guest.id, status: 'PENDING' } })).toBe(2);

    // Тимур открыл приложение (в группе его бот не видит — чеки всё равно его).
    await call('GET', '/api/me', auth(TIMUR));
    expect(await prisma.user.count({ where: { telegramId: null } })).toBe(0);
    const timur = await prisma.user.findUniqueOrThrow({ where: { telegramId: BigInt(TIMUR.id) } });
    expect(await prisma.billPayment.count({ where: { userId: timur.id, status: 'PENDING' } })).toBe(2);
    expect(await prisma.billItemShare.count({ where: { userId: timur.id } })).toBe(2);

    const members = (await call('GET', `/api/groups/${groupId}/members`, auth(ALI))).json();
    expect(members.members.map((m: { fullName: string; isGuest: boolean }) => [m.fullName, m.isGuest])).toEqual([
      ['Ali Valiyev', false],
      ['Timur T', false],
    ]);

    // Теперь @username сразу указывает на него самого; дважды в один чек — нельзя.
    expect((await lunch([{ key: 'g1', fullName: 'Timur', username: 'timur_t' }], [{ participant: 'g1' }])).statusCode).toBe(201);
    expect(await prisma.user.count()).toBe(2);
    expect(await prisma.billPayment.count({ where: { userId: timur.id } })).toBe(3);
    const twice = await lunch([{ key: 'g1', fullName: 'Timur', username: 'timur_t' }], [{ participant: timur.id }, { participant: 'g1' }]);
    expect(twice.statusCode).toBe(400);
  });

  it('повтор с тем же clientRequestId не создаёт второй чек и не шлёт его в группу повторно', async () => {
    const me = (await call('GET', '/api/me', auth(ALI, groupId))).json();
    const payload = {
      clientRequestId: '0b6b2a1e-0c5e-4a39-9f1f-3f0d7a7b2c11',
      payer: { userId: me.user.id },
      payerCard: { number: '8600123456789012' },
      serviceFeePercent: 0,
      items: [{ name: 'Плов', totalPrice: 40_000, shares: [{ participant: me.user.id }] }],
    };
    const [first, second, third] = await Promise.all([
      call('POST', `/api/groups/${groupId}/bills`, auth(ALI), payload),
      call('POST', `/api/groups/${groupId}/bills`, auth(ALI), payload),
      call('POST', `/api/groups/${groupId}/bills`, auth(ALI), payload),
    ]);
    const ids = new Set([first, second, third].map((r) => r.json().billId));
    expect(ids.size).toBe(1);
    expect(await prisma.bill.count()).toBe(1);
    expect(api.sendPhoto).toHaveBeenCalledTimes(1);

    // Тот же ключ от другого пользователя — ошибка, а не чужой чек.
    await call('GET', '/api/me', auth(BEK, groupId));
    expect((await call('POST', `/api/groups/${groupId}/bills`, auth(BEK), payload)).statusCode).toBe(400);
  });

  it('если отправить в группу не вышло, чек всё равно сохранён', async () => {
    api.sendPhoto.mockRejectedValue(new Error('Bad Request: not enough rights to send photos'));
    const { response } = await createLunch();
    expect(response.statusCode).toBe(201);
    expect(response.json()).toMatchObject({ published: false, publishError: expect.stringContaining('not enough rights') });
    expect(await prisma.bill.count()).toBe(1);
  });

  it('долги: «Qarzlarim», «To‘ladim» из приложения и отметки плательщика', async () => {
    const { response, bek } = await createLunch();
    const billId = response.json().billId;

    const bekDebts = (await call('GET', '/api/debts', auth(BEK))).json();
    expect(bekDebts.owedToMe).toEqual([]);
    expect(bekDebts.myDebts).toHaveLength(1);
    expect(bekDebts.myDebts[0]).toMatchObject({
      billId,
      groupTitle: 'Ofis',
      payerName: 'Ali Valiyev',
      payerCardNumber: '8600123456789012',
      payerCardBank: 'Kapitalbank',
      dishes: ['Лагман', 'Чай'],
      amountDue: 52_900,
      status: 'PENDING',
    });

    const aliView = (await call('GET', '/api/debts', auth(ALI))).json();
    expect(aliView.myDebts).toEqual([]);
    expect(aliView.owedToMe[0]).toMatchObject({ billId, pendingAmount: 57_500 });
    const guest = aliView.owedToMe[0].debtors.find((d: { isGuest: boolean }) => d.isGuest);

    // Бек платит из приложения — подпись в группе обновляется.
    const pay = await call('POST', `/api/bills/${billId}/pay`, auth(BEK));
    expect(pay.json()).toEqual({ result: 'CONFIRMED', message: '✅ To‘lov tasdiqlandi. Rahmat!' });
    expect(api.editMessageCaption).toHaveBeenCalledTimes(1);
    expect((await call('POST', `/api/bills/${billId}/pay`, auth(BEK))).json().result).toBe('ALREADY_PAID');

    // Отмечать других может только плательщик.
    const notPayer = await call('PUT', `/api/bills/${billId}/payments/${guest.userId}`, auth(BEK), { status: 'PAID' });
    expect(notPayer.statusCode).toBe(403);
    const byPayer = await call('PUT', `/api/bills/${billId}/payments/${guest.userId}`, auth(ALI), { status: 'PAID' });
    expect(byPayer.json()).toEqual({ result: 'UPDATED' });
    const again = await call('PUT', `/api/bills/${billId}/payments/${guest.userId}`, auth(ALI), { status: 'PAID' });
    expect(again.json()).toEqual({ result: 'UNCHANGED' });

    const after = (await call('GET', '/api/debts', auth(ALI))).json();
    expect(after.owedToMe[0].pendingAmount).toBe(0);
    expect((await call('GET', '/api/debts', auth(BEK))).json().myDebts[0].status).toBe('PAID');

    // Плательщик может снять ошибочную отметку.
    await call('PUT', `/api/bills/${billId}/payments/${bek}`, auth(ALI), { status: 'PENDING' });
    expect((await call('GET', '/api/debts', auth(BEK))).json().myDebts[0].status).toBe('PENDING');
  });

  it('язык группы: меняет любой участник; подпись и кнопки в группе — на этом языке', async () => {
    const { response } = await createLunch();
    const billId = response.json().billId;
    expect((await call('GET', '/api/me', auth(ALI))).json().groups).toEqual([{ id: groupId, title: 'Ofis', language: 'uz' }]);

    expect((await call('PUT', `/api/groups/${groupId}/language`, auth(STRANGER), { language: 'ru' })).statusCode).toBe(403);
    expect((await call('PUT', `/api/groups/${groupId}/language`, auth(BEK), { language: 'xx' })).statusCode).toBe(400);
    const changed = await call('PUT', `/api/groups/${groupId}/language`, auth(BEK), { language: 'ru' });
    expect(changed.json()).toEqual({ language: 'ru' });
    expect((await call('GET', '/api/me', auth(ALI))).json().groups[0].language).toBe('ru');

    // Уже отправленный чек переходит на новый язык при следующем обновлении подписи.
    await call('POST', `/api/bills/${billId}/pay`, auth(BEK));
    const [, , options] = api.editMessageCaption.mock.calls[0];
    expect(options.caption).toContain('<b>Счёт за обед</b>');
    expect(options.caption).toContain('Оплатили: 1/2');
    expect(options.caption).toContain('Timur (гость)');
    expect(options.reply_markup.inline_keyboard[0][0].text).toBe('Оплатил');
    expect(options.reply_markup.inline_keyboard[1][0].text).toBe('📋 Моя сумма');
  });

  it('тема для чеков: список известных тем и выбор из настроек — любому участнику группы', async () => {
    await call('GET', '/api/me', auth(BEK, groupId));
    await prisma.groupTopic.createMany({
      data: [
        { groupId, threadId: 5, name: 'Obeti' },
        { groupId, threadId: 8, name: 'Cheklar' },
      ],
    });
    const url = `/api/groups/${groupId}`;
    expect((await call('GET', `${url}/topics`, auth(BEK))).json()).toEqual({
      current: 5,
      topics: [
        { threadId: 8, name: 'Cheklar' },
        { threadId: 5, name: 'Obeti' },
      ],
    });
    expect((await call('GET', `${url}/topics`, auth(STRANGER))).statusCode).toBe(403);
    expect((await call('PUT', `${url}/topic`, auth(BEK), { threadId: 77 })).statusCode).toBe(400);
    expect((await call('PUT', `${url}/topic`, auth(BEK), { threadId: 8 })).json().current).toBe(8);
    // null — слать в сам чат.
    expect((await call('PUT', `${url}/topic`, auth(BEK), { threadId: null })).json().current).toBeNull();
    expect((await prisma.group.findUniqueOrThrow({ where: { id: groupId } })).topicPinned).toBe(true);
  });

  it('отчёт за месяц: бот присылает Excel в личку тому, кто запросил', async () => {
    await createLunch();
    api.sendDocument.mockResolvedValue({ message_id: 1 });
    expect((await call('POST', `/api/groups/${groupId}/report`, auth(STRANGER), {})).statusCode).toBe(403);
    expect((await call('POST', `/api/groups/${groupId}/report`, auth(ALI), { month: '2026-13' })).statusCode).toBe(400);

    const sent = await call('POST', `/api/groups/${groupId}/report`, auth(ALI), {});
    expect(sent.statusCode).toBe(200);
    expect(sent.json()).toMatchObject({ sent: true, bills: 1 });
    const [chat, , options] = api.sendDocument.mock.calls[0];
    expect(chat).toBe(ALI.id);
    expect(options.caption).toContain('Ofis');

    // В другом месяце чеков нет — отчёт пустой, но приходит.
    const empty = await call('POST', `/api/groups/${groupId}/report`, auth(ALI), { month: '2020-01' });
    expect(empty.json()).toEqual({ sent: true, month: '2020-01', bills: 0 });
  });

  it('фото чека: сохраняется при распознавании, прикрепляется к чеку, видно участникам, удаляется по сроку', async () => {
    claudeCreate.mockResolvedValue({
      model: 'claude-opus-5-5',
      stop_reason: 'end_turn',
      stop_details: null,
      content: [
        {
          type: 'text',
          text: JSON.stringify({
            is_receipt: true,
            items: [{ name: 'Плов', quantity: 1, total_price: 40000 }],
            service_fee_percent: 0,
            service_fee_amount: 0,
            total: 40000,
            notes: '',
          }),
        },
      ],
      usage: { input_tokens: 1, output_tokens: 1 },
    });
    const bek = (await call('GET', '/api/me', auth(BEK, groupId))).json().user.id;
    const ali = (await call('GET', '/api/me', auth(ALI, groupId))).json().user.id;
    const photo = Buffer.from('фото чека — тестовые байты, не настоящий JPEG');
    const recognized = await call('POST', `/api/groups/${groupId}/receipts/recognize`, auth(BEK), {
      mediaType: 'image/jpeg',
      image: photo.toString('base64'),
    });
    const { imageId } = recognized.json();
    expect(imageId).toEqual(expect.any(String));

    const bill = (receiptImageId: string, who: typeof BEK, payer: string) =>
      call('POST', `/api/groups/${groupId}/bills`, auth(who), {
        receiptImageId,
        payer: { userId: payer },
        payerCard: { number: '9860111122223333' },
        serviceFeePercent: 0,
        items: [{ name: 'Плов', totalPrice: 40_000, shares: [{ participant: ali }, { participant: bek }] }],
      });
    // Чужое фото к своему чеку не прикрепить.
    const foreign = (await bill(imageId, ALI, ali)).json().billId;
    expect((await call('GET', `/api/bills/${foreign}`, auth(ALI))).json().hasReceiptImage).toBe(false);
    expect((await call('GET', `/api/bills/${foreign}/receipt-image`, auth(ALI))).statusCode).toBe(404);

    const billId = (await bill(imageId, BEK, bek)).json().billId;
    expect((await call('GET', `/api/bills/${billId}`, auth(ALI))).json().hasReceiptImage).toBe(true);
    const image = await call('GET', `/api/bills/${billId}/receipt-image`, auth(ALI));
    expect(image.statusCode).toBe(200);
    expect(image.headers['content-type']).toBe('image/jpeg');
    expect(image.rawPayload.equals(photo)).toBe(true);
    expect((await call('GET', `/api/bills/${billId}/receipt-image`, auth(STRANGER))).statusCode).toBe(403);

    // Свежее прикреплённое фото уборка не трогает; через 91 день — удаляет и отвязывает.
    const store = app.get(ReceiptImageStore);
    await store.cleanup();
    expect((await call('GET', `/api/bills/${billId}/receipt-image`, auth(ALI))).statusCode).toBe(200);
    await store.cleanup(new Date(Date.now() + 91 * 24 * 60 * 60 * 1000));
    expect((await call('GET', `/api/bills/${billId}`, auth(ALI))).json().hasReceiptImage).toBe(false);
    expect((await call('GET', `/api/bills/${billId}/receipt-image`, auth(ALI))).statusCode).toBe(404);
  });

  it('«Hammasini to‘ladim»: все долги одному человеку разом, встречный долг зачитывается', async () => {
    const { ali, bek } = await createLunch(); // Бек должен Али 52 900
    const second = await call('POST', `/api/groups/${groupId}/bills`, auth(BEK), {
      payer: { userId: bek },
      payerCard: { number: '9860 1111 2222 3333' },
      serviceFeePercent: 0,
      items: [{ name: 'Плов', totalPrice: 20_000, shares: [{ participant: ali }] }],
    });
    expect(second.statusCode).toBe(201); // Али должен Беку 20 000
    // Чек внёс сам плательщик — в подписи в группе автора отдельно не пишем.
    expect(api.sendPhoto.mock.calls[1][2].caption).not.toContain('Kiritdi');

    const debts = (await call('GET', '/api/debts', auth(BEK))).json();
    expect(debts.myDebts[0]).toMatchObject({ payerId: ali, groupId });
    expect(debts.owedToMe[0]).toMatchObject({ groupId, pendingAmount: 20_000 });

    // Закрывает тот, кто должен больше; сумма должна совпасть с тем, что он видел.
    const byCreditor = await call('POST', '/api/debts/settle', auth(ALI), { userId: bek, expectedAmount: 0 });
    expect(byCreditor.statusCode).toBe(400);
    const stale = await call('POST', '/api/debts/settle', auth(BEK), { userId: ali, expectedAmount: 52_900 });
    expect(stale.statusCode).toBe(409);
    expect(await prisma.billPayment.count({ where: { status: 'PENDING' } })).toBe(3);

    api.editMessageCaption.mockClear();
    const settled = await call('POST', '/api/debts/settle', auth(BEK), { userId: ali, groupId, expectedAmount: 32_900 });
    expect(settled.statusCode).toBe(200);
    expect(settled.json()).toEqual({ transferred: 32_900, offset: 20_000, bills: 2 });
    expect(api.editMessageCaption).toHaveBeenCalledTimes(2);
    // Остался только долг гостя Тимура.
    expect(await prisma.billPayment.count({ where: { status: 'PENDING' } })).toBe(1);
    expect((await call('POST', '/api/debts/settle', auth(BEK), { userId: ali, expectedAmount: 0 })).statusCode).toBe(400);
  });

  it('правка чека: суммы пересчитаны, таблица заменена, оплата сохраняется только при той же сумме', async () => {
    const { response, ali, bek } = await createLunch();
    const billId = response.json().billId;
    const before = (await call('GET', `/api/bills/${billId}`, auth(ALI))).json();
    expect(before).toMatchObject({ canEdit: true, payerId: ali, editedAt: null, createdByName: 'Ali Valiyev', isMeCreator: true });
    expect(before.items[2].shares).toHaveLength(3);
    const timur = before.participants.find((p: { name: string }) => p.name === 'Timur').userId;
    expect((await call('GET', `/api/bills/${billId}`, auth(BEK))).json().canEdit).toBe(false);

    // Бек уже оплатил 52 900; гость Тимур — ещё нет.
    await call('POST', `/api/bills/${billId}/pay`, auth(BEK));
    api.sendMessage.mockClear();

    const edited = {
      payer: { userId: ali },
      payerCard: { number: '8600 1234 5678 9012', bank: 'Kapitalbank' },
      serviceFeePercent: 15,
      items: [
        { name: 'Хаш', totalPrice: 45_000, shares: [{ participant: ali }] },
        // Лагман стоил не 42 000, а 40 000.
        { name: 'Лагман', totalPrice: 40_000, shares: [{ participant: bek }] },
        { name: 'Чай', totalPrice: 12_000, shares: [{ participant: ali }, { participant: bek }, { participant: timur }] },
      ],
    };
    // Не создатель и не плательщик — нельзя.
    expect((await call('PUT', `/api/bills/${billId}`, auth(BEK), edited)).statusCode).toBe(403);

    const update = await call('PUT', `/api/bills/${billId}`, auth(ALI), edited);
    expect(update.statusCode).toBe(200);
    expect(update.json()).toMatchObject({ billId, totalAmount: 111_550, published: true });
    expect(api.sendPhoto).toHaveBeenCalledTimes(1);
    const [chat, messageId, media] = api.editMessageMedia.mock.calls[0];
    expect([chat, messageId]).toEqual([CHAT_ID, 777]);
    expect(media.caption).toContain('o‘zgartirildi');

    const after = (await call('GET', `/api/bills/${billId}`, auth(ALI))).json();
    expect(after.totalAmount).toBe(111_550);
    expect(after.editedAt).not.toBeNull();
    const status = (details: { participants: { userId: string }[] }, id: string) => {
      const p = details.participants.find((x) => x.userId === id) as unknown as Record<string, unknown>;
      return [p.amountDue, p.status, p.adjustment];
    };
    // Бек остаётся оплатившим, но переплатил 2 300 — это разница; Тимур не платил.
    expect(status(after, bek)).toEqual([50_600, 'PAID', -2_300]);
    expect(status(after, timur)).toEqual([4_600, 'PENDING', null]);
    expect(await prisma.bill.count()).toBe(1);
    expect(await prisma.billItem.count()).toBe(3);
    expect(await prisma.user.count({ where: { fullName: 'Timur' } })).toBe(1);

    // Беку пришло личное сообщение о разнице с кнопкой «Farq to‘g‘irlandi».
    await new Promise((resolve) => setImmediate(resolve));
    const [chatId, text, options] = api.sendMessage.mock.calls[0];
    expect(chatId).toBe(BEK.id);
    // Суммы пишутся с неразрывным пробелом между разрядами.
    expect(text).toMatch(/52\s900/);
    expect(text).toMatch(/Ali Valiyev sizga 2\s300 so‘m qaytarishi kerak/);
    expect(options.reply_markup.inline_keyboard[0][0].callback_data).toBe(`adj:${billId}`);
    expect(media.caption).toMatch(/\(farq −2\s300\)/);

    // Пока кто-то оплатил: плательщика не сменить, чек не удалить.
    expect(
      (await call('PUT', `/api/bills/${billId}`, auth(ALI), { ...edited, payer: { userId: bek }, payerCard: null })).statusCode,
    ).toBe(400);
    expect((await call('DELETE', `/api/bills/${billId}`, auth(ALI))).statusCode).toBe(400);

    // Повторная правка с той же суммой второе сообщение не шлёт; новая сумма — считает от оплаченного.
    api.sendMessage.mockClear();
    await call('PUT', `/api/bills/${billId}`, auth(ALI), edited);
    await new Promise((resolve) => setImmediate(resolve));
    expect(api.sendMessage).not.toHaveBeenCalled();

    // Бек получил возврат и отмечает, что разница улажена.
    expect((await call('POST', `/api/bills/${billId}/adjustment/resolve`, auth(ALI))).json().result).toBe('NOTHING');
    expect((await call('POST', `/api/bills/${billId}/adjustment/resolve`, auth(BEK))).json().result).toBe('RESOLVED');
    const settled = (await call('GET', `/api/bills/${billId}`, auth(ALI))).json();
    expect(status(settled, bek)).toEqual([50_600, 'PAID', null]);
    expect(settled).toMatchObject({ canEdit: true, canDelete: false });

    // Вернул и Тимур — чек закрыт: ни править, ни удалять.
    await call('PUT', `/api/bills/${billId}/payments/${timur}`, auth(ALI), { status: 'PAID' });
    const closed = (await call('GET', `/api/bills/${billId}`, auth(ALI))).json();
    expect(closed).toMatchObject({ canEdit: false, canDelete: false });
    expect((await call('PUT', `/api/bills/${billId}`, auth(ALI), edited)).statusCode).toBe(400);
    expect((await call('DELETE', `/api/bills/${billId}`, auth(ALI))).statusCode).toBe(400);
  });

  it('правка: оплатившего убрали из чека — вся его сумма к возврату, после отметки строка исчезает', async () => {
    const { response, ali, bek } = await createLunch();
    const billId = response.json().billId;
    await call('POST', `/api/bills/${billId}/pay`, auth(BEK));
    const update = await call('PUT', `/api/bills/${billId}`, auth(ALI), {
      payer: { userId: ali },
      payerCard: { number: '8600 1234 5678 9012' },
      serviceFeePercent: 0,
      items: [{ name: 'Хаш', totalPrice: 45_000, shares: [{ participant: ali }] }],
    });
    expect(update.statusCode).toBe(200);
    const details = (await call('GET', `/api/bills/${billId}`, auth(BEK))).json();
    const mine = details.participants.find((p: { userId: string }) => p.userId === bek);
    expect(mine).toMatchObject({ amountDue: 0, status: 'PAID', adjustment: -52_900 });

    await call('POST', `/api/bills/${billId}/adjustment/resolve`, auth(BEK));
    expect(await prisma.billPayment.count({ where: { billId, userId: bek } })).toBe(0);
  });

  it('удаление чека: долги исчезают, сообщение из группы убирается; чужому нельзя', async () => {
    const { response } = await createLunch();
    const billId = response.json().billId;
    expect((await call('DELETE', `/api/bills/${billId}`, auth(BEK))).statusCode).toBe(403);
    expect((await call('DELETE', `/api/bills/${billId}`, auth(STRANGER))).statusCode).toBe(403);

    const removed = await call('DELETE', `/api/bills/${billId}`, auth(ALI));
    expect(removed.statusCode).toBe(200);
    expect(api.deleteMessage).toHaveBeenCalledWith(CHAT_ID, 777);
    expect(await prisma.bill.count()).toBe(0);
    expect(await prisma.billPayment.count()).toBe(0);
    expect(await prisma.billItemShare.count()).toBe(0);
    expect((await call('GET', '/api/debts', auth(BEK))).json().myDebts).toEqual([]);
    expect((await call('DELETE', `/api/bills/${billId}`, auth(ALI))).statusCode).toBe(404);
  });

  it('история группы: последние чеки, детали чека и статистика', async () => {
    const { response } = await createLunch();
    const billId = response.json().billId;

    const recent = await call('GET', `/api/groups/${groupId}/bills`, auth(BEK));
    expect(recent.statusCode).toBe(200);
    expect(recent.json().bills).toEqual([
      expect.objectContaining({
        billId,
        totalAmount: 113_850,
        payerName: 'Ali Valiyev',
        isMePayer: false,
        debtorsCount: 2,
        paidCount: 0,
        myAmount: 52_900,
        myStatus: 'PENDING',
      }),
    ]);
    expect((await call('GET', `/api/groups/${groupId}/bills?limit=0`, auth(BEK))).statusCode).toBe(400);
    expect((await call('GET', `/api/groups/${groupId}/bills`, auth(STRANGER))).statusCode).toBe(403);

    await call('POST', `/api/bills/${billId}/pay`, auth(BEK));
    await historyDetailsAndStats(billId);
  });

  it('список чеков: только те, где человек участвовал; фильтры и страницы', async () => {
    await createLunch();
    // Обед, где Бека не было: в его списке этого чека нет, у Али — оба.
    const aliId = (await call('GET', '/api/me', auth(ALI))).json().user.id;
    await call('POST', `/api/groups/${groupId}/bills`, auth(ALI), {
      payer: { userId: aliId },
      serviceFeePercent: 0,
      items: [{ name: 'Сомса', totalPrice: 15_000, shares: [{ participant: aliId }] }],
    });
    const list = async (who: typeof BEK, query = '') =>
      (await call('GET', `/api/groups/${groupId}/bills${query}`, auth(who))).json();
    expect((await list(BEK)).bills).toHaveLength(1);
    expect((await list(ALI)).bills.map((b: { totalAmount: number }) => b.totalAmount)).toEqual([15_000, 113_850]);
    // Фильтры: незакрытые, закрытые, «платил я»; страницы — limit и offset.
    expect((await list(BEK, '?filter=open')).bills).toHaveLength(1);
    expect((await list(BEK, '?filter=closed')).bills).toHaveLength(0);
    expect((await list(BEK, '?filter=payer')).bills).toHaveLength(0);
    expect((await list(ALI, '?filter=open')).bills.map((b: { totalAmount: number }) => b.totalAmount)).toEqual([113_850]);
    expect((await list(ALI, '?filter=closed')).bills.map((b: { totalAmount: number }) => b.totalAmount)).toEqual([15_000]);
    expect(await list(ALI, '?limit=1')).toMatchObject({ hasMore: true, bills: [{ totalAmount: 15_000 }] });
    expect(await list(ALI, '?limit=1&offset=1')).toMatchObject({ hasMore: false, bills: [{ totalAmount: 113_850 }] });
    expect((await call('GET', `/api/groups/${groupId}/bills?filter=xx`, auth(ALI))).statusCode).toBe(400);
  });

  /** Продолжение теста «история группы»: детали чека и статистика после оплаты Бека. */
  async function historyDetailsAndStats(billId: string) {
    const details = await call('GET', `/api/bills/${billId}`, auth(ALI));
    expect(details.statusCode).toBe(200);
    expect(details.json()).toMatchObject({
      groupTitle: 'Ofis',
      isMePayer: true,
      subtotal: 99_000,
      serviceFeePercent: 15,
      serviceFeeAmount: 14_850,
      totalAmount: 113_850,
      items: [
        { name: 'Хаш', quantity: 1, totalPrice: 45_000, shared: false, eaters: ['Ali Valiyev'] },
        { name: 'Лагман', quantity: 1, totalPrice: 42_000, shared: false, eaters: ['Bek'] },
        { name: 'Чай', quantity: 1, totalPrice: 12_000, shared: true, eaters: expect.any(Array) },
      ],
    });
    // Порядок едоков в позиции база не обещает.
    expect([...details.json().items[2].eaters].sort()).toEqual(['Ali Valiyev', 'Bek', 'Timur']);
    // Плательщик первым, дальше — кто ещё не вернул.
    type Row = { name: string; isPayer: boolean; isGuest: boolean; isMe: boolean; amountDue: number; status: string };
    expect(
      details.json().participants.map((p: Row) => [p.name, p.isPayer, p.isGuest, p.isMe, p.amountDue, p.status]),
    ).toEqual([
      ['Ali Valiyev', true, false, true, 56_350, 'PAID'],
      ['Timur', false, true, false, 4_600, 'PENDING'],
      ['Bek', false, false, false, 52_900, 'PAID'],
    ]);
    expect(details.json().participants[0].dishes).toEqual(['Хаш', 'Чай 1/3']);
    expect((await call('GET', `/api/bills/${billId}`, auth(STRANGER))).statusCode).toBe(403);
    expect((await call('GET', '/api/bills/00000000-0000-4000-8000-000000000000', auth(ALI))).statusCode).toBe(404);

    const stats = await call('GET', `/api/groups/${groupId}/stats?period=week`, auth(ALI));
    expect(stats.statusCode).toBe(200);
    expect(stats.json()).toMatchObject({
      period: 'week',
      spent: 56_350,
      lunches: 1,
      averageLunch: 56_350,
      timesPaid: 1,
      // Чай — «Umumiy», в любимые блюда не считается.
      topDishes: [{ name: 'Хаш', count: 1 }],
      topPayers: [{ name: 'Ali Valiyev', isMe: true, times: 1, amount: 113_850 }],
      topCreators: [{ name: 'Ali Valiyev', isMe: true, count: 1 }],
    });
    expect(stats.json().buckets).toHaveLength(7);
    expect(stats.json().buckets[6].amount).toBe(56_350);
    const bekStats = (await call('GET', `/api/groups/${groupId}/stats`, auth(BEK))).json();
    expect(bekStats).toMatchObject({ period: 'month', spent: 52_900, timesPaid: 0 });
    expect(bekStats.buckets).toHaveLength(4);
    expect((await call('GET', `/api/groups/${groupId}/stats?period=day`, auth(ALI))).statusCode).toBe(400);
  }

  it('деление по штукам: шашлык 1/3/2 из 6 — суммы и подписи «N dona»', async () => {
    await call('GET', '/api/me', auth(BEK, groupId));
    const members = (await call('GET', `/api/groups/${groupId}/members`, auth(ALI))).json();
    const ali = members.members.find((m: { fullName: string }) => m.fullName === 'Ali Valiyev').userId;
    const bek = members.members.find((m: { fullName: string }) => m.fullName === 'Bek').userId;
    const response = await call('POST', `/api/groups/${groupId}/bills`, auth(ALI), {
      payer: { userId: ali },
      payerCard: { number: '8600123456789012' },
      serviceFeePercent: 0,
      guests: [{ key: 'g1', fullName: 'Vali' }],
      items: [
        {
          name: 'Шашлык',
          quantity: 6,
          totalPrice: 90_000,
          shares: [
            { participant: ali, ratio: 1 },
            { participant: bek, ratio: 3 },
            { participant: 'g1', ratio: 2 },
          ],
        },
      ],
    });
    expect(response.statusCode).toBe(201);
    const details = (await call('GET', `/api/bills/${response.json().billId}`, auth(ALI))).json();
    const rows = details.participants.map((p: { name: string; amountDue: number; dishes: string[] }) => [p.name, p.amountDue, p.dishes]);
    expect(rows).toEqual(
      expect.arrayContaining([
        ['Ali Valiyev', 15_000, ['Шашлык 1 dona']],
        ['Bek', 45_000, ['Шашлык 3 dona']],
        ['Vali', 30_000, ['Шашлык 2 dona']],
      ]),
    );
  });

  it('«Mening kartalarim»: добавить, сделать основной, удалить; чужие карты недоступны', async () => {
    const list = async (who: { id: number; first_name: string } = ALI) => (await call('GET', '/api/cards', auth(who))).json().cards as { id: string; number: string; isPrimary: boolean }[];
    const brief = (cards: { number: string; isPrimary: boolean }[]) => cards.map((c) => `${c.number}${c.isPrimary ? '*' : ''}`);

    expect(await list()).toEqual([]);
    // Первая карта сама становится основной.
    let response = await call('POST', '/api/cards', auth(ALI), { number: '8600 1234 5678 9012', bank: 'Kapitalbank' });
    expect(response.statusCode).toBe(201);
    response = await call('POST', '/api/cards', auth(ALI), { number: '9860123456789012' });
    expect(brief(response.json().cards)).toEqual(['8600123456789012*', '9860123456789012']);

    // Новая карта с makePrimary — основная и первая (и в списке участников группы); остальные — по свежести.
    response = await call('POST', '/api/cards', auth(ALI), { number: '5614 6812 3456 7890', makePrimary: true });
    expect(brief(response.json().cards)).toEqual(['5614681234567890*', '9860123456789012', '8600123456789012']);
    const members = (await call('GET', `/api/groups/${groupId}/members`, auth(ALI, groupId))).json().members;
    expect(members.find((m: { isMe: boolean }) => m.isMe).card.number).toBe('5614681234567890');

    const cards = await list();
    const kapital = cards.find((c) => c.number === '8600123456789012')!;
    response = await call('PUT', `/api/cards/${kapital.id}/primary`, auth(ALI));
    expect(response.statusCode).toBe(200);
    expect(brief(response.json().cards)[0]).toBe('8600123456789012*');

    // Удалили основную — основной стала последняя использованная из оставшихся.
    response = await call('DELETE', `/api/cards/${kapital.id}`, auth(ALI));
    expect(response.statusCode).toBe(200);
    expect(response.json().cards.filter((c: { isPrimary: boolean }) => c.isPrimary)).toHaveLength(1);
    expect(response.json().cards.map((c: { number: string }) => c.number)).not.toContain('8600123456789012');

    // Чужую карту не видно и не тронуть.
    const someId = (await list())[0].id;
    expect(await list(BEK)).toEqual([]);
    expect((await call('DELETE', `/api/cards/${someId}`, auth(BEK))).statusCode).toBe(404);
    expect((await call('PUT', `/api/cards/${someId}/primary`, auth(BEK))).statusCode).toBe(404);

    response = await call('POST', '/api/cards', auth(ALI), { number: '1234' });
    expect(response.statusCode).toBe(400);
    expect(response.json().message).toBe('Karta raqami 16 ta raqamdan iborat bo‘lishi kerak');
  });

  it('карту другого участника ввести нельзя: только его сохранённая, своя, гостя или «Boshqa odam»', async () => {
    await call('GET', '/api/me', auth(BEK, groupId));
    const members = (await call('GET', `/api/groups/${groupId}/members`, auth(ALI))).json().members;
    const ali = members.find((m: { fullName: string }) => m.fullName === 'Ali Valiyev').userId;
    const bek = members.find((m: { fullName: string }) => m.fullName === 'Bek').userId;
    const bill = (payer: object, payerCard: object | null) =>
      call('POST', `/api/groups/${groupId}/bills`, auth(ALI), {
        payer,
        payerCard,
        serviceFeePercent: 0,
        items: [{ name: 'Хаш', totalPrice: 45_000, shares: [{ participant: ali }] }],
      });
    const cardOf = async (response: { json(): { billId: string } }) => {
      const stored = await prisma.bill.findUniqueOrThrow({ where: { id: response.json().billId } });
      return [decryptCardNumber(stored.payerCardNumber), stored.payerCardHolder, stored.payerCardBank];
    };

    // Али вписывает Беку номер, которого у Бека нет, — отказ; у Бека карта не появилась.
    const foreign = await bill({ userId: bek }, { number: '9860 1111 2222 3333' });
    expect(foreign.statusCode).toBe(403);
    expect(foreign.json().message).toBe('Boshqa ishtirokchining kartasini faqat uning o‘zi qo‘sha oladi');
    expect(await prisma.bill.count()).toBe(0);
    expect(await prisma.userCard.count({ where: { userId: bek } })).toBe(0);

    // Без карты — можно.
    expect(await cardOf(await bill({ userId: bek }, null))).toEqual([null, null, null]);

    // Бек сам сохранил карту — Али может её выбрать; держатель и банк берутся у Бека, а не из запроса.
    await call('POST', '/api/cards', auth(BEK), { number: '9860111122223333', holder: 'BEK', bank: 'Humo' });
    const saved = await bill({ userId: bek }, { number: '9860 1111 2222 3333', holder: 'ALI', bank: 'Чужой банк' });
    expect(saved.statusCode).toBe(201);
    expect(await cardOf(saved)).toEqual(['9860111122223333', 'BEK', 'Humo']);
    expect(await prisma.userCard.findFirst({ where: { userId: bek } })).toMatchObject({ holder: 'BEK', bank: 'Humo' });

    // Себе и человеку не из Telegram («Boshqa odam») — как раньше.
    expect((await cardOf(await bill({ userId: ali }, { number: '8600123456789012' })))[0]).toBe('8600123456789012');
    expect((await cardOf(await bill({ fullName: 'Официант' }, { number: '5614681234567890' })))[0]).toBe('5614681234567890');
  });

  it('удалил карту — в его чеках от номера остаются последние 4 цифры', async () => {
    const { response, ali } = await createLunch();
    const billId = response.json().billId;
    const card = (await call('GET', '/api/cards', auth(ALI))).json().cards[0];
    expect(card.number).toBe('8600123456789012');
    api.editMessageMedia.mockClear();

    expect((await call('DELETE', `/api/cards/${card.id}`, auth(ALI))).statusCode).toBe(200);
    const stored = await prisma.bill.findUniqueOrThrow({ where: { id: billId } });
    expect(stored.payerCardNumber).toMatch(/^enc:v1:/);
    expect(decryptCardNumber(stored.payerCardNumber)).toBe('************9012');
    expect((await call('GET', `/api/bills/${billId}`, auth(BEK))).json().payerCardNumber).toBe('************9012');

    // Чек ещё не закрыт — таблица и подпись в группе заменены, кнопки копирования карты нет.
    await new Promise((resolve) => setTimeout(resolve, 300));
    const [, , media, options] = api.editMessageMedia.mock.calls[0];
    expect(media.caption).toContain('•••• 9012');
    expect(media.caption).not.toContain('8600');
    expect(JSON.stringify(options.reply_markup)).not.toContain('8600');

    // Правка чека оставляет ту же (замаскированную) карту и не требует полного номера.
    const edited = await call('PUT', `/api/bills/${billId}`, auth(ALI), {
      payer: { userId: ali },
      payerCard: { number: '************9012' },
      serviceFeePercent: 15,
      items: [{ name: 'Хаш', totalPrice: 50_000, shares: [{ participant: ali }] }],
    });
    expect(edited.statusCode).toBe(200);
    const after = await prisma.bill.findUniqueOrThrow({ where: { id: billId } });
    expect([decryptCardNumber(after.payerCardNumber), after.payerCardBank]).toEqual(['************9012', 'Kapitalbank']);
    expect(await prisma.userCard.count({ where: { userId: ali } })).toBe(0);
  });
});
