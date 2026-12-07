# Lunch Splitter — backend

Telegram-бот и API для Mini App, которые делят счёт за обед между коллегами
(ТЗ: [docs/Telegram Lunch Splitter Prompt.md](docs/Telegram%20Lunch%20Splitter%20Prompt.md)).
Интерфейс Mini App — в репозитории
[lunch-splitter-frontend](https://github.com/SparrowRix/lunch-splitter-frontend).

NestJS 11 (Fastify) · PostgreSQL (Prisma 7) · grammY · @napi-rs/canvas · Claude API.

## Что умеет

- **Расчёт долей** (`src/bills/domain/split-calculator.ts`): позиции делятся между
  едоками по весам, сервисный сбор — пропорционально блюдам, суммы целые и
  сходятся с «Итого к оплате» до сума (метод наибольших остатков).
- **Бот** (`src/telegram/`): запоминает группу, участников и тему «Obeti»,
  присылает туда PNG-таблицу чека с кнопкой **To‘ladim**; каждый подтверждает
  свою оплату сам, подпись под фото показывает, кто ещё должен. `/app` — ссылка на
  Mini App, `/obeti` — назначить тему вручную.
- **API для Mini App** (`src/api/`, под `/api`): авторизация по подписи
  `initData` (`Authorization: tma …`), доступ к группе — только участникам.
  Участники, создание чека (идемпотентно, `clientRequestId`), долги «кому я должен»
  и «кто должен мне», отметки оплаты, последние чеки группы, детали чека и
  статистика (неделя / месяц / год).
- **Три языка** (`src/i18n/`): узбекский (основной), русский, английский. Личные
  сообщения бота и ответы API — на языке человека (выбор в Mini App, иначе язык его
  Telegram); таблица и подпись в группе — на узбекском.
- **Распознавание фото чека** (`src/receipts/`): Claude (`claude-opus-5-5`, vision +
  structured outputs) возвращает позиции, цены, процент и итог для формы.
  Или Google Gemini (есть бесплатный тариф). Включается ключом `ANTHROPIC_API_KEY`
  или `GEMINI_API_KEY`, выбор — `RECEIPT_PROVIDER`.

## Запуск

```powershell
docker compose up -d            # PostgreSQL на 127.0.0.1:5433
pnpm install
copy .env.example .env          # и заполнить нужное
pnpm prisma:deploy              # миграции
pnpm test                       # unit-тесты
pnpm test:int                   # интеграционные тесты в отдельной базе <имя>_test (Telegram и Claude — фейковые)
pnpm start:dev                  # API + бот (long polling) на :3000
```

## Настройки (`.env`)

| Переменная | Зачем |
| --- | --- |
| `DATABASE_URL` | PostgreSQL |
| `CARD_ENCRYPTION_KEY` | ключ шифрования номеров карт в базе (`openssl rand -hex 32`); обязателен, менять нельзя |
| `BOT_TOKEN` | токен бота от @BotFather; пусто — бот выключен |
| `BOT_POLLING` | `false` — не запускать long polling |
| `OBETI_TOPIC_NAME` | тема для чеков в группе (по умолчанию `Obeti`) |
| `MINI_APP_SHORT_NAME`, `BOT_USERNAME` | ссылка `t.me/<bot>/<app>?startapp=<groupId>` и кнопка «📱 Ilova» |
| `CORS_ORIGINS` | адреса фронтенда через запятую, если он на своём домене |
| `WEBAPP_DIST` | путь к `dist` собранного фронтенда — раздавать его с этого же адреса |
| `RECEIPT_PROVIDER`, `ANTHROPIC_API_KEY`, `RECEIPT_MODEL`, `GEMINI_API_KEY`, `GEMINI_MODEL`, `GEMINI_FALLBACK_MODEL`, `GEMINI_THINKING_LEVEL`, `RECEIPT_RECOGNITION_PER_HOUR` | распознавание чеков |
| `INIT_DATA_MAX_AGE_SECONDS`, `TELEGRAM_TIMEOUT_SECONDS` | сроки и таймауты |

## Настройка бота

1. Создать бота у @BotFather, токен — в `BOT_TOKEN`.
2. `/setprivacy` → **Disable**, иначе бот не видит обычные сообщения группы.
3. Добавить бота в группу **администратором** — тогда приходят вступления и выходы.
4. Тема «Obeti» находится сама (создание, переименование, первое сообщение в ней);
   если тема старше бота — администратор пишет в ней `/obeti`.

Bot API не отдаёт полный список участников: бот запоминает авторов сообщений,
вступивших и администраторов; остальные добавляются, когда откроют Mini App
(проверка через `getChatMember`).

## Подключение Mini App

Telegram открывает Mini App только по HTTPS. Два варианта:

- **Фронтенд на своём адресе** (GitHub Pages, Vercel…): собрать
  lunch-splitter-frontend с `VITE_API_URL=<адрес этого API>`, а сюда — его адрес в
  `CORS_ORIGINS`.
- **Всё с одного адреса**: собрать фронтенд и указать путь к его `dist` в
  `WEBAPP_DIST`; наружу выставить только этот сервер (домен или туннель
  `cloudflared tunnel --url http://localhost:3000`).

Затем в @BotFather `/newapp` → URL Mini App → короткое имя в `MINI_APP_SHORT_NAME`.

## Инструменты разработки

- `pnpm dev:seed [адрес фронтенда]` — демо-группа и ссылки «войти как участник»
  для проверки Mini App в браузере без Telegram (подписаны `BOT_TOKEN`; подойдёт
  любой токен вида `123456:LOCAL`). По умолчанию адрес — `http://localhost:3000`
  (при `WEBAPP_DIST`); для `pnpm dev` фронтенда — `http://localhost:5173`.
- `pnpm demo:render sample.png` — как выглядит таблица чека.
- `pnpm demo:publish -- <chat_id>` — демо-чек в настоящую группу.
