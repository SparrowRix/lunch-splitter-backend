# Деплой на бесплатный сервер Oracle Cloud

На сервере работают три контейнера:

- `postgres` — база данных;
- `app` — backend, бот и Mini App (собран из `lunch-splitter-frontend`);
- `caddy` — HTTPS, сертификат получает и продлевает сам.

Нужны бесплатный сервер Oracle Cloud «Always Free» и бесплатный адрес DuckDNS.
Платить ни за что не нужно.

Шаги 1–3 делаются в браузере, остальные — по SSH на сервере.

---

## 1. Сервер в Oracle Cloud

1. Зарегистрируйтесь на <https://www.oracle.com/cloud/free/>. Банковская карта нужна
   только для проверки: деньги на «Always Free» не списываются. Домашний регион
   выбирается один раз; лучше ближайший, где есть свободные ARM-машины
   (например, Frankfurt или Stockholm).
2. **Compute → Instances → Create instance**:
   - **Image**: Canonical Ubuntu 24.04.
   - **Shape**: Ampere, `VM.Standard.A1.Flex`, 2 OCPU и 12 GB памяти (в рамках бесплатного лимита).
   - **Networking**: оставьте «Assign a public IPv4 address».
   - **SSH keys**: «Generate a key pair for me». Скачайте приватный ключ:
     без него на сервер не зайти.
   - Если пишет **Out of capacity**, выберите другой Availability Domain или
     повторите позже.
3. Откройте порты 80 и 443. Это делается в двух местах:
   - **В Oracle Cloud.** Откройте машину → её подсеть (Subnet) → Security List →
     **Add Ingress Rules**. Source `0.0.0.0/0`, протокол TCP, порт `80`.
     Ещё одно такое же правило для порта `443`.
   - **На самой машине.** Это шаг 4.
4. Запишите **Public IP** машины.

> Oracle может забрать простаивающую бесплатную машину. Наш бот почти не нагружает
> процессор, поэтому лучше перевести аккаунт на **Pay As You Go** (Billing → Upgrade).
> Бесплатные ресурсы останутся бесплатными, а простаивающие машины забирать
> перестанут. Для спокойствия поставьте бюджет-уведомление на $1 (Billing → Budgets).

## 2. Адрес DuckDNS

1. Войдите на <https://www.duckdns.org> (через Google или GitHub).
2. Создайте поддомен, например `lunchbot`. Получится `lunchbot.duckdns.org`.
3. В поле **current ip** впишите Public IP сервера → **update ip**.

## 3. Подключение к серверу

В PowerShell на вашем ПК (путь к ключу — ваш):

```powershell
ssh -i C:\Users\user\Downloads\ssh-key.key ubuntu@<PUBLIC_IP>
```

Если ssh ругается на права ключа («UNPROTECTED PRIVATE KEY FILE»), ограничьте доступ к файлу:

```powershell
icacls C:\Users\user\Downloads\ssh-key.key /inheritance:r /grant:r "$($env:USERNAME):(R)"
```

## 4. Подготовка сервера (один раз)

```bash
# Порты 80/443 в файрволе Ubuntu от Oracle (по умолчанию открыт только SSH)
sudo iptables -I INPUT 6 -m state --state NEW -p tcp --dport 80 -j ACCEPT
sudo iptables -I INPUT 6 -m state --state NEW -p tcp --dport 443 -j ACCEPT
sudo iptables -I INPUT 6 -m state --state NEW -p udp --dport 443 -j ACCEPT
sudo netfilter-persistent save

# Docker (официальный скрипт установки Docker)
curl -fsSL https://get.docker.com | sudo sh
sudo usermod -aG docker ubuntu
exit   # и зайти по ssh заново, чтобы группа docker применилась
```

## 5. Код

Оба репозитория должны лежать рядом в одной папке:

```bash
sudo mkdir -p /opt/lunch-splitter && sudo chown ubuntu: /opt/lunch-splitter
cd /opt/lunch-splitter
git clone https://github.com/SparrowRix/lunch-splitter-backend.git
git clone https://github.com/SparrowRix/lunch-splitter-frontend.git
```

Если репозитории приватные, `git clone` попросит логин и пароль. В качестве пароля
нужен GitHub-токен с доступом на чтение (GitHub → Settings → Developer settings →
Fine-grained tokens), а не пароль от аккаунта.

## 6. Настройки

```bash
cd /opt/lunch-splitter/lunch-splitter-backend/deploy
cp .env.prod.example .env
openssl rand -hex 24     # это значение — в POSTGRES_PASSWORD
openssl rand -hex 32     # а это — в CARD_ENCRYPTION_KEY
nano .env
```

Заполните в `.env`:

- `DOMAIN` — например `lunchbot.duckdns.org`, без `https://`;
- `POSTGRES_PASSWORD` — значение из `openssl rand -hex 24`;
- `CARD_ENCRYPTION_KEY` — значение из `openssl rand -hex 32`. Этим ключом зашифрованы
  номера карт в базе. Сохраните его копию у себя (не на сервере и не рядом с
  бэкапами): без ключа карты из базы и из бэкапа не восстановить, а менять его нельзя;
- `BOT_TOKEN`;
- `BOT_USERNAME` — `MySuperTelegram_bot`;
- `MINI_APP_SHORT_NAME` — `ls_app`;
- при желании `ANTHROPIC_API_KEY`.

Сохранить в nano: Ctrl+O, Enter. Выйти: Ctrl+X.

## 7. Перенос данных с ПК (если нужны текущие чеки и карты)

**На ПК** в PowerShell. Дамп сохраняется внутри контейнера и копируется оттуда:
перенаправление `>` в PowerShell портит двоичные файлы.

