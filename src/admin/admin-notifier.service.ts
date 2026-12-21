import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import {
  Inject,
  Injectable,
  Logger,
  OnApplicationBootstrap,
  OnApplicationShutdown,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Api } from 'grammy';
import { TELEGRAM_API } from '../telegram/telegram.constants';

const HOUR_MS = 60 * 60 * 1000;
/** Одно и то же событие — не чаще раза в 6 часов: сбой не должен засыпать личку. */
const DEFAULT_EVERY_MS = 6 * HOUR_MS;
/** Лимит Telegram на сообщение — 4096 знаков; длинный стек обрезаем. */
const MAX_TEXT = 3500;

/**
 * Сообщения владельцу сервиса в личку от бота: приложение упало и перезапустилось,
 * ошибка сервера (500), распознавание чеков недоступно, чек не ушёл в группу.
 * Адресат — ADMIN_CHAT_ID (иначе BACKUP_CHAT_ID: тот, кто получает копии базы).
 * Без адресата или бота ничего не делает. Никогда не бросает исключений.
 *
 * Падение определяется по файлу-метке: при запуске он создаётся, при штатной
 * остановке (SIGTERM при обновлении) удаляется. Метка осталась — прошлый запуск
 * оборвался; причина, если её успели записать, лежит внутри метки.
 */
@Injectable()
export class AdminNotifier implements OnApplicationBootstrap, OnApplicationShutdown {
  private readonly logger = new Logger(AdminNotifier.name);
  private readonly chatId: number | null;
  private readonly marker: string;
  private readonly lastSent = new Map<string, number>();
  private readonly onCrash = (error: unknown) => this.writeMarker(describe(error));

  constructor(
    @Inject(TELEGRAM_API) private readonly api: Api | null,
    config: ConfigService,
  ) {
    const id = Number(config.get<string>('ADMIN_CHAT_ID') || config.get<string>('BACKUP_CHAT_ID') || NaN);
    this.chatId = Number.isSafeInteger(id) ? id : null;
    // Рядом с папкой фото чеков: в контейнере это /app/data, не том — после
    // обновления контейнер новый и метки нет, после падения — тот же, и она есть.
    this.marker = resolve(dirname(resolve(config.get<string>('RECEIPT_IMAGES_DIR') || 'data/receipts')), '.running');
  }

  get enabled(): boolean {
    return this.api !== null && this.chatId !== null;
  }

  /**
   * Владелец сервиса — тот, кому бот пишет в личку (ADMIN_CHAT_ID, иначе
   * BACKUP_CHAT_ID): только ему открыта «Admin panel». В личке id чата = id человека.
   */
  isOwner(telegramId: number): boolean {
    return this.chatId !== null && this.chatId === telegramId;
  }

  /**
   * key — вид события («crash», «error:/api/debts»): повтор с тем же ключом раньше,
   * чем через everyMs, не отправляется. Возвращает, ушло ли сообщение.
   */
  async notify(key: string, text: string, everyMs = DEFAULT_EVERY_MS): Promise<boolean> {
    if (!this.api || this.chatId === null) return false;
    const now = Date.now();
    if (now - (this.lastSent.get(key) ?? -Infinity) < everyMs) return false;
    this.lastSent.set(key, now);
    try {
      await this.api.sendMessage(this.chatId, `⚠️ Lunch Splitter\n${text}`.slice(0, MAX_TEXT));
      return true;
    } catch (error) {
      this.logger.warn(`Уведомление владельцу не отправлено: ${String(error)}`);
      return false;
    }
  }

  /**
   * Отзыв из Mini App («Fikr bildirish») — обычным текстом, без «⚠️». replyUrl —
   * кнопка «написать автору» (профиль или чат с ним). Ушло ли сообщение.
   */
  async sendFeedback(text: string, reply?: { label: string; url: string }): Promise<boolean> {
    if (!this.api || this.chatId === null) return false;
    try {
      await this.api.sendMessage(this.chatId, text.slice(0, MAX_TEXT), {
        link_preview_options: { is_disabled: true },
        ...(reply ? { reply_markup: { inline_keyboard: [[{ text: reply.label, url: reply.url }]] } } : {}),
      });
      return true;
    } catch (error) {
      this.logger.warn(`Отзыв владельцу не отправлен: ${String(error)}`);
      // Кнопка с tg://user?id= не принимается, если человек скрыл профиль, — шлём без неё.
      if (!reply) return false;
      return this.sendFeedback(text);
    }
  }

  onApplicationBootstrap(): void {
    if (!this.enabled) return;
    if (existsSync(this.marker)) {
      const reason = safeRead(this.marker).trim();
      void this.notify(
        'crash',
        `Приложение аварийно завершилось и было перезапущено.${reason ? `\n\nПричина:\n${reason}` : ' Причина не записана (возможно, не хватило памяти).'}`,
        0,
      );
    }
    this.writeMarker('');
    // Необработанная ошибка завершит процесс — успеваем записать её в метку.
    process.on('uncaughtExceptionMonitor', this.onCrash);
  }

  onApplicationShutdown(): void {
    process.off('uncaughtExceptionMonitor', this.onCrash);
    if (!this.enabled) return;
    try {
      rmSync(this.marker, { force: true });
    } catch {
      // метку не убрали — при следующем запуске придёт лишнее сообщение, не страшно
    }
  }

  private writeMarker(content: string): void {
    try {
      mkdirSync(dirname(this.marker), { recursive: true });
      writeFileSync(this.marker, content);
    } catch (error) {
      this.logger.warn(`Метка запуска не записана: ${String(error)}`);
    }
  }
}

function safeRead(path: string): string {
  try {
    return readFileSync(path, 'utf8');
  } catch {
    return '';
  }
}

/** Ошибка для сообщения: текст и начало стека. */
export function describe(error: unknown): string {
  if (error instanceof Error) return (error.stack ?? `${error.name}: ${error.message}`).split('\n').slice(0, 8).join('\n');
  return String(error);
}
