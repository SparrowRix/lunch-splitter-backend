import { Global, Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Bot } from 'grammy';
import { TELEGRAM_API, TELEGRAM_BOT } from './telegram.constants';

/** Экземпляр бота и его API — глобально, чтобы им пользовались и бот, и HTTP API. */
@Global()
@Module({
  providers: [
    {
      provide: TELEGRAM_BOT,
      inject: [ConfigService],
      useFactory: (config: ConfigService): Bot | null => {
        const token = config.get<string>('BOT_TOKEN');
        if (!token) return null;
        // По умолчанию grammY ждёт ответа 500 с; если Telegram недоступен, запросы
        // висели бы минутами. Значение больше 30 с — таймаута long polling.
        const timeoutSeconds = Number(config.get('TELEGRAM_TIMEOUT_SECONDS') ?? 40);
        return new Bot(token, { client: { timeoutSeconds } });
      },
    },
    {
      provide: TELEGRAM_API,
      inject: [TELEGRAM_BOT],
      useFactory: (bot: Bot | null) => bot?.api ?? null,
    },
  ],
  exports: [TELEGRAM_BOT, TELEGRAM_API],
})
export class TelegramCoreModule {}
