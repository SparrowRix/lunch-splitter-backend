import { Inject, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Api } from 'grammy';
import { TELEGRAM_API } from './telegram.constants';

/**
 * Ссылка на Mini App для группы: https://t.me/<bot>/<app>?startapp=<groupId>.
 * В группах кнопки web_app запрещены, поэтому Mini App открывается по прямой
 * ссылке (Direct Link Mini App), а группа передаётся в startapp.
 * Короткое имя приложения задаётся в @BotFather (/newapp) → MINI_APP_SHORT_NAME.
 */
@Injectable()
export class MiniAppLinkService {
  private botUsername?: string;

  constructor(
    private readonly config: ConfigService,
    @Inject(TELEGRAM_API) private readonly api: Api | null,
  ) {
    this.botUsername = config.get<string>('BOT_USERNAME') || undefined;
  }

  /** null — Mini App не настроен (нет MINI_APP_SHORT_NAME или бота). */
  async groupLink(groupId: string): Promise<string | null> {
    const shortName = this.config.get<string>('MINI_APP_SHORT_NAME');
    if (!shortName) return null;
    const username = await this.username();
    return username ? `https://t.me/${username}/${shortName}?startapp=${groupId}` : null;
  }

  /** Личный чат с ботом с параметром /start: https://t.me/<bot>?start=<payload>. */
  async startLink(payload: string): Promise<string | null> {
    const username = await this.username();
    return username ? `https://t.me/${username}?start=${payload}` : null;
  }

  private async username(): Promise<string | null> {
    if (!this.botUsername) {
      if (!this.api) return null;
      this.botUsername = (await this.api.getMe()).username;
    }
    return this.botUsername;
  }
}
