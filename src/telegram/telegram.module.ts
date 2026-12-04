import { Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Bot } from 'grammy';
import { BillsModule } from '../bills/bills.module';
import { GroupsModule } from '../groups';
import { BillPublisherService } from './bill-publisher.service';
import { TelegramBotRunner } from './telegram-bot.runner';
import { TelegramUpdateHandler } from './telegram-update.handler';
import { TELEGRAM_API, TELEGRAM_BOT } from './telegram.constants';

@Module({
  imports: [BillsModule, GroupsModule],
  providers: [
    {
      provide: TELEGRAM_BOT,
      inject: [ConfigService],
      useFactory: (config: ConfigService): Bot | null => {
        const token = config.get<string>('BOT_TOKEN');
        return token ? new Bot(token) : null;
      },
    },
    {
      provide: TELEGRAM_API,
      inject: [TELEGRAM_BOT],
      useFactory: (bot: Bot | null) => bot?.api ?? null,
    },
    BillPublisherService,
    TelegramUpdateHandler,
    TelegramBotRunner,
  ],
  exports: [BillPublisherService],
})
export class TelegramModule {}
