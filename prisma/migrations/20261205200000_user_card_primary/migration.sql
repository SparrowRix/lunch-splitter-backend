-- Основная карта человека (не больше одной; следит CardsService).
-- AlterTable
ALTER TABLE "user_cards" ADD COLUMN     "is_primary" BOOLEAN NOT NULL DEFAULT false;


-- Самая свежая карта каждого человека становится основной.
UPDATE "user_cards" c SET "is_primary" = true
FROM (
  SELECT DISTINCT ON ("user_id") "id" FROM "user_cards" ORDER BY "user_id", "last_used_at" DESC
) latest
WHERE c."id" = latest."id";
