import { Module } from '@nestjs/common';
import { TelegramAuthGuard } from '../auth';
import { BillsModule } from '../bills';
import { GroupsModule } from '../groups';
import { TelegramModule } from '../telegram';
import { ApiController } from './api.controller';

@Module({
  imports: [BillsModule, GroupsModule, TelegramModule],
  controllers: [ApiController],
  providers: [TelegramAuthGuard],
})
export class ApiModule {}
