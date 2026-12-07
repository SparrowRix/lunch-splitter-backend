import { Global, Module } from '@nestjs/common';
import { AdminNotifier } from './admin-notifier.service';

/** Уведомления владельцу сервиса — глобально: о сбое может сообщить любой модуль. */
@Global()
@Module({
  providers: [AdminNotifier],
  exports: [AdminNotifier],
})
export class AdminModule {}
