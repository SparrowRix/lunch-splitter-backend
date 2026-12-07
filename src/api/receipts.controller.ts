import {
  Body,
  Controller,
  HttpCode,
  HttpException,
  HttpStatus,
  Param,
  Post,
  ServiceUnavailableException,
  UnprocessableEntityException,
  UseGuards,
} from '@nestjs/common';
import { z } from 'zod';
import { AuthUser, CurrentUser, TelegramAuthGuard } from '../auth';
import { GroupAccessService } from '../groups';
import { localizedError } from '../i18n';
import { ReceiptRecognitionError, ReceiptRecognitionService, RecognitionRateLimiter } from '../receipts';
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
  constructor(
    private readonly access: GroupAccessService,
    private readonly recognition: ReceiptRecognitionService,
    private readonly limiter: RecognitionRateLimiter,
  ) {}

  /**
   * Распознать фото чека и вернуть позиции для формы. Ничего не сохраняет:
   * пользователь проверяет результат и сам подтверждает чек.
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
      throw new HttpException(localizedError('RECOGNITION_RATE_LIMIT'), HttpStatus.TOO_MANY_REQUESTS);
    }

    const image = Buffer.from(body.image, 'base64');
    if (image.length > MAX_IMAGE_BYTES) throw new UnprocessableEntityException(localizedError('IMAGE_TOO_LARGE'));

    try {
      return await this.recognition.recognize(image, body.mediaType, auth.language);
    } catch (error) {
      if (error instanceof ReceiptRecognitionError) {
        const errorBody = error.code ? localizedError(error.code) : error.message;
        if (error.reason === 'unavailable') throw new ServiceUnavailableException(errorBody);
        throw new UnprocessableEntityException(errorBody);
      }
      throw error;
    }
  }
}
