import { Inject, Injectable, Logger, NotFoundException, OnApplicationBootstrap, OnModuleDestroy, Optional } from '@nestjs/common';
import { Api, GrammyError, InlineKeyboard, InputFile } from 'grammy';
import { AdminNotifier } from '../admin/admin-notifier.service';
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
import { classifySendError, describeSendError, SendFailure } from './publish-retry';
import { TELEGRAM_API } from './telegram.constants';

const SECOND = 1000;
const MINUTE = 60 * SECOND;
/** Паузы перед повторами отправки: сначала частые (обрыв на секунды), потом редкие — всего ~50 минут. */
const RETRY_DELAYS_MS = [SECOND, 3 * SECOND, 10 * SECOND, 30 * SECOND, 2 * MINUTE, 5 * MINUTE, 12 * MINUTE, 30 * MINUTE];
/** Правка уже отправленного сообщения: повторы безопасны (то же сообщение), но недолгие. */
const EDIT_RETRY_DELAYS_MS = [SECOND, 3 * SECOND, 10 * SECOND];
/** Чек старше суток после запуска сам не досылается: обед давно прошёл, решает человек. */
const RESUME_MAX_AGE_MS = 24 * 60 * MINUTE;
/** Сколько при остановке ждать запрос, который уже ушёл в Telegram (Docker даёт 10 с). */
const SHUTDOWN_WAIT_MS = 7 * SECOND;

/** Чек не отправлен, и сам бот больше пробовать не будет. */
export class PublishFailedError extends Error {
  constructor(
    reason: string,
    /** Таблица могла дойти до группы: пропал только ответ Telegram. */
    readonly maybeSent: boolean,
  ) {
    super(reason);
    this.name = 'PublishFailedError';
  }
}

/** Приложение останавливается: чек остался в очереди и дошлётся при запуске. */
class PublisherStoppedError extends Error {}

/** Отправка одного чека: пока она идёт (и ждёт повтора), второй такой же не бывает. */
interface Delivery {
  promise: Promise<number>;
  /** Не ждать конца паузы (нажали «Qayta yuborish», исправили чек). */
  wake: () => void;
}

