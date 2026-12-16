import { Injectable, Logger } from '@nestjs/common';
import { Group, Prisma, User } from '@prisma/client';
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
  private readonly logger = new Logger(GroupsService.name);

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
    const saved = await this.prisma.user.upsert({
      where: { telegramId: BigInt(user.id) },
      create: { telegramId: BigInt(user.id), fullName, username: user.username ?? null },
      update: { fullName, username: user.username ?? null },
    });
    if (saved.username) await this.claimGuests(saved.id, saved.username);
    return saved;
  }

  /**
   * Гостя добавили в чек с @username, а теперь появился сам человек: чеки, доли и
   * долги гостя переходят к нему, запись гостя удаляется. Не вышло — гость остаётся
   * гостем: вход в приложение из-за этого ломаться не должен.
   */
  private async claimGuests(userId: string, username: string): Promise<void> {
    const guests = await this.prisma.user.findMany({
      where: { telegramId: null, username: { equals: username, mode: 'insensitive' } },
      select: { id: true },
    });
    for (const guest of guests) {
      try {
        const merged = await this.prisma.$transaction((tx) => mergeGuest(tx, guest.id, userId));
        this.logger.log(merged ? `Гость @${username} стал участником` : `Гость @${username} не привязан: оба есть в одном чеке`);
      } catch (error) {
        this.logger.warn(`Не удалось привязать гостя @${username}: ${String(error)}`);
      }
    }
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

  /**
   * Тема для чеков. pinned — её выбрали сами (команда /obeti): тогда бот больше не
   * переключается на тему с названием «Obeti».
   */
  async setObetiThread(chat: TelegramChat, threadId: number, pinned = false): Promise<void> {
    await this.prisma.group.upsert({
      where: { telegramChatId: BigInt(chat.id) },
      create: { telegramChatId: BigInt(chat.id), title: chat.title, obetiThreadId: threadId, topicPinned: pinned },
      update: { title: chat.title, obetiThreadId: threadId, ...(pinned ? { topicPinned: true } : {}) },
    });
  }

  /** Запоминает тему форума (или её новое название) — для выбора в настройках. */
  async rememberTopic(chat: TelegramChat, threadId: number, name: string): Promise<void> {
    const group = await this.upsertGroup(chat);
    const trimmed = name.trim().slice(0, 255);
    if (!trimmed) return;
    await this.prisma.groupTopic.upsert({
      where: { groupId_threadId: { groupId: group.id, threadId } },
      create: { groupId: group.id, threadId, name: trimmed },
      update: { name: trimmed },
    });
  }

  /** Известные боту темы группы и та, куда сейчас уходят чеки (null — сам чат). */
  async topics(groupId: string): Promise<{ current: number | null; topics: { threadId: number; name: string }[] }> {
    const group = await this.prisma.group.findUniqueOrThrow({
      where: { id: groupId },
      include: { topics: { orderBy: { name: 'asc' } } },
    });
    return {
      current: group.obetiThreadId,
      topics: group.topics.map((topic) => ({ threadId: topic.threadId, name: topic.name })),
    };
  }

  /**
   * Выбор из настроек Mini App: тема из известных или null — сам чат («General»).
   * false — такой темы бот не знает.
   */
  async chooseTopic(groupId: string, threadId: number | null): Promise<boolean> {
    if (threadId !== null) {
      const known = await this.prisma.groupTopic.count({ where: { groupId, threadId } });
      if (known === 0) return false;
    }
    await this.prisma.group.update({ where: { id: groupId }, data: { obetiThreadId: threadId, topicPinned: true } });
    return true;
  }

  /** Тема пропала (удалили): чеки снова идут в сам чат, тема убирается из списка. */
  async forgetTopic(groupId: string, threadId: number): Promise<void> {
    await this.prisma.groupTopic.deleteMany({ where: { groupId, threadId } });
    await this.prisma.group.updateMany({ where: { id: groupId, obetiThreadId: threadId }, data: { obetiThreadId: null } });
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

/**
 * Username гостя из формы: «@Ali_V», «ali_v», «t.me/ali_v» → «ali_v». null — пусто;
 * undefined — не похоже на username Telegram (4–32 латинские буквы, цифры, «_»).
 */
export function normalizeUsername(raw: string | undefined): string | null | undefined {
  const value = (raw ?? '').trim().replace(/^(https?:\/\/)?t\.me\//i, '').replace(/^@/, '').toLowerCase();
  if (!value) return null;
  return /^[a-z0-9_]{4,32}$/.test(value) ? value : undefined;
}

/**
 * Переносит всё, что записано на гостя, на настоящего участника и удаляет гостя.
 * false — оба уже есть в одном чеке (перенос задвоил бы человека): гость остаётся.
 * Карты гостя не переносятся: их вводил не владелец — свою он добавит сам.
 */
async function mergeGuest(tx: Prisma.TransactionClient, guestId: string, userId: string): Promise<boolean> {
  const involves = (id: string): Prisma.BillWhereInput => ({
    OR: [{ payerId: id }, { payments: { some: { userId: id } } }, { items: { some: { shares: { some: { userId: id } } } } }],
  });
  const shared = await tx.bill.count({ where: { AND: [involves(guestId), involves(userId)] } });
  if (shared > 0) return false;

  await tx.billPayment.updateMany({ where: { userId: guestId }, data: { userId } });
  await tx.billItemShare.updateMany({ where: { userId: guestId }, data: { userId } });
  await tx.bill.updateMany({ where: { payerId: guestId }, data: { payerId: userId } });
  // Группы гостя: человек остаётся в их списке; настоящим участником группы его
  // отметит бот или проверка при входе в Mini App.
  const memberships = await tx.groupMember.findMany({ where: { userId: guestId }, select: { groupId: true } });
  for (const { groupId } of memberships) {
    await tx.groupMember.upsert({
      where: { groupId_userId: { groupId, userId } },
      create: { groupId, userId, isGroupMember: false },
      update: {},
    });
  }
  await tx.user.delete({ where: { id: guestId } });
  return true;
}

/** «Obeti», « obeti », «OBETI» — одна и та же тема. */
export function isTopicName(actual: string | undefined, expected: string): boolean {
  return !!actual && actual.trim().toLocaleLowerCase() === expected.trim().toLocaleLowerCase();
}
