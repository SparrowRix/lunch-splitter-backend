import { Injectable } from '@nestjs/common';
import { Group, User } from '@prisma/client';
import { Lang, resolveLang } from '../i18n';
import { PrismaService } from '../prisma';

export interface TelegramChat {
  id: number;
  title: string;
}

export interface TelegramUser {
  id: number;
  is_bot: boolean;
  first_name: string;
  last_name?: string;
  username?: string;
  /** Язык клиента Telegram; в базе не хранится — приходит с каждым апдейтом и initData. */
  language_code?: string;
}

/**
 * Состав группы и её тема «Obeti».
 *
 * Bot API не умеет отдавать список всех участников группы, поэтому состав
 * собирается по ходу: из авторов сообщений, вступлений/выходов (chat_member,
 * new_chat_members, left_chat_member) и администраторов, которых бот видит при
 * добавлении. Кто ни разу не писал в группу, появится, когда откроет Mini App.
 */
@Injectable()
export class GroupsService {
  constructor(private readonly prisma: PrismaService) {}

  async upsertGroup(chat: TelegramChat): Promise<Group> {
    return this.prisma.group.upsert({
      where: { telegramChatId: BigInt(chat.id) },
      create: { telegramChatId: BigInt(chat.id), title: chat.title },
      update: { title: chat.title },
    });
  }

  /** Запоминает участника группы (или обновляет имя). Боты пропускаются. */
  async upsertMember(chat: TelegramChat, user: TelegramUser): Promise<void> {
    if (user.is_bot) return;
    const group = await this.upsertGroup(chat);
    const saved = await this.upsertUser(user);
    await this.addMember(group.id, saved.id);
  }

  /** Пользователь Telegram в БД (создаёт или обновляет имя/username). */
  async upsertUser(user: Omit<TelegramUser, 'is_bot'>): Promise<User> {
    const fullName = displayName(user);
    return this.prisma.user.upsert({
      where: { telegramId: BigInt(user.id) },
      create: { telegramId: BigInt(user.id), fullName, username: user.username ?? null },
      update: { fullName, username: user.username ?? null },
    });
  }

  /**
   * Язык человека для личных сообщений бота: выбранный в Mini App, иначе язык
   * его Telegram из апдейта, иначе узбекский.
   */
  async languageOf(user: Pick<TelegramUser, 'id' | 'language_code'>): Promise<Lang> {
    const saved = await this.prisma.user.findUnique({
      where: { telegramId: BigInt(user.id) },
      select: { language: true },
    });
    return resolveLang(saved?.language, user.language_code);
  }

  /** Запоминает язык, выбранный в Mini App. */
  async setLanguage(userId: string, language: Lang): Promise<void> {
    await this.prisma.user.update({ where: { id: userId }, data: { language } });
  }

  /** Язык таблицы, подписи и кнопок в группе — его может выбрать любой участник. */
  async setGroupLanguage(groupId: string, language: Lang): Promise<void> {
    await this.prisma.group.update({ where: { id: groupId }, data: { language } });
  }

  /** Отмечает пользователя активным участником группы Telegram. */
  async addMember(groupId: string, userId: string): Promise<void> {
    await this.prisma.groupMember.upsert({
      where: { groupId_userId: { groupId, userId } },
      create: { groupId, userId, isGroupMember: true },
      update: { isGroupMember: true, isActive: true },
    });
  }

  /** Участник вышел или удалён: в выборе его больше нет, но чеки и долги остаются. */
  async markLeft(chatId: number, telegramUserId: number): Promise<void> {
    await this.prisma.groupMember.updateMany({
      where: {
        group: { telegramChatId: BigInt(chatId) },
        user: { telegramId: BigInt(telegramUserId) },
      },
      data: { isActive: false },
    });
  }

  async setObetiThread(chat: TelegramChat, threadId: number): Promise<void> {
    await this.prisma.group.upsert({
      where: { telegramChatId: BigInt(chat.id) },
      create: { telegramChatId: BigInt(chat.id), title: chat.title, obetiThreadId: threadId },
      update: { title: chat.title, obetiThreadId: threadId },
    });
  }

  /**
   * Обычная группа стала супергруппой — Telegram выдал чату новый id. Переносим его
   * в ту же запись группы; если новая запись уже успела появиться (бот увидел
   * сообщение в супергруппе раньше), оставляем как есть.
   */
  async migrateChat(oldChatId: number, newChatId: number): Promise<void> {
    const taken = await this.prisma.group.findUnique({ where: { telegramChatId: BigInt(newChatId) } });
    if (taken) return;
    await this.prisma.group.updateMany({
      where: { telegramChatId: BigInt(oldChatId) },
      data: { telegramChatId: BigInt(newChatId) },
    });
  }

  async findByChatId(chatId: number): Promise<Group | null> {
    return this.prisma.group.findUnique({ where: { telegramChatId: BigInt(chatId) } });
  }
}

export function displayName(user: Pick<TelegramUser, 'first_name' | 'last_name' | 'username'>): string {
  const name = [user.first_name, user.last_name].filter(Boolean).join(' ').trim();
  return name || (user.username ? `@${user.username}` : 'Без имени');
}

/** «Obeti», « obeti », «OBETI» — одна и та же тема. */
export function isTopicName(actual: string | undefined, expected: string): boolean {
  return !!actual && actual.trim().toLocaleLowerCase() === expected.trim().toLocaleLowerCase();
}
