import { NestFastifyApplication } from '@nestjs/platform-fastify';
import { Test } from '@nestjs/testing';
import { GrammyError, HttpError } from 'grammy';
import { AppModule } from '../src/app.module';
import { signInitData } from '../src/auth';
import { createHttpAdapter } from '../src/http-adapter';
import { PrismaService } from '../src/prisma';
import { BillPublisherService, TELEGRAM_API } from '../src/telegram';

const BOT_TOKEN = '123456:TEST-publish-token';
const CHAT_ID = -1004444444444;
const ALI = { id: 8_100_000_001, first_name: 'Ali' };
const BEK = { id: 8_100_000_002, first_name: 'Bek' };
const DILYA = { id: 8_100_000_003, first_name: 'Dilya' };

const auth = (user: { id: number; first_name: string }) =>
  `tma ${signInitData({ user: JSON.stringify(user), auth_date: String(Math.floor(Date.now() / 1000)), query_id: 'AAH' }, BOT_TOKEN)}`;

const network = (code: string, reason: string) =>
  new HttpError("Network request for 'sendPhoto' failed!", Object.assign(new Error(`request failed, reason: ${reason}`), { code }));
const reset = () => network('ECONNRESET', 'read ECONNRESET');
const noConnection = () => network('ETIMEDOUT', 'connect ETIMEDOUT 149.154.166.110:443');
const timeout = () => new HttpError('x', new Error("Request to 'sendPhoto' timed out after 40 seconds"));
const telegramError = (error_code: number, description: string, retry_after?: number) =>
  new GrammyError('x', { ok: false, error_code, description, parameters: retry_after ? { retry_after } : undefined }, 'sendPhoto', {});