```powershell
docker exec lunch-splitter-postgres pg_dump -U lunch -d lunch_splitter -Fc -f /tmp/lunch.dump
docker cp lunch-splitter-postgres:/tmp/lunch.dump .\lunch.dump
scp -i C:\Users\user\Downloads\ssh-key.key .\lunch.dump ubuntu@<PUBLIC_IP>:/opt/lunch-splitter/
```

**На сервере.** Сначала запускается только база, в неё загружается дамп:

```bash
cd /opt/lunch-splitter/lunch-splitter-backend/deploy
docker compose -f docker-compose.prod.yml up -d postgres
docker compose -f docker-compose.prod.yml cp ../../lunch.dump postgres:/tmp/lunch.dump
docker compose -f docker-compose.prod.yml exec postgres pg_restore -U lunch -d lunch_splitter --no-owner /tmp/lunch.dump
```

Если начинаете с пустой базы, пропустите этот шаг: таблицы создадутся сами.

## 8. Запуск

> **Сначала остановите бота на ПК** (`pnpm start:dev` и cloudflared). Два бота с
> одним токеном мешают друг другу: Telegram отвечает `409 Conflict`.

```bash
cd /opt/lunch-splitter/lunch-splitter-backend/deploy
docker compose -f docker-compose.prod.yml up -d --build
docker compose -f docker-compose.prod.yml logs -f app   # выход — Ctrl+C
```

В логах должны появиться `Применены миграции: …` (или `Новых миграций нет.`) и
`Бот @MySuperTelegram_bot запущен`. Первая сборка на сервере идёт несколько минут.

Проверка: откройте `https://<DOMAIN>/` в браузере. Должна открыться страница
Mini App с текстом «откройте из Telegram». Если сертификата нет, смотрите
`logs caddy`: обычно не открыт порт 80/443 или DuckDNS указывает на другой IP.

## 9. Новый адрес Mini App в Telegram

В @BotFather: `/myapps` → `ls_app` → **Edit Web App URL** → `https://<DOMAIN>/`.

Если у бота настроена кнопка меню, поменяйте и её: `/mybots` → бот → **Bot Settings** →
**Menu Button**.

## 10. Резервные копии базы

Копию делает служба `backup` из `docker-compose.prod.yml` — сама, каждую ночь в
22:00 UTC (03:00 Ташкента; `BACKUP_HOUR_UTC`). Файлы `lunch-ГГГГ-ММ-ДД_ЧЧММ.dump` лежат
в `deploy/backups/` и хранятся 14 дней (`BACKUP_KEEP_DAYS`). cron не нужен.

**Копия вне сервера.** Если сервер пропадёт, копии на нём пропадут вместе с ним.
Впишите в `deploy/.env` свой Telegram id (его показывает, например, @userinfobot):

```
BACKUP_CHAT_ID=123456789
```

и перезапустите службу: `docker compose -f docker-compose.prod.yml up -d backup`. Бот
будет каждую ночь присылать файл копии вам в личку (вы должны были хоть раз написать
боту). Номера карт в копии зашифрованы — без `CARD_ENCRYPTION_KEY` их не прочитать,
поэтому ключ храните отдельно.

```bash
cd /opt/lunch-splitter/lunch-splitter-backend/deploy
docker compose -f docker-compose.prod.yml logs backup                         # когда была последняя копия
docker compose -f docker-compose.prod.yml exec backup sh /backup-loop.sh now  # сделать копию сейчас
./backup.sh                                                                   # то же без службы (перед обновлением)
```

Восстановить базу из копии (приложение на это время остановить):

```bash
docker compose -f docker-compose.prod.yml stop app
docker compose -f docker-compose.prod.yml exec -T postgres \
  pg_restore -U lunch -d lunch_splitter --clean --if-exists < backups/lunch-2026-12-07_2200.dump
docker compose -f docker-compose.prod.yml start app
```

## Безопасность сервера

- SSH только по ключу; root — без пароля (`PermitRootLogin prohibit-password`),
  `PasswordAuthentication no`. Ужесточение — в `/etc/ssh/sshd_config.d/00-hardening.conf`
  (`X11Forwarding no`, `MaxAuthTries 3`); после правки — `sshd -t && systemctl reload ssh`.
- Файрвол ufw: открыты только 22, 80, 443 (tcp и udp для HTTP/3); fail2ban — jail `sshd`.
- Обновления безопасности ставит `unattended-upgrades`; остальные — вручную, с перезагрузкой.
- Копии базы — `deploy/backups/`, файлы 600 (`umask 077` в скриптах). Папка `750 root:1000`:
  контейнер app (пользователь node, uid 1000) видит только имена, даты и размеры копий —
  для «Admin panel», — а сами файлы прочитать не может.
- Заголовки безопасности (HSTS, nosniff, `frame-ancestors` для Telegram Web) — в `Caddyfile`.

## Обновление после новых коммитов

```bash
cd /opt/lunch-splitter
git -C lunch-splitter-backend pull
git -C lunch-splitter-frontend pull
cd lunch-splitter-backend/deploy
docker compose -f docker-compose.prod.yml up -d --build
docker image prune -f
```

Миграции базы применяются сами при запуске контейнера.

## Полезные команды

```bash
docker compose -f docker-compose.prod.yml ps              # что запущено
docker compose -f docker-compose.prod.yml logs --tail 100 app
docker compose -f docker-compose.prod.yml restart app
docker compose -f docker-compose.prod.yml exec postgres psql -U lunch lunch_splitter
```

Контейнеры запускаются сами после перезагрузки сервера (`restart: unless-stopped`).
