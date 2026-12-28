import Anthropic from '@anthropic-ai/sdk';
import { Logger, Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { ANTHROPIC_CLIENT, ClaudeReceiptReader } from './claude-receipt-reader';
import { FallbackReceiptReader } from './fallback-receipt-reader';
import { GeminiReceiptReader } from './gemini-receipt-reader';
import { DEFAULT_GROQ_MODEL, GroqReceiptReader } from './groq-receipt-reader';
import { ReceiptImageStore } from './receipt-image.store';
import { RECEIPT_READER, ReceiptReader } from './receipt-reader';
import { ReceiptRecognitionService } from './receipt-recognition.service';
import { RecognitionRateLimiter } from './recognition-rate-limiter';

@Module({
  providers: [
    {
      provide: ANTHROPIC_CLIENT,
      inject: [ConfigService],
      useFactory: (config: ConfigService): Anthropic | null => {
        const apiKey = config.get<string>('ANTHROPIC_API_KEY');
        return apiKey ? new Anthropic({ apiKey, timeout: 90_000, maxRetries: 2 }) : null;
      },
    },
    {
      provide: RECEIPT_READER,
      inject: [ConfigService, ANTHROPIC_CLIENT],
      useFactory: (config: ConfigService, claude: Anthropic | null) => chooseReader(config, claude),
    },
    ReceiptRecognitionService,
    RecognitionRateLimiter,
    ReceiptImageStore,
  ],
  exports: [ReceiptRecognitionService, RecognitionRateLimiter, ReceiptImageStore],
})
export class ReceiptsModule {}

/**
 * Кто читает чеки. RECEIPT_PROVIDER=anthropic|gemini|groq выбирает явно; пусто —
 * Claude, если есть его ключ, иначе Gemini, иначе Groq. С GROQ_API_KEY Groq ещё и
 * запасной у выбранного. Без ключей распознавание выключено: кнопка в Mini App
 * скрыта, остальное работает.
 */
export function chooseReader(config: ConfigService, claude: Anthropic | null): ReceiptReader | null {
  const provider = (config.get<string>('RECEIPT_PROVIDER') ?? '').trim().toLowerCase();
  const geminiKey = config.get<string>('GEMINI_API_KEY');
  const claudeReader = claude
    ? new ClaudeReceiptReader(claude, config.get<string>('RECEIPT_MODEL') || 'claude-opus-5-5')
    : null;
  // Основная — Flash Lite: на бесплатном тарифе отвечает за 3–6 с и даёт ~500
  // запросов в сутки. Flash — запасная: если Lite недоступна или долго молчит.
  // GEMINI_FALLBACK_MODEL= (пусто) отключает запасную.
  const geminiModels = [
    config.get<string>('GEMINI_MODEL') || 'gemini-3.5-flash-lite',
    config.get<string>('GEMINI_FALLBACK_MODEL') ?? 'gemini-3.5-flash',
  ];
  const geminiReader = geminiKey
    ? new GeminiReceiptReader(geminiKey, geminiModels, { thinkingLevel: config.get<string>('GEMINI_THINKING_LEVEL') })
    : null;

  const groqKey = config.get<string>('GROQ_API_KEY');
  const groqReader = groqKey ? new GroqReceiptReader(groqKey, config.get<string>('GROQ_MODEL') || DEFAULT_GROQ_MODEL) : null;

  let reader: ReceiptReader | null;
  if (provider === 'anthropic' || provider === 'claude') reader = claudeReader;
  else if (provider === 'gemini') reader = geminiReader;
  else if (provider === 'groq') reader = groqReader;
  else reader = claudeReader ?? geminiReader ?? groqReader;
  // Groq — запасной у другого провайдера: когда тот перегружен или кончился лимит.
  if (reader && groqReader && reader !== groqReader) reader = new FallbackReceiptReader([reader, groqReader]);

  const logger = new Logger('ReceiptsModule');
  if (reader) logger.log(`Чеки читает ${reader.label}`);
  else if (provider) logger.warn(`RECEIPT_PROVIDER=${provider}, но ключа для него нет — распознавание чеков выключено`);
  return reader;
}
