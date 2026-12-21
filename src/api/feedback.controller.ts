import { Body, Controller, HttpCode, HttpException, HttpStatus, Post, ServiceUnavailableException, UseGuards } from '@nestjs/common';
import { z } from 'zod';
import { AdminNotifier } from '../admin';
import { AuthUser, CurrentUser, TelegramAuthGuard } from '../auth';
import { localizedError } from '../i18n';
import { PrismaService } from '../prisma';
import { ZodPipe } from './schemas';

const HOUR_MS = 60 * 60 * 1000;
/** Сколько отзывов один человек может отправить за час: защита лички владельца от спама. */
const PER_HOUR = 5;

export const FEEDBACK_KINDS = ['bug', 'idea', 'other'] as const;
type FeedbackKind = (typeof FEEDBACK_KINDS)[number];

const KIND_TITLE: Record<FeedbackKind, string> = { bug: 'Xato', idea: 'Taklif', other: 'Boshqa' };

const feedbackSchema = z.object({
  kind: z.enum(FEEDBACK_KINDS),
  text: z.string().trim().min(5).max(1000),
  /** Группа, открытая в Mini App: в сообщении видно, о какой речь. */
  groupId: z.string().uuid().optional(),
  /** Версия, язык и тема Mini App — чтобы проще воспроизвести. */
  app: z
    .object({
      version: z.string().max(20).optional(),
      language: z.string().max(5).optional(),
      theme: z.string().max(10).optional(),
    })
    .optional(),
});
type FeedbackBody = z.infer<typeof feedbackSchema>;

/**
 * «Fikr bildirish»: отзыв из Mini App уходит владельцу в личку от бота (тот же
 * адресат, что у AdminNotifier: ADMIN_CHAT_ID, иначе BACKUP_CHAT_ID) и сохраняется
 * в базе для «Admin panel» (30 дней).
 */
@Controller('api')
@UseGuards(TelegramAuthGuard)
export class FeedbackController {
  private readonly sent = new Map<string, number[]>();

  constructor(
    private readonly prisma: PrismaService,
    private readonly notifier: AdminNotifier,
  ) {}

  @Post('feedback')
  @HttpCode(200)
  async send(@CurrentUser() auth: AuthUser, @Body(new ZodPipe(feedbackSchema)) body: FeedbackBody) {
    if (!this.notifier.enabled) throw new ServiceUnavailableException(localizedError('FEEDBACK_UNAVAILABLE'));
    const now = Date.now();
    const recent = (this.sent.get(auth.userId) ?? []).filter((at) => now - at < HOUR_MS);
    if (recent.length >= PER_HOUR) {
      throw new HttpException(localizedError('FEEDBACK_RATE_LIMIT'), HttpStatus.TOO_MANY_REQUESTS);
    }

    const user = await this.prisma.user.findUniqueOrThrow({
      where: { id: auth.userId },
      select: { fullName: true, username: true },
    });
    // Группа — только своя: чужой id просто не попадает в сообщение.
    const group = body.groupId
      ? await this.prisma.group.findFirst({
          where: { id: body.groupId, members: { some: { userId: auth.userId } } },
          select: { title: true },
        })
      : null;

    const app = [body.app?.version, body.app?.language, body.app?.theme].filter(Boolean).join(' · ');
    const lines = [
      `💬 Yangi fikr · ${KIND_TITLE[body.kind]}`,
      '',
      `Kimdan: ${user.fullName}${user.username ? ` (@${user.username})` : ''} · id ${auth.telegramId}`,
      ...(group ? [`Guruh: ${group.title}`] : []),
      ...(app ? [`Ilova: ${app}`] : []),
      '',
      body.text,
    ];
    // Сохраняем для «Admin panel»: даже если личное сообщение не дойдёт, владелец увидит отзыв там.
    await this.prisma.feedback.create({
      data: { userId: auth.userId, kind: body.kind, text: body.text, groupTitle: group?.title ?? null },
    });
    const firstName = user.fullName.split(/\s+/)[0] || user.fullName;
    await this.notifier.sendFeedback(lines.join('\n'), {
      label: `${firstName}ga yozish`,
      url: user.username ? `https://t.me/${user.username}` : `tg://user?id=${auth.telegramId}`,
    });

    recent.push(now);
    this.sent.set(auth.userId, recent);
    return { sent: true };
  }
}
