import {
  BadRequestException,
  Body,
  ConflictException,
  Controller,
  Delete,
  ForbiddenException,
  Get,
  HttpCode,
  Logger,
  NotFoundException,
  Param,
  ParseUUIDPipe,
  Post,
  Put,
  Query,
  UseGuards,
} from '@nestjs/common';
import { BillPaymentStatus } from '@prisma/client';
import { AdminNotifier } from '../admin';
import { AuthUser, CurrentUser, TelegramAuthGuard } from '../auth';
import {
  BillPaymentsService,
  BILLS_FILTERS,
  BillsFilter,
  BillsService,
  canResend,
  CARD_ORDER,
  DebtsService,
  GroupHistoryService,
  GroupReportService,
  MAX_CARDS_PER_USER,
  publishStatus,
  RECENT_BILLS_DEFAULT,
  SplitResult,
  STATS_PERIODS,
  StatsPeriod,
  toSavedCard,
} from '../bills';
import { GroupAccessService, GroupsService, isUuid } from '../groups';
import { Lang, localizedError, resolveLang, texts } from '../i18n';
import { PrismaService } from '../prisma';
import { ReceiptImageStore, ReceiptRecognitionService } from '../receipts';
import { BillPublisherService, describeSendError, PublishFailedError } from '../telegram';
import {
  BillCalculationBody,
  billCalculationSchema,
  CreateBillBody,
  createBillSchema,
  ReportBody,
  reportSchema,
  ResendBody,
  resendSchema,
  SetLanguageBody,
  setLanguageSchema,
  SetPaymentStatusBody,
  setPaymentStatusSchema,
  SettleBody,
  settleSchema,
  SetTopicBody,
  setTopicSchema,
  ZodPipe,
} from './schemas';

/** HTTP API для Telegram Mini App. Все запросы авторизуются initData. */
@Controller('api')
@UseGuards(TelegramAuthGuard)
export class ApiController {
  private readonly logger = new Logger(ApiController.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly access: GroupAccessService,
    private readonly groups: GroupsService,
    private readonly bills: BillsService,
    private readonly payments: BillPaymentsService,
    private readonly debts: DebtsService,
    private readonly history: GroupHistoryService,
    private readonly publisher: BillPublisherService,
    private readonly recognition: ReceiptRecognitionService,
    private readonly images: ReceiptImageStore,
    private readonly reports: GroupReportService,
    private readonly notifier: AdminNotifier,
  ) {}

  /** Кто я, мои группы и группа, из которой открыто приложение. */
  @Get('me')
  async me(@CurrentUser() auth: AuthUser) {
    let startGroupId: string | null = null;
    if (auth.startParam && isUuid(auth.startParam)) {
      try {
        startGroupId = (await this.access.assertMember(auth.startParam, auth)).id;
      } catch (error) {
        if (!(error instanceof ForbiddenException || error instanceof NotFoundException)) throw error;
      }
    }

    const user = await this.prisma.user.findUniqueOrThrow({
      where: { id: auth.userId },
      include: {
        cards: CARDS_QUERY,
        memberships: {
          where: { isActive: true, isGroupMember: true },
          include: { group: true },
          orderBy: { group: { title: 'asc' } },
        },
      },
    });
    return {
      user: { id: user.id, fullName: user.fullName, ...cardsOf(user.cards) },
      // Язык интерфейса: выбранный в Mini App, иначе язык Telegram, иначе узбекский.
      language: auth.language,
      // language — язык таблицы и подписи в самой группе (не интерфейса Mini App).
      groups: user.memberships.map((m) => ({
        id: m.group.id,
        title: m.group.title,
        language: resolveLang(m.group.language),
      })),
      startGroupId,
      // Без ключа Anthropic Mini App прячет кнопку «Chekni skanerlash».
      features: { receiptRecognition: this.recognition.enabled },
      // Владельцу на главной видна строка «Admin panel» (сам доступ проверяет OwnerGuard).
      isAdmin: this.notifier.isOwner(auth.telegramId),
    };
  }

  /** Переключатель языка в Mini App: выбор действует и для личных сообщений бота. */
  @Put('me/language')
  async setLanguage(
    @CurrentUser() auth: AuthUser,
    @Body(new ZodPipe(setLanguageSchema)) body: SetLanguageBody,
  ): Promise<{ language: Lang }> {
    await this.groups.setLanguage(auth.userId, body.language);
    return { language: body.language };
  }

