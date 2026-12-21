import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpException,
  HttpStatus,
  Logger,
  NotFoundException,
  Param,
  ParseUUIDPipe,
  Post,
  ServiceUnavailableException,
  StreamableFile,
  UnprocessableEntityException,
  UseGuards,
} from '@nestjs/common';
import { z } from 'zod';
import { AdminNotifier, EventLog } from '../admin';
import { AuthUser, CurrentUser, TelegramAuthGuard } from '../auth';
import { GroupAccessService } from '../groups';
import { localizedError } from '../i18n';
import { PrismaService } from '../prisma';
import {
  ReceiptImageStore,
  ReceiptRecognitionError,
  ReceiptRecognitionService,
  RecognitionRateLimiter,
} from '../receipts';
import { ZodPipe } from './schemas';

/** Фото до сжатия в Mini App может быть больше, но Claude принимает изображение до 5 МБ (Gemini — больше). */
const MAX_IMAGE_BYTES = 5 * 1024 * 1024;

const recognizeSchema = z.object({
  mediaType: z.enum(['image/jpeg', 'image/png', 'image/webp']),
  /** base64 без префикса data:…; Mini App сам уменьшает фото перед отправкой. */
  image: z.string().min(16).max(Math.ceil((MAX_IMAGE_BYTES * 4) / 3) + 4).regex(/^[A-Za-z0-9+/]+={0,2}$/),
});
type RecognizeBody = z.infer<typeof recognizeSchema>;

@Controller('api')
@UseGuards(TelegramAuthGuard)
export class ReceiptsController {
  private readonly logger = new Logger(ReceiptsController.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly access: GroupAccessService,
    private readonly recognition: ReceiptRecognitionService,
    private readonly limiter: RecognitionRateLimiter,
    private readonly images: ReceiptImageStore,
    private readonly notifier: AdminNotifier,
    private readonly events: EventLog,
  ) {}

  /**
   * Распознать фото чека и вернуть позиции для формы. Чек не создаётся:
   * пользователь проверяет результат и сам подтверждает его. Само фото
   * сохраняется (imageId) — Mini App прикрепит его к чеку при создании.
   */
  @Post('groups/:groupId/receipts/recognize')
  @HttpCode(200)
  async recognize(
    @CurrentUser() auth: AuthUser,
    @Param('groupId') groupId: string,
    @Body(new ZodPipe(recognizeSchema)) body: RecognizeBody,
  ) {
    await this.access.assertMember(groupId, auth);
    if (!this.recognition.enabled) throw new ServiceUnavailableException(localizedError('RECOGNITION_OFF'));
    if (!this.limiter.tryAcquire(auth.userId)) {
      void this.events.record('INFO', 'recognition', 'limit', { outcome: 'limit' });
      throw new HttpException(localizedError('RECOGNITION_RATE_LIMIT'), HttpStatus.TOO_MANY_REQUESTS);
    }

    const image = Buffer.from(body.image, 'base64');
    if (image.length > MAX_IMAGE_BYTES) throw new UnprocessableEntityException(localizedError('IMAGE_TOO_LARGE'));

    // Итог и время распознавания — для «Admin panel» (ok / error / unavailable).
    const started = Date.now();
    const outcome = (result: 'ok' | 'error' | 'unavailable', items?: number) =>
      void this.events.record('INFO', 'recognition', result, { outcome: result, ms: Date.now() - started, ...(items === undefined ? {} : { items }) });
    try {
      const recognized = await this.recognition.recognize(image, body.mediaType, auth.language);
      outcome('ok', recognized.items.length);
      // Снимок сохраняется, чтобы показать его в деталях чека; не вышло — чек читается и без него.
      const imageId = await this.images.save(auth.userId, image, body.mediaType).catch((error: unknown) => {
        this.logger.warn(`Фото чека не сохранено: ${String(error)}`);
        return null;
      });
      return { ...recognized, imageId };
    } catch (error) {
      outcome(error instanceof ReceiptRecognitionError && error.reason === 'unavailable' ? 'unavailable' : 'error');
      if (error instanceof ReceiptRecognitionError) {
        const errorBody = error.code ? localizedError(error.code) : error.message;
        if (error.reason === 'unavailable') {
          // Кончился лимит, неверный ключ, сервис лежит — владельцу стоит знать.
          void this.notifier.notify(
            `recognition:${error.code ?? 'unavailable'}`,
            `Распознавание чеков недоступно${error.code ? ` (${error.code})` : ''}:\n${error.message}`,
          );
          throw new ServiceUnavailableException(errorBody);
        }
        throw new UnprocessableEntityException(errorBody);
      }
      throw error;
    }
  }

  /** Фото чека для «Chek tafsiloti» — только участникам группы, где чек создан. */
  @Get('bills/:billId/receipt-image')
  async receiptImage(@CurrentUser() auth: AuthUser, @Param('billId', ParseUUIDPipe) billId: string): Promise<StreamableFile> {
    const bill = await this.prisma.bill.findUnique({
      where: { id: billId },
      select: { groupId: true, receiptImageUrl: true },
    });
    if (!bill) throw new NotFoundException(localizedError('BILL_NOT_FOUND'));
    await this.access.assertMember(bill.groupId, auth);
    const image = bill.receiptImageUrl ? await this.images.read(bill.receiptImageUrl) : null;
    if (!image) throw new NotFoundException(localizedError('RECEIPT_IMAGE_GONE'));
    return new StreamableFile(image.data, { type: image.mediaType });
  }
}
