import { HttpException } from '@nestjs/common';
import { AdminNotifier } from '../admin';
import { AuthUser } from '../auth';
import { PrismaService } from '../prisma';
import { FeedbackController } from './feedback.controller';

const AUTH: AuthUser = { userId: 'u1', telegramId: 8_000_000_001, language: 'uz' };

function create(options: { enabled?: boolean; username?: string | null; group?: string | null; ok?: boolean } = {}) {
  const sendFeedback = jest.fn().mockResolvedValue(options.ok ?? true);
  const notifier = { enabled: options.enabled ?? true, sendFeedback } as unknown as AdminNotifier;
  const prisma = {
    user: {
      findUniqueOrThrow: jest.fn().mockResolvedValue({
        fullName: 'Bekzod Karimov',
        username: options.username === undefined ? 'bekzod_k' : options.username,
      }),
    },
    group: { findFirst: jest.fn().mockResolvedValue(options.group === null ? null : { title: options.group ?? 'Ofis' }) },
    feedback: { create: jest.fn().mockResolvedValue({}) },
  } as unknown as PrismaService;
  const saved = (prisma as unknown as { feedback: { create: jest.Mock } }).feedback.create;
  return { controller: new FeedbackController(prisma, notifier), sendFeedback, prisma, saved };
}

const status = async (promise: Promise<unknown>) => {
  try {
    await promise;
    return 200;
  } catch (error) {
    return (error as HttpException).getStatus();
  }
};

describe('FeedbackController', () => {
  it('шлёт владельцу: вид, автор, группа, версия и текст; кнопка — профиль автора', async () => {
    const { controller, sendFeedback } = create();
    await expect(
      controller.send(AUTH, {
        kind: 'idea',
        text: 'Итого тоже заполнять',
        groupId: '68c761f4-c369-4a1f-88f7-fb0115ce7665',
        app: { version: '0.1.0', language: 'uz', theme: 'dark' },
      }),
    ).resolves.toEqual({ sent: true });
    const [text, reply] = sendFeedback.mock.calls[0];
    expect(text).toBe(
      [
        '💬 Yangi fikr · Taklif',
        '',
        'Kimdan: Bekzod Karimov (@bekzod_k) · id 8000000001',
        'Guruh: Ofis',
        'Ilova: 0.1.0 · uz · dark',
        '',
        'Итого тоже заполнять',
      ].join('\n'),
    );
    expect(reply).toEqual({ label: 'Bekzodga yozish', url: 'https://t.me/bekzod_k' });
  });

  it('без username — ссылка по id; чужая группа в сообщение не попадает', async () => {
    const { controller, sendFeedback } = create({ username: null, group: null });
    await controller.send(AUTH, { kind: 'bug', text: 'Не открывается', groupId: '68c761f4-c369-4a1f-88f7-fb0115ce7665' });
    const [text, reply] = sendFeedback.mock.calls[0];
    expect(text).not.toContain('Guruh:');
    expect(reply.url).toBe('tg://user?id=8000000001');
  });

  it('не больше 5 отзывов в час от одного человека', async () => {
    const { controller } = create();
    for (let i = 0; i < 5; i++) expect(await status(controller.send(AUTH, { kind: 'other', text: `Отзыв ${i}` }))).toBe(200);
    expect(await status(controller.send(AUTH, { kind: 'other', text: 'Шестой' }))).toBe(429);
    // Другой человек — свой счёт.
    expect(await status(controller.send({ ...AUTH, userId: 'u2' }, { kind: 'other', text: 'Привет' }))).toBe(200);
  });

  it('адресат не настроен — 503 и ничего не сохраняется', async () => {
    const off = create({ enabled: false });
    expect(await status(off.controller.send(AUTH, { kind: 'bug', text: 'Текст' }))).toBe(503);
    expect(off.saved).not.toHaveBeenCalled();
  });

  it('отзыв сохраняется для «Admin panel», даже если личное сообщение не дошло', async () => {
    const failing = create({ ok: false });
    expect(await status(failing.controller.send(AUTH, { kind: 'bug', text: 'Не открывается' }))).toBe(200);
    expect(failing.saved).toHaveBeenCalledWith({
      data: { userId: 'u1', kind: 'bug', text: 'Не открывается', groupTitle: null },
    });
  });
});
