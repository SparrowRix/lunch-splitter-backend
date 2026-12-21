import { Global, Module } from '@nestjs/common';
import { AdminNotifier } from './admin-notifier.service';
import { EventLog } from './event-log.service';

/** Уведомления и журнал для владельца сервиса — глобально: о сбое может сообщить любой модуль. */
@Global()
@Module({
  providers: [AdminNotifier, EventLog],
  exports: [AdminNotifier, EventLog],
})
export class AdminModule {}
