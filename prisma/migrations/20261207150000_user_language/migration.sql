-- Язык интерфейса, выбранный человеком в Mini App (uz | ru | en); NULL — по языку Telegram.

-- AlterTable
ALTER TABLE "users" ADD COLUMN "language" VARCHAR(2);
