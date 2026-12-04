import { Inject, Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Api } from 'grammy';
import type { CallbackQuery, Chat, ChatMemberUpdated, Message } from 'grammy/types';
import { BillPaymentsService } from '../bills/bill-payments.service';
import { GroupsService, isTopicName, TelegramChat } from '../groups';
import { BillPublisherService } from './bill-publisher.service';
import { CONFIRM_MESSAGES, parsePaidCallbackData } from './bill-caption';
import { MiniAppLinkService } from './mini-app-link.service';
import { TELEGRAM_API } from './telegram.constants';

const MEMBER_REFRESH_MS = 10 * 60 * 1000;

export interface CallbackAnswer {
  text: string;
}

/**
 * Обработка апдейтов Telegram без привязки к grammY Context: на вход — объекты
 * Bot API, на выход — вызовы сервисов. Так логику можно проверить тестами без бота.
 */
@Injectable()
export class TelegramUpdateHandler {
  private readonly logger = new Logger(TelegramUpdateHandler.name);
  private readonly topicName: string;
  /** chatId:userId → когда участник последний раз записан; чтобы не писать в БД на каждое сообщение. */
  private readonly seenMembers = new Map<string, number>();

  constructor(
    config: ConfigService,
    private readonly groups: GroupsService,
    private readonly payments: BillPaymentsService,
    private readonly publisher: BillPublisherService,
    private readonly links: MiniAppLinkService,
    @Inject(TELEGRAM_API) private readonly api: Api | null,
  ) {
    this.topicName = config.get<string>('OBETI_TOPIC_NAME') ?? 'Obeti';
  }

  /** Любое сообщение в группе: состав участников и поиск темы «Obeti». */
  async onGroupMessage(message: Message): Promise<void> {
    const chat = asGroupChat(message.chat);
    if (!chat) return;

    if (message.from) await this.rememberMember(chat, message.from);
    for (const user of message.new_chat_members ?? []) await this.groups.upsertMember(chat, user);
    if (message.left_chat_member) await this.groups.markLeft(chat.id, message.left_chat_member.id);

    const threadId = message.message_thread_id;
    if (threadId === undefined) return;
    const topicName =
      message.forum_topic_created?.name ??
      message.forum_topic_edited?.name ??
      (message.is_topic_message ? message.reply_to_message?.forum_topic_created?.name : undefined);
    if (isTopicName(topicName, this.topicName)) {
      const group = await this.groups.findByChatId(chat.id);
      if (group?.obetiThreadId !== threadId) {
        await this.groups.setObetiThread(chat, threadId);
        this.logger.log(`Тема «${this.topicName}» в «${chat.title}»: thread ${threadId}`);
      }
    }
  }

  /**
   * /obeti внутри темы — явно назначить её темой для чеков (если тема создана
   * раньше бота и в ней ещё не писали). Только для администраторов группы.
   */
  async onObetiCommand(message: Message): Promise<string | null> {
    const chat = asGroupChat(message.chat);
    if (!chat || !message.from) return null;
    if (!message.is_topic_message || message.message_thread_id === undefined) {
      return 'Bu buyruqni cheklar yuboriladigan mavzu ichida yuboring.';
    }
    if (!(await this.isAdmin(chat.id, message.from.id))) {
      return 'Bu buyruq faqat guruh administratorlari uchun.';
    }
    await this.groups.setObetiThread(chat, message.message_thread_id);
    return 'Tayyor: tushlik cheklari endi shu mavzuga yuboriladi.';
  }

  /** /app в группе — ссылка на Mini App этой группы. */
  async onAppCommand(message: Message): Promise<{ text: string; url?: string } | null> {
    const chat = asGroupChat(message.chat);
    if (!chat) return null;
    const group = await this.groups.upsertGroup(chat);
    const url = await this.links.groupLink(group.id);
    return url
      ? { text: 'Yangi chek qo‘shish va qarzlarni ko‘rish uchun ilovani oching:', url }
      : { text: 'Ilova hali sozlanmagan (MINI_APP_SHORT_NAME).' };
  }

  /** Бота добавили в группу: запоминаем группу, добавившего и администраторов. */
  async onMyChatMember(update: ChatMemberUpdated): Promise<void> {
    const chat = asGroupChat(update.chat);
    if (!chat) return;
    const status = update.new_chat_member.status;
    if (status !== 'member' && status !== 'administrator') return;

    await this.groups.upsertGroup(chat);
    await this.groups.upsertMember(chat, update.from);
    if (!this.api) return;
    try {
      const admins = await this.api.getChatAdministrators(chat.id);
      for (const admin of admins) await this.groups.upsertMember(chat, admin.user);
    } catch (error) {
      this.logger.warn(`Не удалось получить администраторов «${chat.title}»: ${String(error)}`);
    }
  }

  /** Вступления и выходы (приходят, если бот — администратор группы). */
  async onChatMember(update: ChatMemberUpdated): Promise<void> {
    const chat = asGroupChat(update.chat);
    if (!chat) return;
    const member = update.new_chat_member;
    if (member.status === 'left' || member.status === 'kicked') {
      await this.groups.markLeft(chat.id, member.user.id);
    } else if (member.status !== 'restricted' || member.is_member) {
      await this.groups.upsertMember(chat, member.user);
    }
  }

  /** Кнопка «To‘ladim». Возвращает текст уведомления; null — кнопка не наша. */
  async onCallbackQuery(query: CallbackQuery): Promise<CallbackAnswer | null> {
    const billId = parsePaidCallbackData(query.data);
    if (!billId) return null;

    const result = await this.payments.confirmByTelegramUser(billId, query.from.id);
    if (result === 'CONFIRMED') {
      await this.publisher.refreshCaption(billId);
    }
    return { text: CONFIRM_MESSAGES[result] };
  }

  private async rememberMember(chat: TelegramChat, user: NonNullable<Message['from']>): Promise<void> {
    const key = `${chat.id}:${user.id}`;
    const now = Date.now();
    const last = this.seenMembers.get(key);
    if (last !== undefined && now - last < MEMBER_REFRESH_MS) return;
    await this.groups.upsertMember(chat, user);
    this.seenMembers.set(key, now);
  }

  private async isAdmin(chatId: number, userId: number): Promise<boolean> {
    if (!this.api) return false;
    const member = await this.api.getChatMember(chatId, userId);
    return member.status === 'creator' || member.status === 'administrator';
  }
}

function asGroupChat(chat: Chat): TelegramChat | null {
  if (chat.type !== 'group' && chat.type !== 'supergroup') return null;
  return { id: chat.id, title: chat.title };
}