  /**
   * Язык сообщений бота в группе (таблица, подпись, кнопки). Меняет любой участник;
   * действует на новые чеки и на обновления уже отправленных.
   */
  @Put('groups/:groupId/language')
  async setGroupLanguage(
    @CurrentUser() auth: AuthUser,
    @Param('groupId') groupId: string,
    @Body(new ZodPipe(setLanguageSchema)) body: SetLanguageBody,
  ): Promise<{ language: Lang }> {
    const group = await this.access.assertMember(groupId, auth);
    await this.groups.setGroupLanguage(group.id, body.language);
    return { language: body.language };
  }

  /** Темы группы-форума, которые знает бот, и та, куда сейчас уходят чеки (null — сам чат). */
  @Get('groups/:groupId/topics')
  async topics(@CurrentUser() auth: AuthUser, @Param('groupId') groupId: string) {
    const group = await this.access.assertMember(groupId, auth);
    return this.groups.topics(group.id);
  }

  /**
   * Куда слать чеки: тема из известных или null — сам чат. Как и язык группы, это
   * настройка на всех; меняет любой участник.
   */
  @Put('groups/:groupId/topic')
  async setTopic(
    @CurrentUser() auth: AuthUser,
    @Param('groupId') groupId: string,
    @Body(new ZodPipe(setTopicSchema)) body: SetTopicBody,
  ) {
    const group = await this.access.assertMember(groupId, auth);
    if (!(await this.groups.chooseTopic(group.id, body.threadId))) {
      throw new BadRequestException(localizedError('TOPIC_UNKNOWN'));
    }
    return this.groups.topics(group.id);
  }

  /** Отчёт группы за месяц в Excel: бот присылает файл в личку. */
  @Post('groups/:groupId/report')
  @HttpCode(200)
  async report(
    @CurrentUser() auth: AuthUser,
    @Param('groupId') groupId: string,
    @Body(new ZodPipe(reportSchema)) body: ReportBody,
  ) {
    const group = await this.access.assertMember(groupId, auth);
    const report = await this.reports.monthReport(group.id, body.month, auth.language);
    const t = texts(auth.language).report;
    const sent = await this.publisher.sendFile(
      auth.telegramId,
      report.file,
      t.fileName(report.month),
      t.caption(group.title, report.month),
    );
    if (!sent) throw new BadRequestException(localizedError('REPORT_START_BOT'));
    return { sent: true, month: report.month, bills: report.bills };
  }

  /** Участники группы и запомненные гости — для выбора едоков и плательщика. */
  @Get('groups/:groupId/members')
  async members(@CurrentUser() auth: AuthUser, @Param('groupId') groupId: string) {
    const group = await this.access.assertMember(groupId, auth);
    const members = await this.prisma.groupMember.findMany({
      where: { groupId: group.id, isActive: true },
      include: { user: { include: { cards: CARDS_QUERY } } },
      orderBy: [{ isGroupMember: 'desc' }, { user: { fullName: 'asc' } }],
    });
    // Сколько раз человек обедал с группой за последнее время — Mini App показывает
    // частых первыми: в большой группе обычно ходит одна и та же компания.
    const lunches = await this.prisma.billPayment.groupBy({
      by: ['userId'],
      where: { bill: { groupId: group.id, createdAt: { gte: new Date(Date.now() - FREQUENT_DAYS * DAY_MS) } } },
      _count: { _all: true },
    });
    const lunchCount = new Map(lunches.map((row) => [row.userId, row._count._all]));
    return {
      group: { id: group.id, title: group.title, hasObetiTopic: group.obetiThreadId !== null },
      members: members.map((m) => ({
        userId: m.userId,
        fullName: m.user.fullName,
        username: m.user.username,
        // Гость — человек без Telegram. Кого добавили по @username и он уже известен
        // боту, — не гость, даже если в группе его бот ещё не видел.
        isGuest: m.user.telegramId === null,
        isMe: m.userId === auth.userId,
        lunchCount: lunchCount.get(m.userId) ?? 0,
        ...cardsOf(m.user.cards),
      })),
    };
  }

