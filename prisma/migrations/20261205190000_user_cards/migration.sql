-- Несколько карт на человека: users.default_card_* → таблица user_cards.

-- CreateTable
CREATE TABLE "user_cards" (
    "id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "number" VARCHAR(19) NOT NULL,
    "holder" VARCHAR(255),
    "bank" VARCHAR(100),
    "last_used_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "user_cards_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "user_cards_user_id_last_used_at_idx" ON "user_cards"("user_id", "last_used_at");

-- CreateIndex
CREATE UNIQUE INDEX "user_cards_user_id_number_key" ON "user_cards"("user_id", "number");

-- AddForeignKey
ALTER TABLE "user_cards" ADD CONSTRAINT "user_cards_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Переносим данные: карты из прошлых чеков (каждая — с датой последнего чека)...
INSERT INTO "user_cards" ("id", "user_id", "number", "holder", "bank", "last_used_at", "created_at")
SELECT DISTINCT ON (b."payer_id", b."payer_card_number")
       gen_random_uuid(), b."payer_id", b."payer_card_number", b."payer_card_holder", b."payer_card_bank",
       b."created_at", b."created_at"
FROM "bills" b
WHERE b."payer_card_number" IS NOT NULL
ORDER BY b."payer_id", b."payer_card_number", b."created_at" DESC;

-- ...и карта по умолчанию: она была последней сохранённой, поэтому идёт первой.
INSERT INTO "user_cards" ("id", "user_id", "number", "holder", "bank", "last_used_at")
SELECT gen_random_uuid(), u."id", u."default_card_number", u."default_card_holder", u."default_card_bank", CURRENT_TIMESTAMP
FROM "users" u
WHERE u."default_card_number" IS NOT NULL
ON CONFLICT ("user_id", "number") DO UPDATE
SET "holder" = EXCLUDED."holder", "bank" = EXCLUDED."bank", "last_used_at" = EXCLUDED."last_used_at";

-- AlterTable
ALTER TABLE "users" DROP COLUMN "default_card_bank",
DROP COLUMN "default_card_holder",
DROP COLUMN "default_card_number";
