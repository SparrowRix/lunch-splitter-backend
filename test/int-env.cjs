// setupFiles интеграционных тестов. Переменные процесса важнее .env, поэтому всё,
// что задано здесь, ConfigModule возьмёт вместо значений из файла.
'use strict';

const { testDatabaseUrl } = require('./test-database.cjs');

// Отдельная база: тесты делают TRUNCATE всех таблиц.
process.env.DATABASE_URL = testDatabaseUrl();

// Настоящий бот из .env в тестах не нужен: с BOT_POLLING=true TelegramBotRunner
// запустил бы getUpdates с рабочим токеном и отбирал бы апдейты у живого бота.
// Тесты, которым нужен свой токен (подпись initData), задают его сами.
process.env.BOT_TOKEN = '123456:TEST-int-token';
process.env.BOT_POLLING = 'false';
// Ссылки на бота и Mini App — тестовые, не из рабочего .env.
process.env.BOT_USERNAME = 'lunch_test_bot';
process.env.MINI_APP_SHORT_NAME = '';

// Настоящий вызов Claude стоит денег; тесты подменяют клиент сами.
process.env.ANTHROPIC_API_KEY = '';
process.env.GEMINI_API_KEY = '';
process.env.RECEIPT_PROVIDER = '';

// Уведомления владельцу в тестах никому не шлём.
process.env.ADMIN_CHAT_ID = '';
process.env.BACKUP_CHAT_ID = '';

// Фото чеков — во временную папку, а не в data/ проекта.
process.env.RECEIPT_IMAGES_DIR = require('node:path').join(require('node:os').tmpdir(), 'lunch-splitter-test-receipts');

// Ключ шифрования номеров карт — тестовый, не из рабочего .env.
process.env.CARD_ENCRYPTION_KEY = '7e'.repeat(32);