  /** Расчёт без сохранения — Mini App показывает доли перед подтверждением. */
  @Post('groups/:groupId/bills/preview')
  @HttpCode(200)
  async preview(
    @CurrentUser() auth: AuthUser,
    @Param('groupId') groupId: string,
    @Body(new ZodPipe(billCalculationSchema)) body: BillCalculationBody,
  ): Promise<SplitResult> {
    await this.access.assertMember(groupId, auth);
    return this.bills.preview(body);
  }

  /**
   * Сохраняет чек и отправляет таблицу в тему «Obeti». Если отправить не удалось
   * (бот не в группе, нет темы), чек всё равно сохранён — долги видны в Mini App.
   */
  @Post('groups/:groupId/bills')
  async create(
    @CurrentUser() auth: AuthUser,
    @Param('groupId') groupId: string,
    @Body(new ZodPipe(createBillSchema)) body: CreateBillBody,
  ) {
    const group = await this.access.assertMember(groupId, auth);
    const { billId, split, duplicate } = await this.bills.createBill({
      ...body,
      groupId: group.id,
      queuePublish: true,
      createdByUserId: auth.userId,
      receiptImageUrl: await this.receiptImage(auth, body),
    });
    if (duplicate) {
      // Повтор того же запроса: чек уже есть, второй раз в группу не отправляем.
      const status = publishStatus(await this.prisma.bill.findUniqueOrThrow({ where: { id: billId } }));
      return {
        billId,
        totalAmount: split.totalAmount,
        published: status === 'SENT',
        ...(status === 'PENDING' ? { publishPending: true } : {}),
        ...(canResend(status) ? { publishStatus: status } : {}),
        duplicate: true,
      };
    }
    return { billId, totalAmount: split.totalAmount, ...(await this.publishOutcome(billId, this.publisher.publish(billId))) };
  }

  /**
   * Исправить чек: тело то же, что при создании. Таблица в группе заменяется в
   * том же сообщении. Можно тому, кто создал чек, и плательщику.
   */
  @Put('bills/:billId')
  async update(
    @CurrentUser() auth: AuthUser,
    @Param('billId', ParseUUIDPipe) billId: string,
    @Body(new ZodPipe(createBillSchema)) body: CreateBillBody,
  ) {
    await this.access.assertMember(await this.history.billGroupId(billId), auth);
    const { split, adjustments } = await this.bills.updateBill(
      billId,
      { ...body, clientRequestId: undefined, receiptImageUrl: await this.receiptImage(auth, body) },
      auth.userId,
    );
    // Кто уже оплатил, а сумма изменилась, узнаёт о разнице из личного сообщения бота.
    void this.publisher
      .notifyAdjustments(billId, adjustments)
      .catch((error) => this.logger.warn(`Сообщения о разнице по чеку ${billId} не отправлены: ${String(error)}`));
    return { billId, totalAmount: split.totalAmount, ...(await this.publishOutcome(billId, this.publisher.republish(billId))) };
  }

  /**
   * «Qayta yuborish»: таблица не дошла до группы — отправить ещё раз. Можно тому, кто
   * создал чек, и плательщику. Если чек мог дойти (UNKNOWN), нужен force: Mini App
   * сначала просит проверить группу.
   */
  @Post('bills/:billId/publish')
  @HttpCode(200)
  async resend(
    @CurrentUser() auth: AuthUser,
    @Param('billId', ParseUUIDPipe) billId: string,
    @Body(new ZodPipe(resendSchema)) body: ResendBody,
  ) {
    await this.access.assertMember(await this.history.billGroupId(billId), auth);
    const bill = await this.prisma.bill.findUnique({ where: { id: billId } });
    if (!bill) throw new NotFoundException(localizedError('BILL_NOT_FOUND'));
    if (bill.createdByUserId !== auth.userId && bill.payerId !== auth.userId) {
      throw new ForbiddenException(localizedError('BILL_RESEND_FORBIDDEN'));
    }
    const status = publishStatus(bill);
    if (status === 'SENT') return { published: true };
    if (status === 'UNKNOWN' && !body.force) throw new ConflictException(localizedError('BILL_MAYBE_SENT'));
    return this.publishOutcome(billId, this.publisher.publish(billId));
  }

