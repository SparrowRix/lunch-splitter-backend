import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { BillsModule } from './bills';
import { PrismaModule } from './prisma';

@Module({
  imports: [ConfigModule.forRoot({ isGlobal: true }), PrismaModule, BillsModule],
})
export class AppModule {}
