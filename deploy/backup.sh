#!/bin/sh
# Резервная копия базы: deploy/backups/lunch-YYYY-MM-DD_HHMM.dump, хранятся 14 дней.
# Запускать из любой папки; для cron:  0 3 * * * /opt/lunch-splitter/lunch-splitter-backend/deploy/backup.sh
set -eu
# Копия базы — только для владельца (в ней имена и долги): файлы 600.
umask 077
cd "$(dirname "$0")"
mkdir -p backups
file="backups/lunch-$(date +%Y-%m-%d_%H%M).dump"
docker compose -f docker-compose.prod.yml exec -T postgres pg_dump -U lunch -d lunch_splitter -Fc > "$file.tmp"
mv "$file.tmp" "$file"
find backups -name 'lunch-*.dump' -mtime +14 -delete
echo "Готово: $file"
