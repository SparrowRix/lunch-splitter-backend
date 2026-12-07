-- Разница после правки уже оплаченного чека: сколько доплатить (> 0) или вернуть (< 0).
ALTER TABLE "bill_payments" ADD COLUMN "adjustment" INTEGER;
