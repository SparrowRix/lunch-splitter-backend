import Anthropic from '@anthropic-ai/sdk';
import { Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { ANTHROPIC_CLIENT, ReceiptRecognitionService } from './receipt-recognition.service';
import { RecognitionRateLimiter } from './recognition-rate-limiter';

@Module({
  providers: [
    {
      provide: ANTHROPIC_CLIENT,
      inject: [ConfigService],
      // Без ключа распознавание выключено: кнопка в Mini App скрыта, остальное работает.
      useFactory: (config: ConfigService): Anthropic | null => {
        const apiKey = config.get<string>('ANTHROPIC_API_KEY');
        return apiKey ? new Anthropic({ apiKey, timeout: 90_000, maxRetries: 2 }) : null;
      },
    },
    ReceiptRecognitionService,
    RecognitionRateLimiter,
  ],
  exports: [ReceiptRecognitionService, RecognitionRateLimiter],
})
export class ReceiptsModule {}
