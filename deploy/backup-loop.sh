#!/bin/sh
# Ночная резервная копия базы — служба backup в docker-compose.prod.yml.
# Раз в сутки (BACKUP_HOUR_UTC, по умолчанию 22:00 UTC = 03:00 Ташкента) пишет
# /backups/lunch-YYYY-MM-DD_HHMM.dump, хранит BACKUP_KEEP_DAYS дней и, если задан
# BACKUP_CHAT_ID, отправляет копию этому человеку в личку от имени бота: если
# сервер пропадёт, копия останется в Telegram.
# Подключение к базе — из переменных PGHOST / PGUSER / PGPASSWORD / PGDATABASE.
set -u
# Копия базы — только для владельца (в ней имена и долги): файлы 600.
umask 077

HOUR="${BACKUP_HOUR_UTC:-22}"
KEEP="${BACKUP_KEEP_DAYS:-14}"

telegram() {
  # $1 — метод Bot API, остальное — поля формы. Без токена или адресата — ничего не делает.
  [ -n "${BOT_TOKEN:-}" ] && [ -n "${BACKUP_CHAT_ID:-}" ] || return 0
  method="$1"
  shift
  curl -fsS -m 180 -o /dev/null --form-string "chat_id=$BACKUP_CHAT_ID" "$@" \
    "https://api.telegram.org/bot$BOT_TOKEN/$method"
}

backup() {
  file="/backups/lunch-$(date -u +%Y-%m-%d_%H%M).dump"
  if pg_dump -Fc -f "$file.tmp" && mv "$file.tmp" "$file"; then
    find /backups -name 'lunch-*.dump' -mtime "+$KEEP" -delete
    echo "$(date -u +%FT%TZ) копия готова: $file ($(du -h "$file" | cut -f1))"
    telegram sendDocument -F "document=@$file" -F disable_notification=true \
      --form-string "caption=Lunch Splitter: резервная копия базы" ||
      echo "$(date -u +%FT%TZ) копия не отправлена в Telegram"
  else
    rm -f "$file.tmp"
    echo "$(date -u +%FT%TZ) ОШИБКА: копия не создана"
    telegram sendMessage --form-string "text=⚠️ Lunch Splitter: ночная резервная копия базы не создана" || true
  fi
}

# «sh backup-loop.sh now» — одна копия сразу (проверка настройки).
if [ "${1:-}" = now ]; then
  backup
  exit 0
fi

echo "Резервные копии: каждый день в $HOUR:00 UTC, хранятся $KEEP дн."
while :; do
  seconds_today=$(($(date -u +%s) % 86400))
  wait=$(((HOUR * 3600 - seconds_today + 86400) % 86400))
  [ "$wait" -eq 0 ] && wait=86400
  sleep "$wait"
  backup
done
