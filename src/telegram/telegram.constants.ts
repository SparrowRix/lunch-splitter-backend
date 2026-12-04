/** Экземпляр grammY Bot или null, если BOT_TOKEN не задан (тесты, локальная разработка без бота). */
export const TELEGRAM_BOT = Symbol('TELEGRAM_BOT');
/** bot.api или null — для отправки сообщений из сервисов. */
export const TELEGRAM_API = Symbol('TELEGRAM_API');
