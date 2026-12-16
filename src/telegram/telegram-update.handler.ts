import { Inject, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Api, GrammyError, InlineKeyboard } from 'grammy';
import type { CallbackQuery, Chat, ChatMemberUpdated, Message } from 'grammy/types';
import { BillPaymentsService } from '../bills/bill-payments.service';
import { BillViewService } from '../bills/bill-view.service';
import { formatMoney } from '../bills/render/format';
import { GroupsService, isTopicName, TelegramChat } from '../groups';
import { DEFAULT_LANG, Lang, resolveLang, texts } from '../i18n';
import { ReceiptRecognitionService } from '../receipts/receipt-recognition.service';
import { BillPublisherService } from './bill-publisher.service';
import {
  buildWelcome,
  buildMyAmountMessage,
  confirmMessage,
  myAmountStartPayload,
  paidCallbackData,
  payButton,
  parseAdjustmentCallbackData,
  parseMyAmountCallbackData,
  parseMyAmountStartPayload,
  parsePaidCallbackData,
} from './bill-caption';
import { MiniAppLinkService } from './mini-app-link.service';
import { TELEGRAM_API } from './telegram.constants';

const MEMBER_REFRESH_MS = 10 * 60 * 1000;

export interface CallbackAnswer {
  text?: string;
  /** Окно вместо всплывающей подсказки. */
  showAlert?: boolean;
  /** Ссылка вида t.me/<bot>?start=…: Telegram откроет личный чат с ботом. */
  url?: string;
}

