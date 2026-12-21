import { Module } from '@nestjs/common';
import { APP_FILTER } from '@nestjs/core';
import { TelegramAuthGuard } from '../auth';
import { BillsModule } from '../bills';
import { GroupsModule } from '../groups';
import { LocalizedExceptionFilter } from '../i18n';
import { ReceiptsModule } from '../receipts';
import { TelegramModule } from '../telegram';
import { AdminController, OwnerGuard } from './admin.controller';
import { AdminMonitorService } from './admin-monitor.service';
import { ApiController } from './api.controller';
import { CardsController } from './cards.controller';
import { FeedbackController } from './feedback.controller';
import { ReceiptsController } from './receipts.controller';

@Module({
  imports: [BillsModule, GroupsModule, TelegramModule, ReceiptsModule],
  controllers: [ApiController, CardsController, ReceiptsController, FeedbackController, AdminController],
  // Фильтр переводит ошибки с кодом (localizedError) на язык пользователя.
  providers: [
    TelegramAuthGuard,
    OwnerGuard,
    AdminMonitorService,
    { provide: APP_FILTER, useClass: LocalizedExceptionFilter },
  ],
})
export class ApiModule {}
