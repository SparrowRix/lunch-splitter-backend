import { CanActivate, Controller, ExecutionContext, ForbiddenException, Get, Injectable, UseGuards } from '@nestjs/common';
import { AdminNotifier } from '../admin';
import { AuthenticatedRequest, TelegramAuthGuard } from '../auth';
import { localizedError } from '../i18n';
import { AdminMonitorService } from './admin-monitor.service';

/** «Admin panel» — только владельцу сервиса (ADMIN_CHAT_ID, иначе BACKUP_CHAT_ID). */
@Injectable()
export class OwnerGuard implements CanActivate {
  constructor(private readonly notifier: AdminNotifier) {}

  canActivate(context: ExecutionContext): boolean {
    const request = context.switchToHttp().getRequest<AuthenticatedRequest>();
    if (request.authUser && this.notifier.isOwner(request.authUser.telegramId)) return true;
    throw new ForbiddenException(localizedError('ADMIN_ONLY'));
  }
}

@Controller('api/admin')
@UseGuards(TelegramAuthGuard, OwnerGuard)
export class AdminController {
  constructor(private readonly monitor: AdminMonitorService) {}

  /** Светофор для строки «Admin panel» на главной. */
  @Get('status')
  status() {
    return this.monitor.status();
  }

  @Get('overview')
  overview() {
    return this.monitor.overview();
  }

  @Get('events')
  events() {
    return this.monitor.events();
  }
}
