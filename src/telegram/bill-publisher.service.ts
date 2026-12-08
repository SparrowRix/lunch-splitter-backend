import { Inject, Injectable, Logger } from '@nestjs/common';
import { Api, GrammyError, InlineKeyboard, InputFile } from 'grammy';
import { BillViewService } from '../bills/bill-view.service';
import { renderBillTable } from '../bills/render/bill-table.renderer';
import { BillView } from '../bills/bill-view.service';
import { GroupsService } from '../groups';
import { DEFAULT_LANG, Lang, texts } from '../i18n';
import {
  adjustmentCallbackData,
  buildAdjustmentMessage,
  buildBillCaption,
  buildPaidReceipt,
  cardCopyButton,
  myAmountCallbackData,
  paidCallbackData,
} from './bill-caption';
import { MiniAppLinkService } from './mini-app-link.service';
import { TELEGRAM_API } from './telegram.constants';

@Injectable()
export class BillPublisherService {
  private readonly logger = new Logger(BillPublisherService.name);

  constructor(
    @Inject(TELEGRAM_API) private readonly api: Api | null,
    private readonly bills: BillViewService,
    private readonly links: MiniAppLinkService,
    private readonly groups: GroupsService,
  ) {}

  /**
   * Отправляет таблицу чека в группу с кнопкой «To‘ladim» и запоминает message_id.
   * Если у группы есть тема «Obeti» — в неё; иначе в сам чат (обычная группа без тем
   * или форум без такой темы — там сообщение попадёт в «General»).
   */
  async publish(billId: string): Promise<number> {
    const api = this.requireApi();
    const view = await this.bills.getBillView(billId);

    const send = async (threadId: number | null) =>
      api.sendPhoto(view.chatId, new InputFile(renderBillTable(view), 'tushlik.png'), {
        ...(threadId === null ? {} : { message_thread_id: threadId }),
        caption: buildBillCaption(view),
        parse_mode: 'HTML',
        reply_markup: await this.keyboard(view),
      });
    let message;
    try {
      message = await send(view.threadId);
    } catch (error) {
      // Тему удалили: чек не должен пропасть — шлём в сам чат и забываем тему.
      if (view.threadId === null || !(error instanceof GrammyError) || !/thread not found/i.test(error.description)) throw error;
      this.logger.warn(`Темы ${view.threadId} в группе ${view.groupId} больше нет — чек ${billId} отправлен в сам чат`);
      await this.groups.forgetTopic(view.groupId, view.threadId);
      message = await send(null);
    }
    await this.bills.setSummaryMessageId(billId, message.message_id);
    return message.message_id;
  }

  /**
   * Чек исправили: в том же сообщении меняются таблица, подпись и кнопки. Если
   * сообщения в группе нет (не отправилось или его удалили) — отправляем заново.
   */
  async republish(billId: string): Promise<number> {
    const api = this.requireApi();
    const view = await this.bills.getBillView(billId);
    if (view.summaryMessageId === null) return this.publish(billId);
    try {
      await api.editMessageMedia(
        view.chatId,
        view.summaryMessageId,
        {
          type: 'photo',
          media: new InputFile(renderBillTable(view), 'tushlik.png'),
          caption: buildBillCaption(view),
          parse_mode: 'HTML',
        },
        { reply_markup: await this.keyboard(view) },
      );
      return view.summaryMessageId;
    } catch (error) {
      if (error instanceof GrammyError && /message to edit not found|message_id_invalid/i.test(error.description)) {
        return this.publish(billId);
      }
      throw error;
    }
  }

  /**
   * Чек удалили: убираем таблицу из группы. Своё сообщение бот удаляет только
   * первые 48 часов — позже помечаем его отменённым и снимаем кнопки.
   */
  async retract(chatId: number, messageId: number, lang: Lang = DEFAULT_LANG): Promise<void> {
    if (!this.api) return;
    try {
      await this.api.deleteMessage(chatId, messageId);
    } catch (error) {
      if (error instanceof GrammyError && /message to delete not found/i.test(error.description)) return;
      await this.api.editMessageCaption(chatId, messageId, {
        caption: texts(lang).group.cancelled,
        parse_mode: 'HTML',
        reply_markup: new InlineKeyboard(),
      });
    }
  }

