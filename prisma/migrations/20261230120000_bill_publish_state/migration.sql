-- Отправка чека в группу: QUEUED — ждёт отправки или повтора, SENDING — запрос ушёл
-- в Telegram, FAILED — не отправлен, UNKNOWN — мог дойти, но ответа нет.
-- null — отправлен (есть summary_message_id) или создан до этой колонки.
ALTER TABLE "bills" ADD COLUMN "publish_state" VARCHAR(10);
ALTER TABLE "bills" ADD COLUMN "publish_error" VARCHAR(300);
