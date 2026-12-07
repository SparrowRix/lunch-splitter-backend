-- Язык сообщений бота в группе (таблица, подпись, кнопки); null — узбекский.
ALTER TABLE "groups" ADD COLUMN "language" VARCHAR(2);
