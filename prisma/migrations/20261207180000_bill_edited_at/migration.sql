-- Когда чек исправили в Mini App (null — не правили).
ALTER TABLE "bills" ADD COLUMN "edited_at" TIMESTAMPTZ(3);
