# CLAUDE.md — lunch-splitter-backend

Telegram-бот + HTTP API для Mini App: делит счёт за обед между коллегами в
рабочей супергруппе (тема «Obeti»), шлёт в группу PNG-таблицу с кнопкой
**To‘ladim** и ведёт долги. ТЗ (на узбекском): `docs/Telegram Lunch Splitter Prompt.md`.
Интерфейс Mini App — отдельный репозиторий
[lunch-splitter-frontend](https://github.com/SparrowRix/lunch-splitter-frontend)
(локально рядом: `../lunch-splitter-frontend`).

Пользователь общается по-русски — отвечать по-русски. Тексты для пользователей
бота и Mini App — **на узбекском (латиница)**, как в ТЗ, плюс русский и английский
(см. «Три языка» ниже). Комментарии в коде — по-русски.

## Стек

NestJS 11 на Fastify · PostgreSQL 16 через Prisma 7 (`@prisma/adapter-pg`) · grammY ·
`@napi-rs/canvas` + шрифт DejaVu из npm (PNG-таблица) · Anthropic SDK (Claude) · zod ·
Jest + ts-jest. TypeScript 5.9, pnpm, Node 24.

## Команды

```powershell
docker compose up -d     # PostgreSQL на 127.0.0.1:5433
pnpm install
pnpm prisma:deploy       # применить миграции
pnpm typecheck
pnpm test                # unit-тесты (src/**/*.spec.ts), без БД
pnpm test:int            # интеграционные (test/*.int-spec.ts): своя база lunch_splitter_test; Telegram и Claude — фейковые
pnpm start:dev           # API + бот (long polling) на :3000
pnpm dev:seed            # демо-группа + ссылки «войти как участник» для браузера без Telegram
pnpm demo:render x.png   # как выглядит таблица чека
```

После каждой правки — `pnpm typecheck` и тесты; работа не готова, пока они не зелёные.

## Устройство `src/`

- `bills/domain/` — чистая логика без Nest/Prisma: `split-calculator.ts` (деление
  чека), `largest-remainder.ts`, `card-number.ts`.
- `bills/` — `BillsService` (создание чека в одной транзакции), `BillViewService`
  (данные для таблицы/подписи), `BillPaymentsService` (To‘ladim, отметки
  плательщика), `DebtsService` («Qarzlarim» / «Menga qarzdorlar»),
  `GroupHistoryService` (последние чеки группы, «Chek tafsiloti», «Statistika»),
  `render/` (PNG).
- `groups/` — группы, участники, тема «Obeti»; `GroupAccessService` пускает в группу
  только участников (неизвестных проверяет через `getChatMember` и запоминает).
- `telegram/` — бот: `TelegramUpdateHandler` (логика на объектах Bot API, без
  grammY Context — так тестируется), `TelegramBotRunner` (подключение к grammY),
  `BillPublisherService` (sendPhoto + обновление подписи), `bill-caption.ts`.
- `auth/` — проверка подписи `initData` Mini App (`Authorization: tma …`).
- `api/` — контроллеры под `/api`, тела проверяются zod (`ZodPipe`).
- `receipts/` — распознавание фото чека через Claude и нормализация ответа.
- `prisma/` — `PrismaService`; схема и миграции — в `prisma/` в корне.

## Ключевые решения (не менять без причины)

- **Деньги — целые сумы (UZS), `Int`.** Доли считаются методом наибольших остатков:
  сумма долей позиции = её цена, Σ к оплате = «Итого к оплате» ровно. Сбор делится
  пропорционально уже округлённым долям блюд. Тай-брейк сдвигается по номеру
  позиции, чтобы лишний сум не доставался всегда одному.
- Если указан итог из чека (`receiptTotal`), он главный: сбор = итог − сумма позиций.
- Telegram id — `BigInt`. Схема шире ТЗ: `groups` + `group_members`
  (`isGroupMember=false` — гость, добавленный вручную), гости и внешний плательщик —
  пользователи без `telegramId`. Данные плательщика и карта копируются в `bills`.
- Гостю можно указать `username` Telegram (`guests[].username`, хранится в нижнем регистре
  без «@»). Когда человек с таким username появляется (`GroupsService.upsertUser`: вход в
  Mini App, сообщение в группе, кнопка под чеком), `mergeGuest` переносит на него платежи,
  доли и чеки гостя и удаляет запись гостя; карты гостя не переносятся. Если оба уже есть в
  одном чеке — гость остаётся. Если человек с таким username уже известен, чек сразу
  пишется на него (`createGuest`); один человек дважды в чеке — 400 `PERSON_TWICE_IN_BILL`.
  В списке участников `isGuest` = нет `telegramId`.
- Карт у человека может быть несколько (`user_cards`, уникальны по `userId+numberHash`),
  одна из них — основная (`isPrimary`, единственность держит `CardsService`).
  Порядок везде `CARD_ORDER`: основная, затем по `lastUsedAt`. При создании чека карта
  добавляется или поднимается; первая карта человека становится основной. **Карта в чеке
  не обязательна**: `payerCard: null` — чек без карты (`bills.payer_card_number = null`:
  в таблице, подписи и кнопках карты нет, в личке — `copyHintNoCard`); поля нет — берётся
  основная карта плательщика, а если её нет — чек тоже без карты.
- **Чужую карту ввести нельзя.** Новый номер в чеке принимается, только если плательщик —
  сам автор запроса или человек без Telegram (гость, «Boshqa odam…»). Другому участнику
  группы годится лишь карта из его сохранённых (ищется по `number_hash`; держатель и банк
  берутся у владельца), иначе 403 `CARD_NOT_YOURS`. При правке ту же карту, что уже в чеке,
  можно оставить всегда (`keepCard` в `resolvePeople`).
- **Удалил карту — в чеках остаются 4 цифры.** `CardsService.remove` заменяет номер во всех
  чеках, где человек платил этой картой, на `************9012` (`maskCardNumber`, тоже
  зашифрован); полного номера в базе больше нет. Показ — «•••• 9012» (`formatCardNumber`),
  кнопки копирования для такого номера нет. Незакрытые чеки переотправляются в группу
  (`republish`); в сообщениях уже закрытых чеков старая картинка остаётся. Свои карты — `/api/cards` (GET, POST, PUT `:id/primary`,
  DELETE `:id`; удалили основную — основной становится последняя использованная).
- «To‘ladim» под фото в группе — обычная кнопка (общая для всех, значок и цвет вводили бы
  в заблуждение); когда заплатили все, остаётся только «📱 Ilova». В личке (`payButton`)
  — «⛔» и `style: danger`, после оплаты — «✅» и `style: success`.
- **Три языка: uz (основной), ru, en** — `src/i18n`. Язык человека — выбранный в Mini App
  (`users.language`, `PUT /api/me/language`), иначе `language_code` его Telegram, иначе
  узбекский (`resolveLang`). На языке человека — то, что видит он один: личные сообщения
  бота, ответы на нажатия кнопок и всё, что API отдаёт в Mini App (ошибки, предупреждения
  распознавания, подписи графика, «3 dona / шт. / pcs»). **Общее для группы — таблица-PNG,
  подпись под ней, кнопки в группе, ответы на `/app` и `/obeti` — на языке группы**
  (`groups.language`, по умолчанию узбекский; `texts(lang).group`, в `BillView` —
  `groupLang`). Его меняет любой участник: `PUT /api/groups/:id/language`; уже отправленные
  чеки переходят на новый язык при следующем обновлении подписи.
  Ошибки для пользователя бросаются с кодом: `new NotFoundException(localizedError('BILL_NOT_FOUND'))`,
  текст по языку подставляет `LocalizedExceptionFilter`. Новый текст — сразу в три словаря
  `i18n/texts.ts` (тип `Texts` не даст забыть). Технические ошибки проверки чека
  (`split-calculator`, `BillsService`) остались на русском.
- **Номера карт в базе зашифрованы** (`user_cards.number`, `bills.payer_card_number`):
  `enc:v1:…`, AES-256-GCM, ключ — `CARD_ENCRYPTION_KEY` (обязателен, без него приложение
  не стартует; менять нельзя). Читать и писать номер только через `bills/card-vault.ts`
  (`encryptCardNumber` / `decryptCardNumber`). Карта ищется по `number_hash` (HMAC
  номера) — уникальность `userId+numberHash`. Номера, попавшие в базу открытым текстом,
  шифрует `CardEncryptionService` при запуске. Держатель и банк не шифруются.
- Под таблицей в группе: «To‘ladim», «📱 Ilova», «📋 Mening summam», копирование карты
  (`copy_text`, без пробелов). Кнопки в группе общие для всех, поэтому свою сумму
  человек получает **в личку** (`my:<billId>`); если бот ему ещё не писал (403),
  ответ на нажатие открывает `t.me/<bot>?start=my_<billId>`, и `/start` присылает сумму.
- Подпись в группе — строка на каждого должника: ⛔ ещё должен, ✅ перевёл (при
  переполнении оплатившие сводятся в «✅ To‘lagan: N kishi»). В личке кнопка «⛔ To‘ladim»
  после нажатия становится «✅ To‘langan» (editMessageReplyMarkup).
- После To‘ladim (группа, личка или Mini App) бот шлёт нажавшему квитанцию в личку
  (`notifyPaid`): Kimga / Nima uchun / Qancha; 403 молча пропускается.
- Что человек ел (`shareLabel` в `bill-view.service.ts`, для таблицы, личных сообщений и
  Mini App): один едок — название; сумма долей = целому количеству ≥ 2 — «Шашлык 3 dona»
  (Mini App делил по штукам); иначе дробь — «Чай с лимоном 1/4».
- Плательщику создаётся строка `bill_payments` сразу в статусе `PAID`.
- **Список чеков — только свои**: `GET /api/groups/:id/bills?limit=&offset=&filter=` отдаёт
  чеки, где человек ел, платил или сам внёс чек (`GroupHistoryService.myBills`); чужие обеды
  не показываются. `filter`: `all` | `open` (кто-то не вернул или осталась разница) |
  `closed` | `payer` (платил я); в ответе `hasMore` для подгрузки. Детали чека по id
  по-прежнему открыты любому участнику группы — таблицу он и так видит в группе.
- История для Mini App: `GET /api/groups/:id/bills?limit=` (до 50), `GET /api/bills/:id`
  (только участникам группы чека), `GET /api/groups/:id/stats?period=week|month|year`.
  Статистика — по моим строкам `bill_payments` (траты = мои доли, и когда платил сам);
  корзины по Ташкенту (UTC+5): неделя — 7 дней, месяц — 4 недели по 7 дней, год — 12
  календарных месяцев. В «Ko‘p to‘laydiganlar» — текущее имя пользователя, а не снимок
  `bills.payerName` (иначе один человек выглядел бы двумя).
- To‘ladim — условный `updateMany` PENDING→PAID: повтор и гонка подтверждают один раз.
- **Расчёт с человеком разом** — `POST /api/debts/settle { userId, expectedAmount, groupId? }`
  (`DebtsService.settleWith`): все мои PENDING-долги ему становятся PAID; если и он должен
  мне (чеки, где платил я) — его долги закрываются тоже, взаимозачёт, перевести нужно
  разницу. Закрывает тот, кто должен больше или столько же (иначе 400
  `SETTLE_OTHER_OWES_MORE`): частично закрыть строку долга нельзя. `expectedAmount` — сумма
  с экрана; не совпала с текущей — 409 `SETTLE_AMOUNT_CHANGED`, ничего не меняется.
  Квитанции в личку при этом не шлются, подписи затронутых чеков в группах обновляются.
- **Фото чека** (`receipts/receipt-image.store.ts`): при успешном распознавании снимок
  пишется на диск (`RECEIPT_IMAGES_DIR`, файл `<userId>_<imageId>.<ext>`) и в ответе
  приходит `imageId`; Mini App шлёт его в `receiptImageId` при создании или правке чека —
  прикрепляется только фото, загруженное тем же человеком (`bills.receipt_image_url` — имя
  файла). Отдаёт `GET /api/bills/:id/receipt-image` участникам группы чека. Уборка раз в
  сутки: фото старше `RECEIPT_IMAGE_DAYS` (90) удаляются и отвязываются; не прикреплённые
  ни к одному чеку — через сутки. В копии базы фото не входят (том `receipts` в compose).
- **Отчёт за месяц в Excel**: `POST /api/groups/:id/report { month?: 'YYYY-MM' }` —
  `GroupReportService` собирает листы «по людям» и «чеки» за календарный месяц по Ташкенту,
  `bills/report/xlsx.ts` пишет .xlsx сам (zip + XML, без библиотек), бот шлёт файл в личку
  запросившему (`sendFile`; бот не может написать — 400 `REPORT_START_BOT`). Подписи — на
  языке запросившего.
- **Бот работает в любой группе**, тема «Obeti» не обязательна: есть она у группы
  (`groups.obeti_thread_id`) — таблица уходит в неё, нет — в сам чат без
  `message_thread_id` (обычная группа; в форуме без такой темы это «General»). Обычная
  группа, ставшая супергруппой, получает новый id чата — `migrate_to_chat_id`
  переносит его в ту же запись (`GroupsService.migrateChat`), чеки и долги остаются.
- **Приветствие.** Когда бота добавляют в группу (`my_chat_member`: был left/kicked), он
  один раз пишет туда, что умеет, с кнопкой Mini App (`buildWelcome`, `texts.group.welcome*`,
  на языке группы). Про чтение чека с фото — только если распознавание включено; просьба
  сделать администратором — только если бот добавлен обычным участником.
- **Тему для чеков выбирают в настройках Mini App.** Bot API не отдаёт список тем форума,
  поэтому бот запоминает те, что видел (`group_topics`: создание, переименование, первое
  сообщение в теме, `/obeti`). `GET /api/groups/:id/topics`, `PUT …/topic { threadId | null }`
  (null — сам чат; любой участник). После ручного выбора или `/obeti` ставится
  `groups.topic_pinned`, и тема с названием «Obeti» выбор больше не перебивает. Тему
  удалили («message thread not found») — чек уходит в сам чат, тема забывается.
- Создание чека идемпотентно по `clientRequestId` (uuid от Mini App).
- **Правка и удаление чека** — тому, кто его создал, и плательщику (иначе 403
  `BILL_EDIT_FORBIDDEN`), с ограничениями (`billEditState`, в деталях — `canEdit` /
  `canDelete`): **закрытый чек** (все должники PAID и разниц не осталось) править нельзя
  (`BILL_CLOSED`); **удалить** можно, только пока никто из должников не оплатил
  (`BILL_HAS_PAYMENTS`); сменить плательщика, когда кто-то уже оплатил, нельзя
  (`BILL_PAYER_LOCKED`). `PUT /api/bills/:id` принимает то же тело, что создание: позиции,
  доли и долги переписываются целиком (`BillsService.updateBill`), id и дата чека остаются,
  ставится `bills.edited_at`. **Кто оплатил до правки, остаётся PAID**; если его сумма
  изменилась, в `bill_payments.adjustment` пишется разница (новая сумма − оплаченная: > 0 —
  доплатить, < 0 — плательщик должен вернуть; убрали из чека — строка с `amountDue = 0` и
  отрицательной разницей). Ему приходит личное сообщение с кнопкой «Farq to‘g‘irlandi»
  (`adj:<billId>`, `notifyAdjustments`); то же — `POST /api/bills/:id/adjustment/resolve`
  из Mini App. Разницу снимает сам человек (или плательщик, заново отметив его). Пока
  разница есть, чек не закрыт; в подписи в группе — «(farq −2 300)». В группе то же сообщение
  получает новую таблицу и подпись с «✏️ o‘zgartirildi» (`republish` → `editMessageMedia`;
  сообщения нет — отправляется заново). `DELETE /api/bills/:id` удаляет чек каскадом и
  убирает сообщение (`retract`: `deleteMessage`, а если боту уже нельзя — старше 48 ч —
  подпись «❌ Chek bekor qilindi» без кнопок). Гости удалённого чека остаются в группе.
- Отправка в группу: Mini App ждёт её не дольше 12 с, дальше — в фоне; таймаут
  запросов grammY — `TELEGRAM_TIMEOUT_SECONDS` (40 с, больше 30 с long polling).
  Чек сохраняется, даже если отправить в группу не удалось.
- **Повторы отправки** (`BillPublisherService`, разбор ошибок — `telegram/publish-retry.ts`):
  обрыв связи, 5xx и 429 (не раньше `retry_after`) повторяются сами с растущими паузами,
  всего ~50 минут; прочие 4xx — нет. Bot API не показывает историю чата, поэтому узнать,
  дошло ли сообщение, нельзя: **таймаут, 504 и падение посреди отправки сами не
  повторяются** (`UNKNOWN`). Обрыв посреди `sendPhoto` повторяется — тут остаётся
  небольшой риск второго сообщения; чтобы он был реже, перед фото идёт `getMe` (мёртвое
  соединение выясняется на нём). Один чек — одна отправка (`deliveries`): кнопка, правка и
  повтор присоединяются к идущей. Это память одного процесса — вторую копию приложения не
  запускать. Состояние — `bills.publish_state` (`QUEUED` пишется в одной транзакции с
  чеком), `publish_error` — код ошибки; при запуске очередь моложе суток досылается, а
  `SENDING` становится `UNKNOWN`. `POST /api/bills/:id/publish { force? }` — «Qayta
  yuborish», создателю и плательщику (иначе 403 `BILL_RESEND_FORBIDDEN`); для `UNKNOWN`
  без `force` — 409 `BILL_MAYBE_SENT`. В деталях чека — `publishStatus` и `canResend`.
- Mini App: либо отдельный адрес + `CORS_ORIGINS`, либо `WEBAPP_DIST` — путь к `dist`
  фронтенда, тогда сервер раздаёт его сам.
- Чеки читает Claude или Gemini (`RECEIPT_PROVIDER`; пусто — Claude при
  `ANTHROPIC_API_KEY`, иначе Gemini при `GEMINI_API_KEY`). Общий промпт и разбор
  ответа — `receipt-reader.ts` / `ReceiptRecognitionService`, модели — `ClaudeReceiptReader`
  и `GeminiReceiptReader` (REST без SDK, `responseSchema` в формате OpenAPI с
  `nullable`, повтор при 5xx; неверный ключ Google приходит как 400 `API_KEY_INVALID`).
  Gemini — ради бесплатного тарифа; модель `GEMINI_MODEL` (по умолчанию `gemini-3.5-flash-lite`:
  3–6 с, ~500 запросов в сутки бесплатно), при 429/404/5xx — `GEMINI_FALLBACK_MODEL`
  (`gemini-3.5-flash`, ~20 в сутки; на бесплатном тарифе часто отвечает 10–45 с). Сутки Google — по UTC−8 (сброс ~13:00 Ташкента).
  `thinkingConfig.thinkingLevel` = `GEMINI_THINKING_LEVEL` (по умолчанию `low`): без него
  Gemini 3 «размышляет» ~6 из 8 секунд, с `low` — ~2 с при том же результате.
  Бесплатный тариф иногда держит запрос в очереди (тот же чек — 2 с или 45 с): если
  основная молчит `HEDGE_AFTER_MS` (6 с) или ответила 5xx и ушла на повтор — сразу
  параллельно спрашиваем запасную, берём первый ответ, второй запрос отменяем
  (AbortController). Когда обе перегружены, ошибка приходит за ~10 с, а не за ~14.
- **Groq — запасной провайдер** (`GroqReceiptReader`, OpenAI-совместимый REST без SDK,
  `GROQ_API_KEY`, модель `GROQ_MODEL` = `qwen/qwen3.8-27b`: vision, `json_schema` strict,
  `reasoning_effort: 'none'`; бесплатно ~100 запросов в сутки). С ключом `chooseReader`
  оборачивает выбранного в `FallbackReceiptReader([основной, Groq])`: Groq спрашивается,
  только если основной вернул `reason = unavailable` (перегружен, лимит, сеть, ключ);
  нечитаемое фото или отказ модели — сразу ответ. `RECEIPT_PROVIDER=groq` — только Groq.
  Вживую с ключом пока не проверен.
- Claude для чеков: модель `claude-opus-5-5` (`RECEIPT_MODEL`), vision + structured
  outputs (`output_config.format` json_schema), `effort: 'medium'`, серверный
  fallback при отказе (`betas: ['server-side-fallback-2026-07-01']`, `fallbacks: 'default'`).
  Результат только заполняет форму. Лимит — `RECEIPT_RECOGNITION_PER_HOUR` на
  пользователя. Без ключей функция выключена (`/api/me` → `features`).

## Деплой

`deploy/` — сервер (Oracle Cloud Always Free, ARM): `Dockerfile` собирает backend и
Mini App в один образ (контекст — родительская папка с обоими репозиториями,
исключения — `Dockerfile.dockerignore`), `docker-compose.prod.yml` — postgres + app +
Caddy (HTTPS для `DOMAIN`) + служба `backup` (`backup-loop.sh`: pg_dump каждую ночь в
`deploy/backups/`, при `BACKUP_CHAT_ID` — копия этому человеку в Telegram), `backup.sh` —
копия вручную перед обновлением. Образ многоэтапный: в итоговый попадают только
зависимости для работы (`pnpm install --prod`), `dist`, миграции и Mini App — без
TypeScript, Jest, pnpm и **без Prisma CLI** (он с зависимостями ~250 МБ). Поэтому:
миграции при запуске применяет `dist/prisma/migrate.js` (`src/prisma/migrate.ts` — та же
таблица `_prisma_migrations` и та же контрольная сумма, что у Prisma; новые миграции
по-прежнему пишутся и проверяются через Prisma локально); `.pnpmfile.cjs` снимает с
`@prisma/client` peer-зависимости `prisma` и `typescript`, иначе `--prod` тянет их в образ;
сгенерированный клиент копируется из этапа сборки.
**Уведомления владельцу** (`src/admin`, `AdminNotifier`): бот пишет в личку `ADMIN_CHAT_ID`
(иначе `BACKUP_CHAT_ID`), если приложение упало и перезапустилось (файл-метка `data/.running`),
запрос завершился ошибкой 500, распознавание чеков недоступно или чек не ушёл в группу;
одно и то же событие — не чаще раза в 6 часов. Туда же — отзывы из Mini App
(«Fikr bildirish», `POST /api/feedback`, `FeedbackController`): вид, автор, группа, версия и
текст, кнопка «…ga yozish» (t.me/username или tg://user?id=); не больше 5 в час от
человека; хранятся в `feedback` (30 дней) для «Admin panel»; без адресата — 503 `FEEDBACK_UNAVAILABLE`.
**Admin panel** (`/api/admin/status|overview|events`, `AdminController` + `OwnerGuard`,
`AdminMonitorService`) — только владельцу (`AdminNotifier.isOwner`: telegram id = ADMIN_CHAT_ID,
иначе BACKUP_CHAT_ID; `/api/me` отдаёт `isAdmin`). Журнал `app_events` (`EventLog`, 30 дней):
WARN/ERROR всех логов через `RecordingLogger` (подключён в `main.ts`; в тестах нет), запуски,
итоги распознавания (`source = recognition`, meta `{outcome, ms}`); токен бота и номера карт
вырезаются (`redact`). Память и диск — хоста (`os`, `statfs`), копии базы — `BACKUP_DIR`
(в проде `./backups` смонтирована только для чтения), сертификат — TLS к `DOMAIN`. Миграции применяются при
старте контейнера. Пошагово — `deploy/DEPLOY.md`. Образ на Debian slim (glibc для
`@napi-rs/canvas`), с `openssl` для движка миграций Prisma.

## Подводные камни (уже наступали)

- **Порт 5433, не 5432**: на машине разработчика 5432 занят другим PostgreSQL.
  В `docker-compose.yml` зафиксирован `name: lunch-splitter` — это сохраняет прежние
  контейнер и том данных. Образ — `postgres:16-alpine` (том создан PG 16; 17 его не прочитает).
- `prisma migrate dev` в неинтерактивной среде не работает. Новая миграция:
  `pnpm exec prisma migrate diff --from-config-datasource --to-schema prisma/schema.prisma --script`
  → в `prisma/migrations/<timestamp>_<name>/migration.sql`, затем `pnpm prisma:deploy`
  и `pnpm prisma:generate`.
- Prisma 7 + adapter-pg пишет `timestamptz` по часовому поясу сессии — в пуле зашито
  `-c TimeZone=UTC` (`createPgAdapter`). Даты для людей — по `Asia/Tashkent`.
- Nest сам ставит 404-обработчик Fastify: SPA-фолбэк сделан маршрутом `GET /*`,
  не `setNotFoundHandler`.
- `@fastify/static` с `wildcard: false` помнит только файлы dist на момент запуска; после
  пересборки фронтенда новые ассеты отдаёт SPA-маршрут `GET /*`. Несуществующий файл
  с расширением — 404, а не index.html (иначе вместо JS приходит HTML и Mini App пустой).
  index.html отдаётся с `no-store` (WebView Telegram на Android держал старую страницу),
  ассеты с хэшем — `immutable` на год.
- Фото в base64 не влезают в лимит Fastify 1 МБ — `bodyLimit` 8 МБ в `http-adapter.ts`;
  в тестах использовать `createHttpAdapter()`.
- **Не запускать Nest через tsx/esbuild**: они не пишут `emitDecoratorMetadata`, и
  DI падает (`Cannot read properties of undefined` в конструкторе). `start:dev` и
  скрипты в `scripts/` идут через `node -r ./scripts/ts-register.cjs` —
  хук на `typescript.transpileModule` (без проверки типов: она в `pnpm typecheck`).
- **Интеграционные тесты делают TRUNCATE всех таблиц** — поэтому у них своя база
  (`TEST_DATABASE_URL`, по умолчанию `<DATABASE_URL>_test`; `test/prepare-test-db.cjs`
  создаёт её и применяет миграции). `test/int-env.cjs` подменяет `DATABASE_URL`,
  ставит фейковый `BOT_TOKEN` и `BOT_POLLING=false`: иначе тестовый бот с рабочим
  токеном перехватывал `getUpdates`, и живой бот падал с 409 Conflict.
- Google снимает старые модели Gemini для новых ключей (`gemini-2.5-flash` → 404
  «no longer available to new users»). Список доступных: GET `v1beta/models` с ключом;
  модель меняется в `GEMINI_MODEL`.
- `@napi-rs/canvas` держит нативный хендл — в `jest.int.config.js` стоит `forceExit`.
- `TelegramUpdateHandler` кэширует участников в памяти — в тестах модуль
  пересобирается перед каждым тестом.
- Из корпоративной сети разработчика Node иногда не достаёт до `api.telegram.org`
  (таймаут соединения), хотя PowerShell достаёт. Anthropic API доступен.

## Соглашения

- Версии зависимостей — точные (`--save-exact`), берём релизы не моложе 2–3 недель;
  не переходить на мажоры без обсуждения (Nest 12, TypeScript 7, Prisma 8 не берём).
- Unit-тесты рядом с кодом (`*.spec.ts`); интеграционные — `test/*.int-spec.ts`,
  с настоящей БД и фейковыми Telegram API / клиентом Claude (настоящий вызов модели
  стоит денег).
- Ветка — `master`. Коммиты делать по просьбе пользователя; пушит пользователь сам.
- Секреты только в `.env` (в git не попадает); новые настройки — и в `.env.example`.

## Что ещё не проверено вживую

- Бот с настоящим токеном в настоящей группе (нужны `BOT_TOKEN`, `/setprivacy` → Disable,
  бот-администратор).
- Mini App в Telegram (нужен HTTPS-адрес и `/newapp` в @BotFather → `MINI_APP_SHORT_NAME`).
- Распознавание чека настоящей моделью (нужен `GEMINI_API_KEY` или `ANTHROPIC_API_KEY`).