  /** Удалить чек вместе с долгами; таблица из группы убирается. */
  @Delete('bills/:billId')
  async remove(@CurrentUser() auth: AuthUser, @Param('billId', ParseUUIDPipe) billId: string) {
    await this.access.assertMember(await this.history.billGroupId(billId), auth);
    const { chatId, summaryMessageId, groupLanguage } = await this.bills.deleteBill(billId, auth.userId);
    if (summaryMessageId !== null) {
      await this.publisher
        .retract(chatId, summaryMessageId, resolveLang(groupLanguage))
        .catch((error) => this.logger.warn(`Чек ${billId} удалён, но сообщение в группе осталось: ${String(error)}`));
    }
    return { deleted: true };
  }

  /** Имя файла фото чека, если человек сам загрузил его при распознавании. */
  private async receiptImage(auth: AuthUser, body: CreateBillBody): Promise<string | undefined> {
    if (!body.receiptImageId) return undefined;
    return (await this.images.claim(auth.userId, body.receiptImageId)) ?? undefined;
  }

  /**
   * Долго ждать Telegram в Mini App не заставляем: отправка (и повторы) продолжатся в
   * фоне. publishStatus есть, когда отправить можно только вручную, — Mini App покажет
   * «Qayta yuborish». Ошибки пишет в журнал сам BillPublisherService.
   */
  private async publishOutcome(billId: string, sending: Promise<unknown>) {
    const publishing = sending.then(
      () => ({ published: true as const }),
      (error: unknown) => {
        if (error instanceof PublishFailedError) {
          return { published: false as const, publishError: error.message, publishStatus: error.maybeSent ? 'UNKNOWN' : 'FAILED' };
        }
        this.logger.warn(`Чек ${billId}: таблица в группе не отправлена или не обновлена: ${describeSendError(error)}`);
        return { published: false as const, publishError: describeSendError(error) };
      },
    );
    return Promise.race([publishing, delay(PUBLISH_WAIT_MS).then(() => ({ published: false as const, publishPending: true }))]);
  }

  @Get('debts')
  async myBalance(@CurrentUser() auth: AuthUser) {
    const [myDebts, owedToMe] = await Promise.all([this.debts.myDebts(auth.userId), this.debts.owedToMe(auth.userId)]);
    return { myDebts, owedToMe };
  }

  /**
   * «Hammasini to‘ladim»: все мои долги одному человеку разом, со взаимозачётом
   * его долгов мне. Подписи затронутых чеков в группах обновляются.
   */
  @Post('debts/settle')
  @HttpCode(200)
  async settle(@CurrentUser() auth: AuthUser, @Body(new ZodPipe(settleSchema)) body: SettleBody) {
    const outcome = await this.debts.settleWith(auth.userId, body.userId, body.expectedAmount, body.groupId);
    switch (outcome.result) {
      case 'NOTHING_TO_SETTLE':
        throw new BadRequestException(localizedError('SETTLE_NOTHING'));
      case 'OTHER_OWES_MORE':
        throw new BadRequestException(localizedError('SETTLE_OTHER_OWES_MORE'));
      case 'AMOUNT_CHANGED':
        throw new ConflictException(localizedError('SETTLE_AMOUNT_CHANGED'));
    }
    for (const billId of outcome.billIds) await this.refreshCaption(billId);
    return { transferred: outcome.transferred, offset: outcome.offset, bills: outcome.billIds.length };
  }

  /** «So‘nggi cheklar» группы — для главной. */
  @Get('groups/:groupId/bills')
  async recentBills(
    @CurrentUser() auth: AuthUser,
    @Param('groupId') groupId: string,
    @Query('limit') limit?: string,
    @Query('offset') offset?: string,
    @Query('filter') filter = 'all',
  ) {
    const group = await this.access.assertMember(groupId, auth);
    const n = limit === undefined ? RECENT_BILLS_DEFAULT : Number(limit);
    if (!Number.isInteger(n) || n < 1) throw new BadRequestException('limit: butun son kerak');
    const skip = offset === undefined ? 0 : Number(offset);
    if (!Number.isInteger(skip) || skip < 0) throw new BadRequestException('offset: butun son kerak');
    if (!BILLS_FILTERS.includes(filter as BillsFilter)) throw new BadRequestException('filter: all, open, closed yoki payer');
    // Только чеки, к которым человек имеет отношение: ел, платил или сам внёс.
    return this.history.myBills(group.id, auth.userId, { limit: n, offset: skip, filter: filter as BillsFilter });
  }

