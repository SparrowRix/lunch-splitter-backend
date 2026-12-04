import { Inject, Injectable, Logger } from '@nestjs/common';
import { Api, GrammyError, InlineKeyboard, InputFile } from 'grammy';
import { BillViewService } from '../bills/bill-view.service';
import { renderBillTable } from '../bills/render/bill-table.renderer';
import { buildBillCaption, PAID_BUTTON_TEXT, paidCallbackData } from './bill-caption';
import { TELEGRAM_API } from './telegram.constants';

export class ObetiTopicMissingError extends Error {
  constructor() {
    super(
      'Тема «Obeti» в группе ещё не известна боту: отправьте /obeti внутри темы или переименуйте/создайте тему заново',
    );
    this.name = 'ObetiTopicMissingError';
  }
}

@Injectable()
export class BillPublisherService {
  private readonly logger = new Logger(BillPublisherService.name);

  constructor(
    @Inject(TELEGRAM_API) private readonly api: Api | null,
    private readonly bills: BillViewService,
  ) {}

  /** Отправляет таблицу чека в тему «Obeti» с кнопкой «To‘ladim» и запоминает message_id. */
  async publish(billId: string): Promise<number> {
    const api = this.requireApi();
    const view = await this.bills.getBillView(billId);
    if (view.threadId === null) throw new ObetiTopicMissingError();

    const message = await api.sendPhoto(view.chatId, new InputFile(renderBillTable(view), 'tushlik.png'), {
      message_thread_id: view.threadId,
      caption: buildBillCaption(view),
      parse_mode: 'HTML',
      reply_markup: paidKeyboard(billId),
    });
    await this.bills.setSummaryMessageId(billId, message.message_id);
    return message.message_id;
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
        reply_markup: paidKeyboard(billId),
      });
    } catch (error) {
      // Два быстрых нажатия могут дать одинаковую подпись — это не ошибка.
      if (error instanceof GrammyError && error.description.includes('message is not modified')) return;
      this.logger.warn(`Не удалось обновить подпись чека ${billId}: ${String(error)}`);
    }
  }

  private requireApi(): Api {
    if (!this.api) throw new Error('Бот выключен: задайте BOT_TOKEN');
    return this.api;
  }
}

function paidKeyboard(billId: string): InlineKeyboard {
  return new InlineKeyboard().text(PAID_BUTTON_TEXT, paidCallbackData(billId));
}
