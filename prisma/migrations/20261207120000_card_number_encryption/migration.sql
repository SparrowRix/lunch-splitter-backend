-- Номера карт хранятся зашифрованными (enc:v1:…), поэтому колонки шире, а
-- уникальность «у человека нет двух одинаковых карт» держит HMAC номера.
-- Существующие номера шифрует приложение при запуске (CardEncryptionService):
-- ключ CARD_ENCRYPTION_KEY есть только у него, в SQL его нет.

-- AlterTable
ALTER TABLE "bills" ALTER COLUMN "payer_card_number" SET DATA TYPE VARCHAR(255);

-- AlterTable
ALTER TABLE "user_cards" ADD COLUMN "number_hash" VARCHAR(64),
ALTER COLUMN "number" SET DATA TYPE VARCHAR(255);

-- DropIndex
DROP INDEX "user_cards_user_id_number_key";

-- CreateIndex
CREATE UNIQUE INDEX "user_cards_user_id_number_hash_key" ON "user_cards"("user_id", "number_hash");