describe('Отправка чека в группу: повторы и «Qayta yuborish» (PostgreSQL + фейковый Bot API)', () => {
  let app: NestFastifyApplication;
  let prisma: PrismaService;
  let publisher: BillPublisherService;
  let groupId: string;
  let ali: string;
  let bek: string;
  const api = {
    sendPhoto: jest.fn(),
    getMe: jest.fn(),
    editMessageMedia: jest.fn(),
    editMessageCaption: jest.fn(),
    deleteMessage: jest.fn(),
    sendMessage: jest.fn(),
    getChatMember: jest.fn(),
  };
  const savedEnv = { ...process.env };

  beforeAll(async () => {
    process.env.BOT_TOKEN = BOT_TOKEN;
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).overrideProvider(TELEGRAM_API).useValue(api).compile();
    app = moduleRef.createNestApplication<NestFastifyApplication>(createHttpAdapter());
    await app.init();
    await app.getHttpAdapter().getInstance().ready();
    prisma = app.get(PrismaService);
    publisher = app.get(BillPublisherService, { strict: false });
  });

  afterAll(async () => {
    await app.close();
    process.env = savedEnv;
  });

  beforeEach(async () => {
    jest.resetAllMocks();
    api.getMe.mockResolvedValue({ username: 'lunch_test_bot' });
    api.sendPhoto.mockResolvedValue({ message_id: 900 });
    api.getChatMember.mockImplementation(async (_chat: number, id: number) => ({ status: 'member', user: { id } }));
    publisher.retryDelaysMs = [5, 5, 5];
    publisher.editRetryDelaysMs = [5, 5];
    await prisma.$executeRawUnsafe('TRUNCATE bill_payments, bill_item_shares, bill_items, bills, group_members, users, groups CASCADE');
    groupId = (await prisma.group.create({ data: { telegramChatId: BigInt(CHAT_ID), title: 'Ofis', obetiThreadId: 5 } })).id;
    for (const user of [ALI, BEK, DILYA]) await call('GET', `/api/groups/${groupId}/members`, user);
    const id = async (user: { id: number }) => (await prisma.user.findUniqueOrThrow({ where: { telegramId: BigInt(user.id) } })).id;
    ali = await id(ALI);
    bek = await id(BEK);
  });

  const call = (method: 'GET' | 'POST' | 'PUT' | 'DELETE', url: string, user: typeof ALI, payload?: object) =>
    app.inject({ method, url, headers: { authorization: auth(user) }, payload });

  const body = (price = 40_000) => ({
    payer: { userId: bek },
    payerCard: null,
    serviceFeePercent: 0,
    items: [{ name: 'Плов', totalPrice: price, shares: [{ participant: ali }, { participant: bek }] }],
  });
  // Чек вносит Али, платил Бек; Диля — просто из той же группы.
  const create = async (extra: object = {}) => (await call('POST', `/api/groups/${groupId}/bills`, ALI, { ...body(), ...extra })).json();
  const row = (id: string) => prisma.bill.findUniqueOrThrow({ where: { id } });
  const until = async (check: () => boolean | Promise<boolean>) => {
    for (let i = 0; i < 400; i++) {
      if (await check()) return;
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    throw new Error('условие не наступило');
  };

  it('обрыв связи и 5xx: повторяет сам, чек доходит один раз', async () => {
    api.sendPhoto.mockRejectedValueOnce(reset()).mockRejectedValueOnce(telegramError(502, 'Bad Gateway'));
    const created = await create();
    expect(created).toMatchObject({ published: true });
    expect(api.sendPhoto).toHaveBeenCalledTimes(3);
    expect(await row(created.billId)).toMatchObject({ summaryMessageId: 900, publishState: null, publishError: null });
  });

  it('связи нет ещё до отправки: выясняется на getMe, фото не шлётся', async () => {
    api.getMe.mockRejectedValueOnce(noConnection()).mockRejectedValueOnce(timeout());
    expect(await create()).toMatchObject({ published: true });
    expect(api.getMe).toHaveBeenCalledTimes(3);
    expect(api.sendPhoto).toHaveBeenCalledTimes(1);
  });

  it('постоянная ошибка (403) не повторяется; код — в базе и в ответе', async () => {
    api.sendPhoto.mockRejectedValue(telegramError(403, 'Forbidden: bot was kicked'));
    const created = await create();
    expect(created).toMatchObject({ published: false, publishStatus: 'FAILED', publishError: expect.stringContaining('403') });
    expect(api.sendPhoto).toHaveBeenCalledTimes(1);
    expect(await row(created.billId)).toMatchObject({ publishState: 'FAILED', publishError: expect.stringContaining('bot was kicked') });
  });

  it('таймаут: исход неизвестен — сам не повторяет, «Qayta yuborish» требует подтверждения', async () => {
    api.sendPhoto.mockRejectedValueOnce(timeout());
    const { billId, ...created } = await create();
    expect(created).toMatchObject({ published: false, publishStatus: 'UNKNOWN' });
    expect(api.sendPhoto).toHaveBeenCalledTimes(1);

    const refused = await call('POST', `/api/bills/${billId}/publish`, ALI, {});
    expect(refused.statusCode).toBe(409);
    expect(refused.json().code).toBe('BILL_MAYBE_SENT');
    expect(api.sendPhoto).toHaveBeenCalledTimes(1);
    expect((await call('POST', `/api/bills/${billId}/publish`, ALI, { force: true })).json()).toEqual({ published: true });
    expect(api.sendPhoto).toHaveBeenCalledTimes(2);
  });

  it('повторы кончились: не соединились — FAILED, обрыв на полпути — UNKNOWN', async () => {
    api.sendPhoto.mockRejectedValue(noConnection());
    expect(await create()).toMatchObject({ publishStatus: 'FAILED' });
    expect(api.sendPhoto).toHaveBeenCalledTimes(4);
    api.sendPhoto.mockReset().mockRejectedValueOnce(reset()).mockRejectedValue(noConnection());
    expect(await create()).toMatchObject({ publishStatus: 'UNKNOWN' });
  });

  it('429: ждёт retry_after, и кнопка этот срок не сокращает', async () => {
    api.sendPhoto.mockRejectedValueOnce(telegramError(429, 'Too Many Requests', 1));
    const started = Date.now();
    const creating = create();
    await until(async () => (await prisma.bill.count({ where: { publishState: 'QUEUED', publishError: { contains: '429' } } })) === 1);
    const { id } = await prisma.bill.findFirstOrThrow();
    const resent = await call('POST', `/api/bills/${id}/publish`, ALI, {});
    expect(resent.json()).toEqual({ published: true });
    expect(await creating).toMatchObject({ published: true });
    expect(Date.now() - started).toBeGreaterThanOrEqual(950);
    expect(api.sendPhoto).toHaveBeenCalledTimes(2);
  });

  it('кнопка: создателю и плательщику можно, остальным — 403; отправленный второй раз не шлётся', async () => {
    api.sendPhoto.mockRejectedValueOnce(telegramError(400, 'Bad Request: not enough rights'));
    const { billId } = await create();
    const details = async (user: typeof ALI) => (await call('GET', `/api/bills/${billId}`, user)).json();
    expect(await details(ALI)).toMatchObject({ publishStatus: 'FAILED', canResend: true });
    expect(await details(BEK)).toMatchObject({ publishStatus: 'FAILED', canResend: true });
    expect(await details(DILYA)).toMatchObject({ publishStatus: 'FAILED', canResend: false });

    const refused = await call('POST', `/api/bills/${billId}/publish`, DILYA, { force: true });
    expect(refused.statusCode).toBe(403);
    expect(refused.json().code).toBe('BILL_RESEND_FORBIDDEN');
    expect(api.sendPhoto).toHaveBeenCalledTimes(1);

    expect((await call('POST', `/api/bills/${billId}/publish`, BEK, {})).json()).toEqual({ published: true });
    expect((await call('POST', `/api/bills/${billId}/publish`, ALI, {})).json()).toEqual({ published: true });
    expect(api.sendPhoto).toHaveBeenCalledTimes(2);
    expect(await details(ALI)).toMatchObject({ publishStatus: 'SENT', canResend: false });
  });

  it('кнопка и правка во время паузы присоединяются к той же отправке: сообщение одно, данные новые', async () => {
    publisher.retryDelaysMs = [60_000];
    api.sendPhoto.mockRejectedValueOnce(noConnection());
    const creating = create();
    await until(async () => (await prisma.bill.count({ where: { publishState: 'QUEUED', publishError: { not: null } } })) === 1);
    const { id } = await prisma.bill.findFirstOrThrow();
    const [resent, edited] = await Promise.all([
      call('POST', `/api/bills/${id}/publish`, BEK, {}),
      call('PUT', `/api/bills/${id}`, ALI, body(50_000)),
    ]);
    expect(resent.json()).toMatchObject({ published: true });
    expect(edited.json()).toMatchObject({ published: true, totalAmount: 50_000 });
    expect(await creating).toMatchObject({ published: true });
    expect(api.sendPhoto).toHaveBeenCalledTimes(2);
    // Правка догнала: последнее, что увидела группа, — новая сумма.
    const last = api.editMessageMedia.mock.calls.at(-1)?.[2].caption ?? api.sendPhoto.mock.calls.at(-1)![2].caption;
    expect(last).toMatch(/Ali — 25\s000/);
  });

  it('одновременные отправки одного чека — одно сообщение', async () => {
    api.sendPhoto.mockRejectedValueOnce(telegramError(400, 'Bad Request'));
    const { billId } = await create();
    api.sendPhoto.mockImplementation(async () => {
      await new Promise((resolve) => setTimeout(resolve, 50));
      return { message_id: 901 };
    });
    const results = await Promise.all([1, 2, 3].map(() => publisher.publish(billId)));
    expect(results).toEqual([901, 901, 901]);
    expect(api.sendPhoto).toHaveBeenCalledTimes(2);
  });

  it('правка: обрыв повторяется; «not modified» — не ошибка; удалённое сообщение отправляется заново один раз', async () => {
    const { billId } = await create();
    api.editMessageMedia.mockRejectedValueOnce(reset()).mockResolvedValueOnce(true);
    expect(await publisher.republish(billId)).toBe(900);
    expect(api.editMessageMedia).toHaveBeenCalledTimes(2);
    api.editMessageMedia.mockRejectedValueOnce(telegramError(400, 'Bad Request: message is not modified'));
    expect(await publisher.republish(billId)).toBe(900);
    expect(api.sendPhoto).toHaveBeenCalledTimes(1);

    api.editMessageMedia.mockRejectedValue(telegramError(400, 'Bad Request: message to edit not found'));
    api.sendPhoto.mockResolvedValue({ message_id: 902 });
    expect(await publisher.republish(billId)).toBe(902);
    expect(api.sendPhoto).toHaveBeenCalledTimes(2);
    expect((await row(billId)).summaryMessageId).toBe(902);
  });

  it('попутное обновление (удалили карту) неотправленный чек в группу не шлёт', async () => {
    api.sendPhoto.mockRejectedValueOnce(timeout());
    const { billId } = await create();
    expect(await publisher.republish(billId, { onlyPublished: true })).toBeNull();
    expect(api.sendPhoto).toHaveBeenCalledTimes(1);
  });

  it('чек удалили во время отправки — сообщение убирается из группы', async () => {
    api.sendPhoto.mockImplementationOnce(async () => {
      await prisma.bill.deleteMany();
      return { message_id: 903 };
    });
    expect(await create()).toMatchObject({ published: false });
    expect(api.deleteMessage).toHaveBeenCalledWith(CHAT_ID, 903);
  });

  it('после перезапуска: очередь досылается, оборванная отправка — нет, старое — нет', async () => {
    const make = async (data: object) => {
      api.sendPhoto.mockRejectedValueOnce(telegramError(400, 'Bad Request'));
      const { billId } = await create();
      await prisma.bill.update({ where: { id: billId }, data });
      return billId as string;
    };
    const queued = await make({ publishState: 'QUEUED' });
    const sending = await make({ publishState: 'SENDING' });
    const old = await make({ publishState: 'QUEUED', createdAt: new Date(Date.now() - 25 * 3_600_000) });
    const legacy = await make({ publishState: null });
    api.sendPhoto.mockClear();

    await publisher.onApplicationBootstrap();
    await until(async () => (await row(queued)).summaryMessageId !== null);
    expect(api.sendPhoto).toHaveBeenCalledTimes(1);
    expect((await row(sending)).publishState).toBe('UNKNOWN');
    expect((await row(old)).publishState).toBe('FAILED');
    expect((await row(legacy)).summaryMessageId).toBeNull();
  });

  it('остановка во время паузы: быстро, чек остаётся в очереди', async () => {
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).overrideProvider(TELEGRAM_API).useValue(api).compile();
    const second = await moduleRef.init();
    const other = second.get(BillPublisherService, { strict: false });
    api.sendPhoto.mockRejectedValueOnce(telegramError(400, 'Bad Request'));
    const { billId } = await create();
    other.retryDelaysMs = [60_000];
    api.sendPhoto.mockRejectedValueOnce(noConnection());
    const publishing = other.publish(billId);
    publishing.catch(() => undefined);
    await until(async () => (await row(billId)).publishState === 'QUEUED');
    const started = Date.now();
    await second.close();
    await expect(publishing).rejects.toThrow('останавливается');
    expect(Date.now() - started).toBeLessThan(3_000);
    expect((await row(billId)).publishState).toBe('QUEUED');
  });
});
