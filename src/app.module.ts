import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { BillsModule } from './bills';
import { GroupsModule } from './groups';
import { PrismaModule } from './prisma';
import { TelegramModule } from './telegram';

@Module({
  imports: [ConfigModule.forRoot({ isGlobal: true }), PrismaModule, BillsModule, GroupsModule, TelegramModule],
})
export class AppModule {}
