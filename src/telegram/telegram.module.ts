import { Module } from '@nestjs/common';
import { BillsModule } from '../bills/bills.module';
import { GroupsModule } from '../groups';
import { ReceiptsModule } from '../receipts/receipts.module';
import { BillPublisherService } from './bill-publisher.service';
import { MiniAppLinkService } from './mini-app-link.service';
import { TelegramBotRunner } from './telegram-bot.runner';
import { TelegramCoreModule } from './telegram-core.module';
import { TelegramUpdateHandler } from './telegram-update.handler';

@Module({
  // ReceiptsModule — чтобы в приветствии не обещать чтение чека с фото, когда оно выключено.
  imports: [TelegramCoreModule, BillsModule, GroupsModule, ReceiptsModule],
  providers: [BillPublisherService, MiniAppLinkService, TelegramUpdateHandler, TelegramBotRunner],
  exports: [BillPublisherService, MiniAppLinkService],
})
export class TelegramModule {}