  /** «Chek tafsiloti» — только участникам группы, где чек создан. */
  @Get('bills/:billId')
  async billDetails(@CurrentUser() auth: AuthUser, @Param('billId', ParseUUIDPipe) billId: string) {
    await this.access.assertMember(await this.history.billGroupId(billId), auth);
    return this.history.billDetails(billId, auth.userId, auth.language);
  }

  /** «Statistika» группы за неделю, месяц или год. */
  @Get('groups/:groupId/stats')
  async stats(@CurrentUser() auth: AuthUser, @Param('groupId') groupId: string, @Query('period') period = 'month') {
    if (!STATS_PERIODS.includes(period as StatsPeriod)) throw new BadRequestException('period: week, month yoki year');
    const group = await this.access.assertMember(groupId, auth);
    return this.history.stats(group.id, auth.userId, period as StatsPeriod, auth.language);
  }

  /** «To‘ladim» из Mini App — то же, что кнопка под фото. */
  @Post('bills/:billId/pay')
  @HttpCode(200)
  async pay(@CurrentUser() auth: AuthUser, @Param('billId', ParseUUIDPipe) billId: string) {
    const result = await this.payments.confirmByUser(billId, auth.userId);
    if (result === 'BILL_NOT_FOUND') throw new NotFoundException(localizedError('BILL_NOT_FOUND'));
    if (result === 'CONFIRMED') {
      await this.refreshCaption(billId);
      await this.publisher
        .notifyPaid(billId, { userId: auth.userId }, auth.language)
        .catch((error) => this.logger.warn(`Квитанция по чеку ${billId} не отправлена: ${String(error)}`));
    }
    return { result, message: texts(auth.language).bot.confirm[result] };
  }

  /**
   * «Farq to‘g‘irlandi»: чек исправили после моей оплаты, разницу я доплатил или
   * получил обратно. Подпись в группе обновляется.
   */
  @Post('bills/:billId/adjustment/resolve')
  @HttpCode(200)
  async resolveAdjustment(@CurrentUser() auth: AuthUser, @Param('billId', ParseUUIDPipe) billId: string) {
    const result = await this.payments.resolveAdjustmentByUser(billId, auth.userId);
    if (result === 'RESOLVED') await this.refreshCaption(billId);
    return { result, message: texts(auth.language).bot[result === 'RESOLVED' ? 'adjustDone' : 'adjustNothing'] };
  }

  /** Плательщик отмечает, что участник вернул деньги (или снимает отметку). */
  @Put('bills/:billId/payments/:userId')
  async setPaymentStatus(
    @CurrentUser() auth: AuthUser,
    @Param('billId', ParseUUIDPipe) billId: string,
    @Param('userId', ParseUUIDPipe) userId: string,
    @Body(new ZodPipe(setPaymentStatusSchema)) body: SetPaymentStatusBody,
  ) {
    const result = await this.payments.setStatusByPayer(billId, auth.userId, userId, body.status as BillPaymentStatus);
    switch (result) {
      case 'BILL_NOT_FOUND':
        throw new NotFoundException(localizedError('BILL_NOT_FOUND'));
      case 'NOT_PAYER':
        throw new ForbiddenException(localizedError('ONLY_PAYER'));
      case 'NOT_PARTICIPANT':
        throw new BadRequestException(localizedError('NOT_DEBTOR'));
    }
    if (result === 'UPDATED') await this.refreshCaption(billId);
    return { result };
  }

  private async refreshCaption(billId: string): Promise<void> {
    try {
      await this.publisher.refreshCaption(billId);
    } catch (error) {
      this.logger.warn(`Подпись чека ${billId} не обновлена: ${String(error)}`);
    }
  }
}

/** Сохранённые карты: основная, затем последние использованные. */
const CARDS_QUERY = { orderBy: CARD_ORDER, take: MAX_CARDS_PER_USER };

/**
 * cards — все сохранённые карты (Mini App даёт выбрать или добавить новую);
 * card — основная (первая), для клиентов, которые знают только одну.
 */
function cardsOf(cards: Parameters<typeof toSavedCard>[0][]) {
  const list = cards.map(toSavedCard);
  return { cards: list, card: list[0] ?? null };
}

const PUBLISH_WAIT_MS = 12_000;
/** За сколько дней считаются обеды для «часто выходящих». */
const FREQUENT_DAYS = 90;
const DAY_MS = 24 * 60 * 60 * 1000;

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms).unref());
}
