import { ConsoleLogger, Injectable, OnApplicationBootstrap, OnApplicationShutdown } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma';

export type EventLevel = 'INFO' | 'WARN' | 'ERROR';

const DAY_MS = 24 * 60 * 60 * 1000;
/** Сколько дней хранить события и отзывы. */
export const KEEP_DAYS = 30;
const MAX_MESSAGE = 500;
/** Одинаковое сообщение из того же места — не чаще раза в минуту (повторы в цикле не засоряют журнал). */
const REPEAT_MS = 60_000;
/** Не больше стольких записей из логов в час: сломавшийся цикл не раздует таблицу. */
const MAX_PER_HOUR = 300;
/** Контексты, чьи ошибки не пишем в базу: запись сама идёт через них (иначе — замкнутый круг). */
const SKIP_CONTEXTS = new Set(['EventLog', 'PrismaService']);

/**
 * Журнал для «Admin panel»: предупреждения и ошибки логов (через RecordingLogger),
 * запуски приложения и результаты распознавания чеков. Никогда не бросает: если база
 * недоступна, событие просто теряется. Раз в сутки удаляет записи старше 30 дней.
 */
@Injectable()
export class EventLog implements OnApplicationBootstrap, OnApplicationShutdown {
  private readonly lastSeen = new Map<string, number>();
  private hourStart = 0;
  private hourCount = 0;
  private cleanupTimer?: NodeJS.Timeout;

  constructor(private readonly prisma: PrismaService) {}

  /** Запись события. Возвращает промис, который никогда не отклоняется. */
  async record(level: EventLevel, source: string, message: string, meta?: Prisma.InputJsonValue): Promise<void> {
    try {
      await this.prisma.appEvent.create({
        data: {
          level,
          source: source.slice(0, 60),
          message: redact(message).slice(0, MAX_MESSAGE),
          ...(meta === undefined ? {} : { meta }),
        },
      });
    } catch {
      // журнал — вспомогательный: без него приложение работает
    }
  }

  /** Из логгера: WARN и ERROR, с защитой от повторов и от лавины записей. */
  capture(level: 'WARN' | 'ERROR', context: string | undefined, message: string): void {
    const source = context || 'app';
    if (SKIP_CONTEXTS.has(source)) return;
    const now = Date.now();
    const key = `${level}|${source}|${message.slice(0, 120)}`;
    if (now - (this.lastSeen.get(key) ?? -Infinity) < REPEAT_MS) return;
    if (now - this.hourStart > 60 * 60 * 1000) {
      this.hourStart = now;
      this.hourCount = 0;
    }
    if (this.hourCount >= MAX_PER_HOUR) return;
    this.hourCount += 1;
    this.lastSeen.set(key, now);
    if (this.lastSeen.size > 500) this.lastSeen.clear();
    void this.record(level, source, message);
  }

  onApplicationBootstrap(): void {
    void this.cleanup();
    this.cleanupTimer = setInterval(() => void this.cleanup(), DAY_MS);
    this.cleanupTimer.unref();
  }

  onApplicationShutdown(): void {
    if (this.cleanupTimer) clearInterval(this.cleanupTimer);
  }

  async cleanup(): Promise<void> {
    const before = new Date(Date.now() - KEEP_DAYS * DAY_MS);
    try {
      await this.prisma.appEvent.deleteMany({ where: { createdAt: { lt: before } } });
      await this.prisma.feedback.deleteMany({ where: { createdAt: { lt: before } } });
    } catch {
      // попробуем завтра
    }
  }
}

/**
 * Логгер Nest, который кроме вывода в консоль кладёт WARN и ERROR в журнал. Подключается
 * в main.ts (`app.useLogger`); в тестах не используется.
 */
export class RecordingLogger extends ConsoleLogger {
  constructor(private readonly events: EventLog) {
    super();
  }

  override warn(message: unknown, ...rest: unknown[]): void {
    super.warn(message, ...(rest as [string]));
    this.events.capture('WARN', contextOf(rest), String(message));
  }

  override error(message: unknown, ...rest: unknown[]): void {
    super.error(message, ...(rest as [string]));
    // error(message, stack?, context?) — контекст всегда последний аргумент.
    const stack = rest.length > 1 && typeof rest[0] === 'string' ? firstStackLine(rest[0]) : '';
    this.events.capture('ERROR', contextOf(rest), stack ? `${String(message)} — ${stack}` : String(message));
  }
}

function contextOf(rest: unknown[]): string | undefined {
  const last = rest[rest.length - 1];
  return typeof last === 'string' ? last : undefined;
}

function firstStackLine(stack: string): string {
  return (stack.split('\n').find((line) => line.trim().startsWith('at ')) ?? '').trim().slice(0, 160);
}

/** Токен бота в URL и полные номера карт в журнал не попадают. */
export function redact(text: string): string {
  return text.replace(/bot\d+:[A-Za-z0-9_-]+/g, 'bot<token>').replace(/\b\d{16}\b/g, (n) => `•••• ${n.slice(-4)}`);
}
