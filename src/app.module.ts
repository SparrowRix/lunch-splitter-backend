import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { AdminModule } from './admin';
import { ApiModule } from './api';
import { BillsModule } from './bills';
import { GroupsModule } from './groups';
import { PrismaModule } from './prisma';
import { TelegramCoreModule, TelegramModule } from './telegram';

@Module({
  imports: [
    ConfigModule.forRoot({ isGlobal: true }),
    PrismaModule,
    TelegramCoreModule,
    AdminModule,
    BillsModule,
    GroupsModule,
    TelegramModule,
    ApiModule,
  ],
})
export class AppModule {}
