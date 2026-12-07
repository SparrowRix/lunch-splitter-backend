import { CanActivate, ExecutionContext, Injectable, ServiceUnavailableException, UnauthorizedException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { GroupsService } from '../groups';
import { resolveLang } from '../i18n';
import { AuthenticatedRequest } from './current-user';
import { InitDataError, validateInitData } from './init-data';

/**
 * Авторизация Mini App: заголовок `Authorization: tma <initData>`. Подпись
 * проверяется токеном бота; пользователь создаётся/обновляется в БД.
 */
@Injectable()
export class TelegramAuthGuard implements CanActivate {
  private readonly maxAgeSeconds: number;

  constructor(
    private readonly config: ConfigService,
    private readonly groups: GroupsService,
  ) {
    this.maxAgeSeconds = Number(config.get('INIT_DATA_MAX_AGE_SECONDS') ?? 24 * 60 * 60);
  }

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest<AuthenticatedRequest>();
    const header = request.headers.authorization;
    const match = typeof header === 'string' ? header.match(/^tma (.+)$/) : null;
    if (!match) throw new UnauthorizedException('Откройте приложение из Telegram');

    const botToken = this.config.get<string>('BOT_TOKEN');
    if (!botToken) throw new ServiceUnavailableException('BOT_TOKEN не задан');

    try {
      const data = validateInitData(match[1], botToken, this.maxAgeSeconds);
      if (data.user.is_bot) throw new InitDataError('Боты не могут пользоваться приложением');
      const user = await this.groups.upsertUser(data.user);
      request.authUser = {
        userId: user.id,
        telegramId: data.user.id,
        language: resolveLang(user.language, data.user.language_code),
        startParam: data.startParam,
      };
      return true;
    } catch (error) {
      if (error instanceof InitDataError) throw new UnauthorizedException(error.message);
      throw error;
    }
  }
}