  /**
   * Чек исправили после того, как эти люди оплатили: каждому — личное сообщение о
   * разнице с кнопкой «Farq to‘g‘irlandi» (на его языке). Кому бот написать не
   * может (гость, не открывал бота), тот увидит разницу в Mini App и в группе.
   */
  async notifyAdjustments(billId: string, adjustments: { userId: string; paid: number; due: number }[]): Promise<void> {
    if (!this.api || adjustments.length === 0) return;
    const view = await this.bills.getBillView(billId);
    for (const { userId, paid, due } of adjustments) {
      const person = view.participants.find((p) => p.userId === userId);
      if (!person || person.telegramId === null) continue;
      const lang = person.language ?? DEFAULT_LANG;
      try {
        await this.api.sendMessage(person.telegramId, buildAdjustmentMessage(view, paid, due, lang), {
          parse_mode: 'HTML',
          reply_markup: new InlineKeyboard().text(texts(lang).bot.adjustButton, adjustmentCallbackData(billId)),
        });
      } catch (error) {
        if (error instanceof GrammyError && (error.error_code === 403 || /chat not found/i.test(error.description))) continue;
        this.logger.warn(`Сообщение о разнице по чеку ${billId} не отправлено: ${String(error)}`);
      }
    }
  }

  /**
   * Файл человеку в личку (отчёт Excel). false — бот не может ему написать:
   * человек ещё не открывал бота.
   */
  async sendFile(telegramId: number, data: Buffer, fileName: string, caption: string): Promise<boolean> {
    const api = this.requireApi();
    try {
      await api.sendDocument(telegramId, new InputFile(data, fileName), { caption });
      return true;
    } catch (error) {
      if (error instanceof GrammyError && (error.error_code === 403 || /chat not found/i.test(error.description))) return false;
      throw error;
    }
  }

  /** Перерисовывает подпись со статусами оплат. Картинка не меняется. */
  async refreshCaption(billId: string): Promise<void> {
    const api = this.requireApi();
    const view = await this.bills.getBillView(billId);
    if (view.summaryMessageId === null) return;
    try {
      await api.editMessageCaption(view.chatId, view.summaryMessageId, {
        caption: buildBillCaption(view),
        parse_mode: 'HTML',
        reply_markup: await this.keyboard(view),
      });
    } catch (error) {
      // Два быстрых нажатия могут дать одинаковую подпись — это не ошибка.
      if (error instanceof GrammyError && error.description.includes('message is not modified')) return;
      this.logger.warn(`Не удалось обновить подпись чека ${billId}: ${String(error)}`);
    }
  }

  /**
   * После «To‘ladim» (в группе, в личке или в Mini App) — квитанция в личку тому,
   * кто перевёл: кому, за что и сколько. Если бот ему писать не может (не открывал
   * бота), молча пропускаем: оплата уже отмечена, подпись в группе обновлена.
   */
  async notifyPaid(
    billId: string,
    who: { userId: string } | { telegramId: number },
    lang: Lang = DEFAULT_LANG,
  ): Promise<void> {
    if (!this.api) return;
    const view = await this.bills.getBillView(billId);
    const participant = view.participants.find((p) =>
      'userId' in who ? p.userId === who.userId : p.telegramId === who.telegramId,
    );
    if (!participant || participant.telegramId === null || participant.status !== 'PAID') return;
    try {
      await this.api.sendMessage(participant.telegramId, buildPaidReceipt(view, participant, lang), { parse_mode: 'HTML' });
    } catch (error) {
      if (error instanceof GrammyError && (error.error_code === 403 || /chat not found/i.test(error.description))) return;
      this.logger.warn(`Квитанция об оплате чека ${billId} не отправлена: ${String(error)}`);
    }
  }

  private requireApi(): Api {
    if (!this.api) throw new Error('Бот выключен: задайте BOT_TOKEN');
    return this.api;
  }

  /**
   * «To‘ladim» (обычная, без цвета: кнопка общая для всех) и, если Mini App
   * настроен, ссылка на него; ниже — «Mening summam» (своя сумма приходит в
   * личку) и копирование карты без пробелов. Когда заплатили все, остаётся
   * только «📱 Ilova» — платить больше некому.
   */
  private async keyboard(view: BillView): Promise<InlineKeyboard> {
    const allPaid = view.participants.every((p) => p.isPayer || p.status === 'PAID');
    // Кнопки под таблицей общие для группы — надписи на языке группы.
    const t = texts(view.groupLang ?? DEFAULT_LANG).group;
    const keyboard = new InlineKeyboard();
    if (!allPaid) keyboard.text(t.paidButton, paidCallbackData(view.billId));
    const link = await this.links.groupLink(view.groupId).catch(() => null);
    if (link) keyboard.url(t.appButton, link);
    if (!allPaid) {
      keyboard.row().text(t.myAmountButton, myAmountCallbackData(view.billId));
    }
    const card = allPaid ? null : cardCopyButton(view.payerCardNumber);
    if (card) keyboard.row().copyText(card.text, card.copy);
    return keyboard;
  }
}

/** Надпись по умолчанию (узбекский); в группе с другим языком — texts(lang).group.appButton. */
export const APP_BUTTON_TEXT = texts(DEFAULT_LANG).group.appButton;