/** Результат отправки своей суммы в личку. */
type MyAmountResult =
  | { kind: 'SENT' }
  | { kind: 'CANNOT_MESSAGE' }
  | { kind: 'ALREADY_PAID'; amount: number }
  | { kind: 'IS_PAYER' | 'NOT_PARTICIPANT' | 'BILL_NOT_FOUND' };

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
  /** chatId:threadId → название темы, уже записанное в базу. */
  private readonly seenTopics = new Map<string, string>();

  constructor(
    config: ConfigService,
    private readonly groups: GroupsService,
    private readonly payments: BillPaymentsService,
    private readonly publisher: BillPublisherService,
    private readonly bills: BillViewService,
    private readonly links: MiniAppLinkService,
    private readonly recognition: ReceiptRecognitionService,
    @Inject(TELEGRAM_API) private readonly api: Api | null,
  ) {
    this.topicName = config.get<string>('OBETI_TOPIC_NAME') ?? 'Obeti';
  }

  /** Любое сообщение в группе: состав участников и поиск темы «Obeti». */
  async onGroupMessage(message: Message): Promise<void> {
    const chat = asGroupChat(message.chat);
    if (!chat) return;

    // Обычную группу превратили в супергруппу: у чата новый id, а группа та же —
    // иначе чеки и долги остались бы привязаны к чату, которого больше нет.
    if (message.migrate_to_chat_id !== undefined) {
      await this.groups.migrateChat(chat.id, message.migrate_to_chat_id);
      this.logger.log(`Группа «${chat.title}» стала супергруппой: ${chat.id} → ${message.migrate_to_chat_id}`);
      return;
    }

    if (message.from) await this.rememberMember(chat, message.from);
    for (const user of message.new_chat_members ?? []) await this.groups.upsertMember(chat, user);
    if (message.left_chat_member) await this.groups.markLeft(chat.id, message.left_chat_member.id);

    const threadId = message.message_thread_id;
    if (threadId === undefined) return;
    const topicName =
      message.forum_topic_created?.name ??
      message.forum_topic_edited?.name ??
      (message.is_topic_message ? message.reply_to_message?.forum_topic_created?.name : undefined);
    // Список тем Bot API не отдаёт — запоминаем каждую, чьё название увидели.
    if (topicName) await this.rememberTopic(chat, threadId, topicName);
    if (isTopicName(topicName, this.topicName)) {
      const group = await this.groups.findByChatId(chat.id);
      // Тему для чеков уже выбрали сами — по названию её не подменяем.
      if (group?.obetiThreadId !== threadId && !group?.topicPinned) {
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
    // Ответ видит вся группа — он на языке группы.
    const t = texts(resolveLang((await this.groups.findByChatId(chat.id))?.language)).group;
    if (!message.is_topic_message || message.message_thread_id === undefined) return t.obetiInTopic;
    if (!(await this.isAdmin(chat.id, message.from.id))) return t.obetiAdminsOnly;
    await this.groups.setObetiThread(chat, message.message_thread_id, true);
    const name = message.reply_to_message?.forum_topic_created?.name;
    if (name) await this.rememberTopic(chat, message.message_thread_id, name);
    return t.obetiDone;
  }

  /** Тему с тем же названием повторно в базу не пишем: сообщений в теме много. */
  private async rememberTopic(chat: TelegramChat, threadId: number, name: string): Promise<void> {
    const key = `${chat.id}:${threadId}`;
    if (this.seenTopics.get(key) === name) return;
    await this.groups.rememberTopic(chat, threadId, name);
    this.seenTopics.set(key, name);
  }

  /** /app в группе — ссылка на Mini App этой группы. */
  async onAppCommand(message: Message): Promise<{ text: string; url?: string; button?: string } | null> {
    const chat = asGroupChat(message.chat);
    if (!chat) return null;
    const group = await this.groups.upsertGroup(chat);
    const url = await this.links.groupLink(group.id);
    const t = texts(resolveLang(group.language)).group;
    return url ? { text: t.openApp, url, button: t.appButton } : { text: t.appNotConfigured };
  }

  /** Бота добавили в группу: запоминаем группу, добавившего и администраторов. */
  async onMyChatMember(update: ChatMemberUpdated): Promise<void> {
    const chat = asGroupChat(update.chat);
    if (!chat) return;
    const status = update.new_chat_member.status;
    if (status !== 'member' && status !== 'administrator') return;

    const group = await this.groups.upsertGroup(chat);
    await this.groups.upsertMember(chat, update.from);
    if (!this.api) return;
    // Здороваемся один раз — когда бота добавили, а не когда его сделали администратором.
    const before = update.old_chat_member.status;
    if (before === 'left' || before === 'kicked') {
      await this.greetGroup(chat, group, status === 'administrator');
    }
    try {
      const admins = await this.api.getChatAdministrators(chat.id);
      for (const admin of admins) await this.groups.upsertMember(chat, admin.user);
    } catch (error) {
      this.logger.warn(`Не удалось получить администраторов «${chat.title}»: ${String(error)}`);
    }
  }

  /**
   * Приветствие в группе: что бот делает и как начать, с кнопкой Mini App. На языке
   * группы (у новой — узбекский). Не отправилось (нет прав писать) — не страшно.
   */
  private async greetGroup(chat: TelegramChat, group: { id: string; language: string | null }, isAdmin: boolean): Promise<void> {
    if (!this.api) return;
    const t = texts(resolveLang(group.language)).group;
    const text = buildWelcome(t, { photo: this.recognition.enabled, isAdmin });
    try {
      const url = await this.links.groupLink(group.id).catch(() => null);
      await this.api.sendMessage(chat.id, text, url ? { reply_markup: new InlineKeyboard().url(t.appButton, url) } : {});
    } catch (error) {
      this.logger.warn(`Приветствие в «${chat.title}» не отправлено: ${String(error)}`);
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

  /** Кнопки «To‘ladim» и «Mening summam». Возвращает ответ на нажатие; null — кнопка не наша. */
  async onCallbackQuery(query: CallbackQuery): Promise<CallbackAnswer | null> {
    // Нажавший кнопку под чеком — участник группы; здесь же гость с его @username
    // становится им самим, и «To‘ladim» сразу находит его долю.
    const chat = query.message ? asGroupChat(query.message.chat) : null;
    if (chat) await this.rememberMember(chat, query.from);
    else if (!query.from.is_bot) await this.groups.upsertUser(query.from);

    const adjustmentBillId = parseAdjustmentCallbackData(query.data);
    if (adjustmentBillId) return this.onAdjustmentButton(adjustmentBillId, query);

    const myAmountBillId = parseMyAmountCallbackData(query.data);
    const billId = myAmountBillId ?? parsePaidCallbackData(query.data);
    if (!billId) return null;

    // Ответ на нажатие и личные сообщения видит только нажавший — на его языке.
    const lang = await this.groups.languageOf(query.from);
    if (myAmountBillId) return this.onMyAmountButton(myAmountBillId, query.from.id, lang);

    const result = await this.payments.confirmByTelegramUser(billId, query.from.id);
    if (result === 'CONFIRMED') {
      await this.publisher.refreshCaption(billId);
      await this.publisher.notifyPaid(billId, { telegramId: query.from.id }, lang);
    }
    // Нажато в личном сообщении «Mening summam» — там кнопка своя: ⛔ → ✅.
    if ((result === 'CONFIRMED' || result === 'ALREADY_PAID') && query.message?.chat.type === 'private') {
      await this.markPrivatePaid(query.message, billId, lang);
    }
    return { text: confirmMessage(result, lang) };
  }

  /**
   * «Farq to‘g‘irlandi» под личным сообщением: человек доплатил или получил возврат
   * после правки чека. Кнопка после нажатия убирается, подпись в группе обновляется.
   */
  private async onAdjustmentButton(billId: string, query: CallbackQuery): Promise<CallbackAnswer> {
    const lang = await this.groups.languageOf(query.from);
    const result = await this.payments.resolveAdjustmentByTelegramUser(billId, query.from.id);
    if (result === 'RESOLVED') await this.publisher.refreshCaption(billId).catch(() => undefined);
    if (this.api && query.message) {
      await this.api
        .editMessageReplyMarkup(query.message.chat.id, query.message.message_id, { reply_markup: { inline_keyboard: [] } })
        .catch(() => undefined);
    }
    return { text: result === 'RESOLVED' ? texts(lang).bot.adjustDone : texts(lang).bot.adjustNothing };
  }

  private async markPrivatePaid(
    message: NonNullable<CallbackQuery['message']>,
    billId: string,
    lang: Lang,
  ): Promise<void> {
    if (!this.api || !('reply_markup' in message) || !message.reply_markup) return;
    const keyboard = message.reply_markup.inline_keyboard.map((row) =>
      row.map((button) =>
        'callback_data' in button && button.callback_data === paidCallbackData(billId)
          ? payButton(billId, true, lang)
          : button,
      ),
    );
    try {
      await this.api.editMessageReplyMarkup(message.chat.id, message.message_id, { reply_markup: { inline_keyboard: keyboard } });
    } catch (error) {
      if (error instanceof GrammyError && error.description.includes('message is not modified')) return;
      this.logger.warn(`Не удалось обновить кнопку в личке (чек ${billId}): ${String(error)}`);
    }
  }

  /**
   * /start в личке. С параметром my_<billId> (пришёл по кнопке «Mening summam»,
   * когда бот ещё не мог писать человеку) — сразу присылает его сумму.
   * Возвращает текст ответа, если сумму отправить не удалось или параметра нет.
   */
  async onPrivateStart(message: Message, payload: string | undefined): Promise<string> {
    const lang = message.from ? await this.groups.languageOf(message.from) : DEFAULT_LANG;
    const billId = parseMyAmountStartPayload(payload);
    if (!billId || !message.from) return texts(lang).bot.greeting;
    const result = await this.sendMyAmount(billId, message.from.id, lang);
    return result.kind === 'SENT' ? '' : myAmountFailureText(result, lang);
  }

  private async onMyAmountButton(billId: string, telegramUserId: number, lang: Lang): Promise<CallbackAnswer> {
    const result = await this.sendMyAmount(billId, telegramUserId, lang);
    if (result.kind === 'SENT') return { text: texts(lang).bot.myAmountSent };
    if (result.kind === 'CANNOT_MESSAGE') {
      const url = await this.links.startLink(myAmountStartPayload(billId)).catch(() => null);
      if (url) return { url };
      return { text: texts(lang).bot.startBotFirst, showAlert: true };
    }
    return { text: myAmountFailureText(result, lang), showAlert: result.kind === 'ALREADY_PAID' };
  }

  /** Отправляет участнику в личку его долю по чеку с кнопками копирования. */
  private async sendMyAmount(billId: string, telegramUserId: number, lang: Lang): Promise<MyAmountResult> {
    let view;
    try {
      view = await this.bills.getBillView(billId);
    } catch (error) {
      if (error instanceof NotFoundException) return { kind: 'BILL_NOT_FOUND' };
      throw error;
    }
    const participant = view.participants.find((p) => p.telegramId === telegramUserId);
    if (!participant) return { kind: 'NOT_PARTICIPANT' };
    if (participant.isPayer) return { kind: 'IS_PAYER' };
    if (participant.status === 'PAID') return { kind: 'ALREADY_PAID', amount: participant.amountDue };
    if (!this.api) return { kind: 'CANNOT_MESSAGE' };

    const message = buildMyAmountMessage(view, participant, lang);
    const keyboard = new InlineKeyboard().copyText(message.amountButton.text, message.amountButton.copy);
    if (message.cardButton) keyboard.row().copyText(message.cardButton.text, message.cardButton.copy);
    keyboard.row().add(payButton(billId, false, lang));
    try {
      await this.api.sendMessage(telegramUserId, message.text, { parse_mode: 'HTML', reply_markup: keyboard });
      return { kind: 'SENT' };
    } catch (error) {
      // 403 — человек не открывал бота или заблокировал его; 400 chat not found — то же.
      if (error instanceof GrammyError && (error.error_code === 403 || /chat not found/i.test(error.description))) {
        return { kind: 'CANNOT_MESSAGE' };
      }
      throw error;
    }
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

function myAmountFailureText(result: Exclude<MyAmountResult, { kind: 'SENT' }>, lang: Lang): string {
  const t = texts(lang).bot;
  switch (result.kind) {
    case 'ALREADY_PAID':
      return t.alreadyPaidAmount(formatMoney(result.amount));
    case 'IS_PAYER':
    case 'NOT_PARTICIPANT':
    case 'BILL_NOT_FOUND':
      return t.confirm[result.kind];
    case 'CANNOT_MESSAGE':
      return t.cannotMessage;
  }
}

function asGroupChat(chat: Chat): TelegramChat | null {
  if (chat.type !== 'group' && chat.type !== 'supergroup') return null;
  return { id: chat.id, title: chat.title };
}
