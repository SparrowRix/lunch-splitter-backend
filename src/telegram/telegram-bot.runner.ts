import { Inject, Injectable, Logger, OnApplicationBootstrap, OnModuleDestroy } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Bot, InlineKeyboard } from 'grammy';
import { syncMenuButton } from './menu-button';
import { TelegramUpdateHandler } from './telegram-update.handler';
import { TELEGRAM_BOT } from './telegram.constants';

/** Подключает обработчики к grammY и запускает long polling. */
@Injectable()
export class TelegramBotRunner implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly logger = new Logger(TelegramBotRunner.name);

  constructor(
    @Inject(TELEGRAM_BOT) private readonly bot: Bot | null,
    private readonly handler: TelegramUpdateHandler,
    private readonly config: ConfigService,
  ) {}

  onApplicationBootstrap(): void {
    if (!this.bot) {
      this.logger.warn('BOT_TOKEN не задан — бот не запущен');
      return;
    }
    const bot = this.bot;

    bot.command('start', async (ctx) => {
      if (ctx.chat.type !== 'private') return;
      // ctx.match — параметр из t.me/<bot>?start=…, например my_<billId> от «Mening summam».
      const reply = await this.handler.onPrivateStart(ctx.message!, ctx.match);
      if (reply) await ctx.reply(reply);
    });
    bot.command('obeti', async (ctx) => {
      await this.handler.onGroupMessage(ctx.message!);
      const reply = await this.handler.onObetiCommand(ctx.message!);
      if (reply) await ctx.reply(reply, { message_thread_id: ctx.message?.message_thread_id });
    });
    bot.command('app', async (ctx) => {
      await this.handler.onGroupMessage(ctx.message!);
      const reply = await this.handler.onAppCommand(ctx.message!);
      if (!reply) return;
      await ctx.reply(reply.text, {
        message_thread_id: ctx.message?.message_thread_id,
        reply_markup: reply.url ? new InlineKeyboard().url(reply.button ?? '📱 Ilova', reply.url) : undefined,
      });
    });
    bot.on('message', (ctx) => this.handler.onGroupMessage(ctx.message));
    bot.on('my_chat_member', (ctx) => this.handler.onMyChatMember(ctx.myChatMember));
    bot.on('chat_member', (ctx) => this.handler.onChatMember(ctx.chatMember));
    bot.on('callback_query:data', async (ctx) => {
      const answer = await this.handler.onCallbackQuery(ctx.callbackQuery);
      await ctx.answerCallbackQuery(
        answer ? { text: answer.text, show_alert: answer.showAlert, url: answer.url } : undefined,
      );
    });
    bot.catch((error) => this.logger.error(`Ошибка обработки апдейта: ${String(error.error)}`, error.stack));

    if (this.config.get<string>('BOT_POLLING') === 'false') return;
    const domain = this.config.get<string>('DOMAIN');
    if (domain) {
      void syncMenuButton(bot.api, domain)
        .then((changed) => changed && this.logger.log(`Кнопка меню бота → https://${domain}/`))
        .catch((error) => this.logger.warn(`Не удалось обновить кнопку меню: ${String(error)}`));
    }
    void bot
      .start({
        allowed_updates: ['message', 'callback_query', 'my_chat_member', 'chat_member'],
        onStart: (me) => this.logger.log(`Бот @${me.username} запущен`),
      })
      .catch((error) => this.logger.error(`Бот остановился с ошибкой: ${String(error)}`));
  }

  async onModuleDestroy(): Promise<void> {
    if (this.bot?.isRunning()) await this.bot.stop();
  }
}