@Injectable()
export class BillPublisherService implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly logger = new Logger(BillPublisherService.name);
  private readonly deliveries = new Map<string, Delivery>();
  private stopping = false;
  /** Меняются только в тестах. */
  retryDelaysMs = RETRY_DELAYS_MS;
  editRetryDelaysMs = EDIT_RETRY_DELAYS_MS;

  constructor(
    @Inject(TELEGRAM_API) private readonly api: Api | null,
    private readonly bills: BillViewService,
    private readonly links: MiniAppLinkService,
    private readonly groups: GroupsService,
    @Optional() private readonly notifier?: AdminNotifier,
  ) {}

  /**
   * Запуск: досылаем чеки, которые ждали отправки, когда приложение остановилось.
   * Если оно оборвалось посреди запроса к Telegram, таблица могла дойти — такие чеки
   * сами не повторяем, а помечаем UNKNOWN: решит человек кнопкой «Qayta yuborish».
   */
  async onApplicationBootstrap(): Promise<void> {
    if (!this.api) return;
    try {
      const { queued, interrupted } = await this.bills.recoverPublishing(new Date(Date.now() - RESUME_MAX_AGE_MS));
      for (const billId of interrupted) {
        this.logger.warn(`Чек ${billId}: приложение остановилось во время отправки, дошёл ли он до группы — неизвестно`);
      }
      if (interrupted.length > 0) this.notifyOwner('приложение остановилось во время отправки; возможно, чек дошёл');
      for (const billId of queued) {
        this.logger.log(`Чек ${billId} не был отправлен до остановки — отправляем`);
        // Итог неудачи уже в журнале и у владельца.
        void this.publish(billId).catch(() => undefined);
      }
    } catch (error) {
      this.logger.warn(`Не удалось проверить неотправленные чеки: ${String(error)}`);
    }
  }

  /** Остановка: паузы прерываем (чек остаётся в очереди), ушедший запрос недолго ждём. */
  async onModuleDestroy(): Promise<void> {
    this.stopping = true;
    const running = [...this.deliveries.values()];
    for (const delivery of running) delivery.wake();
    if (running.length === 0) return;
    await Promise.race([
      Promise.allSettled(running.map((delivery) => delivery.promise)),
      new Promise((resolve) => setTimeout(resolve, SHUTDOWN_WAIT_MS).unref()),
    ]);
  }

  /**
   * Отправляет таблицу чека в группу с кнопкой «To‘ladim» и возвращает message_id.
   * При обрыве связи, 5xx и 429 повторяет сам (RETRY_DELAYS_MS). Чек, который уже
   * отправляется, второй раз не шлётся: вызов присоединяется к идущей отправке и
   * торопит её. Чек, который уже в группе, тоже не шлётся.
   */
  publish(billId: string): Promise<number> {
    const running = this.deliveries.get(billId);
    if (running) {
      running.wake();
      return running.promise;
    }
    const pause = new Pause();
    const promise = this.deliver(billId, pause).finally(() => this.deliveries.delete(billId));
    this.deliveries.set(billId, { promise, wake: () => pause.wake(this.stopping) });
    return promise;
  }

  private async deliver(billId: string, pause: Pause): Promise<number> {
    let maybeSent = false;
    for (let attempt = 0; ; attempt++) {
      if (this.stopping) throw new PublisherStoppedError('Приложение останавливается');
      let failure: SendFailure;
      try {
        return await this.sendOnce(billId);
      } catch (error) {
        // Чек удалили — отправлять нечего.
        if (error instanceof NotFoundException) throw error;
        // Не SendAttemptError — сбой до отправки (база): в группу ничего не ушло.
        failure = error instanceof SendAttemptError ? error.failure : classifySendError(error);
      }
      maybeSent ||= failure.maybeSent;

      const delay = this.retryDelaysMs[attempt];
      if (!failure.retry || delay === undefined) {
        await this.bills.setPublishState(billId, maybeSent ? 'UNKNOWN' : 'FAILED', failure.reason);
        this.logger.warn(
          `Чек ${billId} сохранён, но не отправлен в группу (попыток: ${attempt + 1}${maybeSent ? ', мог дойти' : ''}): ${failure.reason}`,
        );
        this.notifyOwner(failure.reason);
        throw new PublishFailedError(failure.reason, maybeSent);
      }
      await this.bills.setPublishState(billId, 'QUEUED', failure.reason);
      const wait = Math.max(delay, failure.waitMs);
      this.logger.warn(`Чек ${billId}: попытка ${attempt + 1} не удалась, повтор через ${Math.ceil(wait / SECOND)} с: ${failure.reason}`);
      if (this.stopping) continue;
      // Срок из 429 сократить нельзя, обычную паузу — можно.
      await pause.wait(wait, failure.waitMs === 0);
    }
  }

  /**
   * Одна попытка. Сначала безобидный getMe: если связи нет или старое соединение
   * оборвано, это выяснится на нём, а не на отправке фото, — так «мог дойти, но
   * ответа нет» случается намного реже.
   */
  private async sendOnce(billId: string): Promise<number> {
    const view = await this.bills.getBillView(billId);
    if (view.summaryMessageId !== null) return view.summaryMessageId;

    let send: (threadId: number | null) => Promise<{ message_id: number }>;
    try {
      const api = this.requireApi();
      const photo = renderBillTable(view);
      const keyboard = await this.keyboard(view);
      send = (threadId) =>
        api.sendPhoto(view.chatId, new InputFile(photo, 'tushlik.png'), {
          ...(threadId === null ? {} : { message_thread_id: threadId }),
          caption: buildBillCaption(view),
          parse_mode: 'HTML',
          reply_markup: keyboard,
        });
    } catch (error) {
      throw new SendAttemptError(classifySendError(error));
    }
    try {
      await this.requireApi().getMe();
    } catch (error) {
      const failure = classifySendError(error);
      // Фото ещё не отправляли: дойти нечему, поэтому повторяем и после таймаута.
      throw new SendAttemptError({ ...failure, retry: failure.retry || failure.maybeSent, maybeSent: false });
    }

    await this.bills.setPublishState(billId, 'SENDING', null);
    let message: { message_id: number };
    try {
      message = await this.sendToTopic(billId, view, send);
    } catch (error) {
      throw new SendAttemptError(classifySendError(error));
    }
    let saved: boolean;
    try {
      saved = await this.bills.setSummaryMessageId(billId, message.message_id);
    } catch (error) {
      // Таблица уже в группе: повтор дал бы вторую.
      throw new SendAttemptError({ retry: false, maybeSent: true, waitMs: 0, reason: `message_id не записан: ${describeSendError(error)}` });
    }
    if (!saved) {
      // Пока таблица отправлялась, чек удалили — убираем её из группы.
      await this.retract(view.chatId, message.message_id, view.groupLang).catch((error) =>
        this.logger.warn(`Чек ${billId} удалён во время отправки, но сообщение в группе осталось: ${describeSendError(error)}`),
      );
      throw new NotFoundException('Чек не найден');
    }
    return message.message_id;
  }

  /**
   * Если у группы есть тема «Obeti» — в неё; иначе в сам чат (обычная группа без тем
   * или форум без такой темы — там сообщение попадёт в «General»).
   */
  private async sendToTopic(
    billId: string,
    view: BillView,
    send: (threadId: number | null) => Promise<{ message_id: number }>,
  ): Promise<{ message_id: number }> {
    try {
      return await send(view.threadId);
    } catch (error) {
      // Тему удалили: чек не должен пропасть — шлём в сам чат и забываем тему.
      if (view.threadId === null || !(error instanceof GrammyError) || !/thread not found/i.test(error.description)) throw error;
      this.logger.warn(`Темы ${view.threadId} в группе ${view.groupId} больше нет — чек ${billId} отправлен в сам чат`);
      await this.groups.forgetTopic(view.groupId, view.threadId);
      return send(null);
    }
  }

  private notifyOwner(reason: string): void {
    void this.notifier?.notify('publish', `Чек сохранён, но не отправлен в группу:\n${reason}`);
  }

  /**
   * Чек исправили: в том же сообщении меняются таблица, подпись и кнопки. Если
   * сообщения в группе нет (не отправилось или его удалили) — отправляем заново.
   * Если чек как раз отправляется, ждём конца: таблица могла уйти ещё старой, поэтому
   * затем правим сообщение. onlyPublished — чек, которого в группе нет, не слать:
   * таблица обновляется попутно, а не потому, что её просили отправить.
   */
  async republish(billId: string, { onlyPublished = false } = {}): Promise<number | null> {
    if (this.deliveries.has(billId)) await this.publish(billId);
    if (onlyPublished && (await this.bills.getBillView(billId)).summaryMessageId === null) return null;
    for (let attempt = 0; ; attempt++) {
      try {
        return await this.editOrPublish(billId);
      } catch (error) {
        if (error instanceof PublishFailedError || error instanceof NotFoundException) throw error;
        const failure = classifySendError(error);
        const delay = this.editRetryDelaysMs[attempt];
        // Правка того же сообщения второго чека не создаёт — повторяем и после таймаута.
        if (this.stopping || delay === undefined || !(failure.retry || failure.maybeSent)) {
          this.logger.warn(`Чек ${billId}: таблица в группе не обновлена: ${failure.reason}`);
          throw error;
        }
        await new Promise((resolve) => setTimeout(resolve, Math.max(delay, failure.waitMs)).unref());
      }
    }
  }

  private async editOrPublish(billId: string): Promise<number> {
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
      if (error instanceof GrammyError && /message is not modified/i.test(error.description)) return view.summaryMessageId;
      if (error instanceof GrammyError && /message to edit not found|message_id_invalid/i.test(error.description)) {
        // Снимаем именно этот номер: параллельная правка могла уже отправить новое сообщение.
        await this.bills.forgetSummaryMessage(billId, view.summaryMessageId);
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

/** Неудачная попытка отправки с разбором причины. */
class SendAttemptError extends Error {
  constructor(readonly failure: SendFailure) {
    super(failure.reason);
  }
}

/** Пауза между попытками, которую можно прервать. */
class Pause {
  private finish: (() => void) | null = null;
  private skippable = false;

  wait(ms: number, skippable: boolean): Promise<void> {
    this.skippable = skippable;
    return new Promise((resolve) => {
      const timer = setTimeout(() => this.finish?.(), ms);
      timer.unref();
      this.finish = () => {
        clearTimeout(timer);
        this.finish = null;
        resolve();
      };
    });
  }

  wake(force: boolean): void {
    if (force || this.skippable) this.finish?.();
  }
}

/** Надпись по умолчанию (узбекский); в группе с другим языком — texts(lang).group.appButton. */
export const APP_BUTTON_TEXT = texts(DEFAULT_LANG).group.appButton;
