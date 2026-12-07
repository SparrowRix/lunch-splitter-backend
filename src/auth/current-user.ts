import { createParamDecorator, ExecutionContext } from '@nestjs/common';
import { Lang } from '../i18n';

export interface AuthUser {
  userId: string;
  telegramId: number;
  /** Язык человека: выбранный в Mini App, иначе язык Telegram, иначе узбекский. */
  language: Lang;
  /** startapp из ссылки на Mini App (id группы), если приложение открыто из группы. */
  startParam?: string;
}

export interface AuthenticatedRequest {
  headers: Record<string, string | string[] | undefined>;
  authUser?: AuthUser;
}

/** Пользователь, проверенный TelegramAuthGuard. */
export const CurrentUser = createParamDecorator((_: unknown, ctx: ExecutionContext): AuthUser => {
  const request = ctx.switchToHttp().getRequest<AuthenticatedRequest>();
  return request.authUser!;
});
