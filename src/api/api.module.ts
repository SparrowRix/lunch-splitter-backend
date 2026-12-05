import { Module } from '@nestjs/common';
import { TelegramAuthGuard } from '../auth';
import { BillsModule } from '../bills';
import { GroupsModule } from '../groups';
import { ReceiptsModule } from '../receipts';
import { TelegramModule } from '../telegram';
import { ApiController } from './api.controller';
import { CardsController } from './cards.controller';
import { ReceiptsController } from './receipts.controller';

@Module({
  imports: [BillsModule, GroupsModule, TelegramModule, ReceiptsModule],
  controllers: [ApiController, CardsController, ReceiptsController],
  providers: [TelegramAuthGuard],
})
export class ApiModule {}
