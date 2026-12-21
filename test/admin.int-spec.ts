import { NestFastifyApplication } from '@nestjs/platform-fastify';
import { Test } from '@nestjs/testing';
import { EventLog } from '../src/admin';
import { AppModule } from '../src/app.module';
import { signInitData } from '../src/auth';
import { createHttpAdapter } from '../src/http-adapter';
import { PrismaService } from '../src/prisma';
import { TELEGRAM_API } from '../src/telegram';

const BOT_TOKEN = '123456:TEST-admin-token';
const CHAT_ID = -1003333333333;
const OWNER = { id: 8_100_000_001, first_name: 'Ega', username: 'ega' };
const BEK = { id: 8_100_000_002, first_name: 'Bek' };

function auth(user: { id: number; first_name: string }, startParam?: string): string {
  const fields: Record<string, string> = {
    user: JSON.stringify(user),
    auth_date: String(Math.floor(Date.now() / 1000)),
    query_id: 'AAH',
  };
  if (startParam) fields.start_param = startParam;
  return `tma ${signInitData(fields, BOT_TOKEN)}`;
}

describe('Admin panel (PostgreSQL + фейковый Bot API)', () => {
  let app: NestFastifyApplication;
  let prisma: PrismaService;
  let events: EventLog;
  let groupId: string;
  const api = {
    sendPhoto: jest.fn(),
    editMessageCaption: jest.fn(),
    sendMessage: jest.fn(),
    getChatMember: jest.fn(),
    getChatAdministrators: jest.fn(),
    getMe: jest.fn(),
  };
  const savedEnv = { ...process.env };

  beforeAll(async () => {
    process.env.BOT_TOKEN = BOT_TOKEN;
    process.env.BOT_POLLING = 'false';
    process.env.ADMIN_CHAT_ID = String(OWNER.id);
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(TELEGRAM_API)
      .useValue(api)
      .compile();
    app = moduleRef.createNestApplication<NestFastifyApplication>(createHttpAdapter());
    await app.init();
    await app.getHttpAdapter().getInstance().ready();
    prisma = app.get(PrismaService);
    events = app.get(EventLog);
  });

  afterAll(async () => {
    await app.close();
    process.env = savedEnv;
  });

  beforeEach(async () => {
    jest.resetAllMocks();
    api.sendMessage.mockResolvedValue({ message_id: 1 });
    api.getChatMember.mockResolvedValue({ status: 'member', user: { id: 0 } });
    await prisma.$executeRawUnsafe(
      'TRUNCATE app_events, feedback, bill_payments, bill_item_shares, bill_items, bills, group_members, users, groups CASCADE',
    );
    groupId = (await prisma.group.create({ data: { telegramChatId: BigInt(CHAT_ID), title: 'Ofis' } })).id;
  });

  const call = (method: 'GET' | 'POST', url: string, authorization: string, payload?: object) =>
    app.inject({ method, url, headers: { authorization }, payload });

  it('панель открыта только владельцу; /me говорит, кто владелец', async () => {
    expect((await call('GET', '/api/me', auth(OWNER, groupId))).json().isAdmin).toBe(true);
    expect((await call('GET', '/api/me', auth(BEK, groupId))).json().isAdmin).toBe(false);
    for (const path of ['status', 'overview', 'events']) {
      expect((await call('GET', `/api/admin/${path}`, auth(BEK))).statusCode).toBe(403);
      expect((await call('GET', `/api/admin/${path}`, auth(OWNER))).statusCode).toBe(200);
    }
  });

  it('«Holat»: счётчики, чеки по дням, группы; ошибка за час — красный светофор', async () => {
    await call('GET', '/api/me', auth(OWNER, groupId));
    await call('GET', '/api/me', auth(BEK, groupId));
    expect((await call('GET', '/api/admin/status', auth(OWNER))).json()).toMatchObject({ status: 'ok', errors1h: 0 });

    const overview = (await call('GET', '/api/admin/overview', auth(OWNER))).json();
    expect(overview.usage).toMatchObject({ groups: 1, users: 2, guests: 0, bills: 0, pendingPayments: 0 });
    expect(overview.usage.billsByDay).toHaveLength(14);
    expect(overview.groups).toEqual([{ title: 'Ofis', members: 2, bills: 0, lastBillAt: null }]);
    expect(overview.server.memTotal).toBeGreaterThan(0);
    expect(overview.server.dbBytes).toBeGreaterThan(0);

    await events.record('WARN', 'GeminiReceiptReader', 'flash недоступна');
    expect((await call('GET', '/api/admin/status', auth(OWNER))).json()).toMatchObject({ status: 'warn', warns1h: 1 });
    await events.record('ERROR', 'ExceptionsHandler', 'boom bot123456:SECRET-token 8600123456789012');
    expect((await call('GET', '/api/admin/status', auth(OWNER))).json()).toMatchObject({ status: 'error', errors1h: 1 });
    // Токен бота и номер карты в журнал не попадают.
    const saved = await prisma.appEvent.findFirstOrThrow({ where: { level: 'ERROR' } });
    expect(saved.message).toBe('boom bot<token> •••• 9012');
  });

  it('«Xatolar va fikrlar»: журнал без распознаваний, итоги распознаваний, отзывы — прочитанными после просмотра', async () => {
    await call('GET', '/api/me', auth(BEK, groupId));
    await events.record('INFO', 'recognition', 'ok', { outcome: 'ok', ms: 3000 });
    await events.record('INFO', 'recognition', 'ok', { outcome: 'ok', ms: 5000 });
    await events.record('INFO', 'recognition', 'error', { outcome: 'error', ms: 900 });
    await events.record('INFO', 'app', 'Ilova ishga tushdi');

    const sent = await call('POST', '/api/feedback', auth(BEK), { kind: 'idea', text: 'Итого тоже заполнять', groupId });
    expect(sent.statusCode).toBe(200);
    expect(api.sendMessage).toHaveBeenCalledWith(OWNER.id, expect.stringContaining('Итого тоже заполнять'), expect.anything());

    const first = (await call('GET', '/api/admin/events', auth(OWNER))).json();
    expect(first.events.map((e: { message: string }) => e.message)).toEqual(['Ilova ishga tushdi']);
    expect(first.recognition).toEqual({ ok: 2, error: 1, unavailable: 0, limit: 0, avgMs: 4000 });
    expect(first.newFeedback).toBe(1);
    expect(first.feedback[0]).toMatchObject({ kind: 'idea', text: 'Итого тоже заполнять', groupTitle: 'Ofis', name: 'Bek', isNew: true, telegramId: BEK.id });

    const second = (await call('GET', '/api/admin/events', auth(OWNER))).json();
    expect(second.newFeedback).toBe(0);
    expect(second.feedback[0].isNew).toBe(false);
  });

  it('старше 30 дней — удаляется', async () => {
    await call('GET', '/api/me', auth(BEK, groupId));
    const bek = await prisma.user.findUniqueOrThrow({ where: { telegramId: BigInt(BEK.id) } });
    const old = new Date(Date.now() - 31 * 24 * 60 * 60 * 1000);
    await prisma.appEvent.create({ data: { level: 'INFO', source: 'app', message: 'old', createdAt: old } });
    await prisma.appEvent.create({ data: { level: 'INFO', source: 'app', message: 'new' } });
    await prisma.feedback.create({ data: { userId: bek.id, kind: 'bug', text: 'old one', createdAt: old } });
    await events.cleanup();
    expect((await prisma.appEvent.findMany()).map((e) => e.message)).toEqual(['new']);
    expect(await prisma.feedback.count()).toBe(0);
  });
});
