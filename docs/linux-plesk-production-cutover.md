# Production cutover: Windows/IIS/Plesk → Linux/Passenger/Plesk

Эксплуатационный план переноса `hairshoppro.lv` с действующего Windows/IIS на
новый Linux/Plesk. Технические решения по Node.js 24, Passenger, client IP,
FTPS/SMTP и уже выполненные проверки не повторяются здесь: они описаны в
[`linux-plesk-migration.md`](./linux-plesk-migration.md). Действующий Windows-runbook
остаётся в [`deploy-plesk.md`](./deploy-plesk.md).

План не разрешает автоматически менять production, Neon, DNS или Plesk. Каждый
шаг переключения выполняет владелец/оператор в согласованное окно. Имена хостов,
учётных записей, IP-адреса и абсолютные application paths в репозиторий не
записываются.

## 1. Цель и модель переноса

- Целевой релиз — ровно тот SHA, который принят на тестовом Linux/Plesk. Базовая
  поддержка Linux находится не ниже merge-коммита PR #95
  `854861ad63c0ebd83ca033534f349dc86d0e656b`; перед production фиксируется
  фактический tested SHA и отдельный rollback SHA действующего Windows production.
- База остаётся общей production Neon. Переноса данных между БД нет, миграции
  схемы не совмещаются с инфраструктурным cutover. Если tested SHA всё же содержит
  новую миграцию, её выпуск получает отдельный план и окно.
- Старый Windows-сервер остаётся включённым и неизменным во время DNS propagation
  и минимум 48 часов после стабильного переключения. Поэтому трафик, попавший в
  старый DNS cache, продолжает обслуживаться.
- Оба web-процесса могут кратковременно обслуживать запросы к одной БД. Но все
  scheduled consumers в каждый момент работают только на одном сервере.
- Экспортёры GrinS, публикующие XML/manifest на FTPS, остаются на своей исходной
  машине. Переносятся только задачи-потребители Hairshop Pro.

Подтверждённая read-only диагностика нового узла на 2026-12-08: Ubuntu/Linux,
Passenger 6.2.0, системный timezone `Etc/UTC`, Node.js 24.23.0 из
`/opt/plesk/node/24`, npm 11.21.3, 7.9 GiB RAM без swap. Swap не является
cutover-блокером сам по себе, но во время сборки и первые часы после запуска
оператор следит за memory pressure/OOM; пул Passenger до замера держит 1–2 процесса.

## 2. Этапы с минимальным простоем

### T−7…T−2 дня: подготовка без production-изменений

1. Зафиксировать tested SHA, rollback SHA, список миграций между ними и убедиться,
   что инфраструктурный релиз не требует schema change.
2. На новом сервере подготовить отдельное production-приложение: Node.js 24,
   Application mode `production`, startup file `server.js`, правильные application
   root/document root. Не использовать и не менять `staging-app`.
3. Перенести production env по разделу 3, установить зависимости и собрать:
   `npm ci` → `npx prisma generate` → `npm run build:plesk`. Не запускать
   `prisma db push`; `db:migrate:deploy` не нужен для cutover без миграций.
4. Создать scheduled tasks на новом сервере **выключенными**. Kill-switches
   синхронизаций до окна остаются `false`; команды и расписания — по разделу 4.
5. Проверить новый процесс через технический hostname или локальный `--resolve`,
   не меняя публичный DNS: `/api/health`, `/lv`, каталог, одну карточку товара,
   `/_next/image`, вход администратора, доступность payment/webhook routes без
   реальной оплаты. Canonical URL при этом остаётся production URL.
6. Получить и привязать на новом сервере сертификат для `hairshoppro.lv` и
   `www.hairshoppro.lv` до переключения. Предпочтителен ACME DNS-01. Если хостер
   допускает только HTTP-01 после DNS switch, это отдельный явно принятый риск
   TLS-окна; для минимального простоя cutover до готового сертификата не начинать.
7. В старом Plesk снять read-only inventory всех enabled Scheduled Tasks: имя,
   команда, рабочий каталог, расписание/timezone, последний exit code и длительность.
   Сверить с таблицей раздела 4. Не считать runbook доказательством, что задача
   реально включена.
8. Подтвердить последний успешный stocks-only `SyncRun`, клиентский импорт и
   outbox. Не запускать повторные full audits/tests. `SyncRun.startedAt` хранится без
   часового пояса (UTC): читать его с `TZ=UTC` или явным `AT TIME ZONE`, иначе клиент
   в Europe/Riga сдвинет время на 2–3 ч (норма 2026-12: 15 запусков в сутки,
   06:20–20:20 UTC зимой).

**Статус подготовки нового сервера (2026-12-09, вечер).**

-   Application root `~/hairshoppro-app` на `main` c9ca8dda (после #100 изменилась только
    документация, `npm ci` не повторялся). Финальная сборка — `prisma generate` +
    `npm run build:plesk` с production-БД в режиме только чтения (см. ниже): **PASS**
    2026-12-09 18:50–18:55Z, 651/651 страниц, ошибок записи/read-only 0, минимум
    MemAvailable 4.5 GiB, рабочее дерево чистое. Node.js на
    production-vhost **не включён**, Scheduled Tasks не созданы.
-   Production `.env.local` перенесён файлом без ручного редактирования секретов: загрузка
    во временный приватный каталог → операторский скрипт (кодировка/CRLF, удаление
    `HOST`/`PORT`/`NODE_ENV`/`VERCEL_*`/`GRINS_FTPS_CANDIDATE_*`, Linux-путь
    `GRINS_OPERATIONS_DIR`, `CLIENT_IP_SOURCE=passenger`, fence-флаги `false` с сохранением
    исходных значений для этапа включения) → mode 0600 → `shred` входящей копии.
    `ADMIN_SETUP_TOKEN` удалён по решению владельца. В Plesk Node.js env и `web.config`
    старого сервера дополнительных переменных нет. Исходные production-флаги:
    `GRINS_STOCK_SYNC_ENABLED=true`, `GRINS_CLIENTS_SYNC_ENABLED=true`,
    `SYNC_PULL_ENABLED=false` — их и вернуть на этапе 6 раздела «T−30».
-   С нового сервера PASS: `GRINS_FTPS_HOST` = технический hostname, строгий TLS;
    `npm run verify:ftps`; SMTP `verify()` без отправки.
-   SSL: wildcard Let's Encrypt через DNS-01 (TXT в зоне старого Plesk), apex + `*.`, до
    2027-03-09. Ручной DNS-01 не продлевается сам — после переключения DNS перевыпустить
    сертификат с HTTP-01 (автопродление) до истечения.
-   TTL A и CNAME `www` снижен до 300 с 2026-12-09 20:43:47 EET; прежний TTL — сутки, поэтому
    переключение DNS не раньше 2026-12-10 20:45 EET.
-   Каталог `~/grins-operations` (0700); crontab пользователя доступен, `TZ=Europe/Riga` корректен.

**Сборка без риска записи в production-БД.** `build:plesk` вызывает только `next build`
(миграций нет). Для гарантии `DATABASE_URL` процесса сборки подменяется в памяти: прямой
endpoint Neon (без `-pooler`) и startup-параметр
`options=-c default_transaction_read_only=on`. Проверено заранее: в такой сессии
`default_transaction_read_only=on`, попытка записи отклоняется. Любая запись во время
сборки уронила бы её, а не изменила данные. `.env.local` при этом не меняется: Next и
Prisma не перезаписывают уже заданную переменную процесса.

**Операторская проверка cutover (`cutover-check.sh`, вне репозитория, только чтение).**

| Фаза | Где в плане | Ожидание PASS |
|---|---|---|
| `jobs` | T−30 шаг 4, перед включением задач на Linux | нет `SyncRun running`, `sync-run-lock` свободен, нет outbox-строк с живой арендой, нет advisory-lock'ов |
| `dns` | T−48, T0 шаги 4–5 | authoritative TTL ≤ 300; цель A; ответы публичных резолверов; старый сервер продолжает отвечать как DNS |
| `old` | T0 шаг 3, rollback | через старый IP с production `Host` `GET /api/health`, `POST /api/health` (маршрут без POST и без БД), `GET /lv` → 5xx без признаков приложения |
| `new` | T0 шаг 1, раздел 6 | ответ через Passenger, строгий TLS, `/api/health` → `db: ok` |

До write-fence фаза `old` обязана давать FAIL («приложение отвечает») — проверено
2026-12-09, детекция работает; после fence — PASS. Пробы не пишут в БД: `POST` к
`/api/auth/login` не используется, потому что живой обработчик изредка запускает
очистку rate-limit.

### T−48 часов: DNS readiness

Read-only DNS-проверка 2026-12-08 показала длинный cache horizon у публичных A/CNAME
(порядка суток; SOA default — несколько часов). Поэтому не позднее T−48 часов:

1. Уменьшить TTL A-записи apex и связанных записей до 300 секунд.
2. Дождаться полного истечения **старого** TTL и проверить новые TTL у нескольких
   независимых resolver'ов.
3. Не добавлять AAAA для нового узла, пока IPv6, firewall и сертификат не проверены
   отдельно. `www` должен продолжать однозначно вести на apex.

Без заранее сниженного TTL быстрый DNS rollback невозможен; это cutover-блокер.

Факт 2026-12-09: авторитетные NS домена (`ns1`/`ns2`) обслуживает старый Windows-сервер,
TTL A-записи apex и CNAME `www` — 86 400 с (сутки). DNS-изменения (TTL, A-запись, TXT
для DNS-01) делаются в DNS-зоне старого Plesk; так как старый сервер остаётся в работе,
DNS-хостинг при cutover не переносится.

### T−30 минут: release freeze и fence фоновых задач

1. Остановить deploy'и, изменения env, bulk-операции админки и ручные sync/import.
2. Зафиксировать текущие A/CNAME/TTL, SHA старого и нового приложения, время начала,
   последние успешные run IDs и состояние outbox.
3. На старом Plesk отключить три consumer tasks из раздела 4. Для sync-задач
   дополнительно поставить их kill-switches в `false`. Source-side экспортёры GrinS
   не останавливать.
4. Дождаться завершения уже запущенных процессов. Проверить, что общий sync lock
   свободен, нет `SyncRun status='running'`, а outbox-worker завершился. Только после
   этого разрешено запускать consumer на Linux.
5. На новом сервере выполнить безопасные preflight'ы: `npm run verify:ftps` и
   `npm run sync:clients:dry-run`. Не повторять их, если результат того же env/SHA
   уже зафиксирован в тестовой выкладке и с cutover ничего не изменилось.
6. Включить нужные production kill-switches, затем задачи по одной:
   stocks-only → client import → outbox. Первый stocks-only run и outbox run выполнить
   вручную; следующий client import можно оставить расписанию, если dry-run свежий.
7. Убедиться, что старые задачи по-прежнему disabled, и только после этого перейти
   к DNS.

Здесь нет одного универсального «fence-флага». Безопасность даёт только весь порядок
переключения вместе:

| Consumer | Host-local fence | Общий DB guard |
|---|---|---|
| stocks-only | disabled Scheduled Task + `GRINS_STOCK_SYNC_ENABLED=false` | `sync-run-lock`; второй run безопасно пропускается |
| client import | disabled Scheduled Task + `GRINS_CLIENTS_SYNC_ENABLED=false` | PostgreSQL advisory lock; второй run безопасно пропускается |
| admin email outbox | disabled Scheduled Task; отдельного env kill-switch нет | `FOR UPDATE SKIP LOCKED`, `pending → processing` и lease token исключают двойной claim строки |
| FULL product sync | задачу не создавать, `SYNC_PULL_ENABLED=false` на обоих hosts | общий sync lock — только дополнительная защита, не причина включать этот path |

Флаги являются локальными для `.env.local` каждого host и сами по себе не доказывают,
что процесс на другом host завершился. Поэтому обязательны одновременно: выключить старое
расписание, выставить старые kill-switches в `false`, дождаться освобождения DB-lock/lease,
и лишь затем выставить флаги нового host в `true` и включить новое расписание. Для outbox
отсутствие флага компенсируется остановкой task и DB-claim protocol; краткое случайное
перекрытие workers безопасно, но не является штатным планом. Ручные sync/import и bulk
catalog/stock operations остаются замороженными до завершения fence.

Пауза касается фоновых consumers, а не магазина. Web-трафик продолжает идти на
Windows до отдельного write-fence непосредственно перед DNS switch.

### T0: переключение web-трафика

1. Последний preflight нового узла через `--resolve`: валидный TLS, health `db: ok`,
   production SHA, Passenger process, отсутствие startup/OOM errors.
2. На старом Windows/Plesk активировать заранее подготовленный обратимый write-fence:
   остановить только application pool/Node-приложение production-vhost и запретить его
   автоматический старт. DNS-службу старого Plesk и сам сервер не останавливать. Статическая
   maintenance-страница допустима только на уровне IIS до Node и не должна обращаться к БД.
3. Через старый target с production `Host` убедиться, что динамическое приложение больше
   не отвечает и не может обработать `POST`/`PUT`/`PATCH`/`DELETE`; повторно подтвердить,
   что старые Scheduled Tasks disabled. Если old app автоматически поднялся — **STOP**,
   DNS не менять. С этого шага и до завершения cutover старый экземпляр не выполняет
   никаких записей. Это намеренное короткое окно 503; оно допустимо только после того,
   как прежний TTL истёк и фактический TTL 300 подтверждён.
4. Изменить только production A-запись на адрес нового сервера. `www` оставить
   CNAME на apex, если это текущая схема. Другие DNS-записи не менять.
5. Проверить authoritative DNS, затем два внешних resolver'а и HTTP/TLS с сети,
   не использующей операторский DNS cache.
6. Выполнить production smoke по разделу 6. Старый сервер, vhost configuration, env и
   сертификат сохранить для rollback, но старое приложение не запускать: клиенты со stale
   DNS cache получают maintenance/503, а не пишут через два production-экземпляра.
7. Наблюдать минимум 60 минут и первый scheduled stock run. После этого продолжать
   усиленное наблюдение 24–48 часов; write-fence старого приложения сохранять весь период.

## 3. Environment: состав и безопасный перенос

Источник полного списка ключей — [`.env.example`](../.env.example), назначения —
[`deploy-plesk.md` §3](./deploy-plesk.md#3-переменные-окружения). В этот документ
включены только cutover-группы и Linux-особенности.

| Группа | Ключи/семейства | Действие при переносе |
|---|---|---|
| База и URL | `DATABASE_URL`, `NEXT_PUBLIC_SITE_URL` | Перенести без изменения значения; URL — production HTTPS без trailing slash |
| Неизменяемые криптографические секреты | `MFA_ENCRYPTION_KEY`, `NEWSLETTER_UNSUB_SECRET` | Сохранить **точно**: ротация сломает TOTP или ранее выданные ссылки; не ротировать в cutover |
| SMTP/outbox | `SMTP_HOST`, `SMTP_PORT`, `SMTP_SECURE`, `SMTP_IGNORE_TLS`, `SMTP_USER`, `SMTP_PASS`, `SMTP_FROM`, `CONTACT_TO` | Перенести; те же ключи должны видеть app и Scheduled Tasks |
| Anti-spam | `NEXT_PUBLIC_TURNSTILE_SITE_KEY`, `TURNSTILE_SECRET_KEY` | Перенести парой: оба или ни одного |
| Платежи | `PAYSERA_PROJECT_ID`, `PAYSERA_CLIENT_ID`, `PAYSERA_CLIENT_SECRET`, `PAYSERA_CHECKOUT_ENABLED`, `PAYPAL_CLIENT_ID`, `PAYPAL_CLIENT_SECRET`, `PAYPAL_API_BASE`, `PAYPAL_WEBHOOK_ID` | Перенести текущее production-состояние флагов и credentials без переключения provider mode |
| API/admin | `V1_API_KEYS`, `ADMIN_API_TOKEN`, `ADMIN_SETUP_TOKEN` | Перенести только реально используемые. Завершённый bootstrap не является причиной возвращать удалённый setup token |
| Catalog API | `HAIRSHOP_CATALOG_SYNC_SECRET`, `HAIRSHOP_CATALOG_SYNC_WRITE_ENABLED`, `HAIRSHOP_TAXONOMY_SYNC_WRITE_ENABLED` | Сохранить текущие fail-closed флаги; secret нужен, если source-side задача действительно активна |
| GrinS source | `GRINS_FTPS_HOST`, `GRINS_FTPS_USER`, `GRINS_FTPS_PASSWORD`, `GRINS_FTPS_PORT`, `GRINS_FTPS_REMOTE_PATH`, `GRINS_FTPS_SOURCE_LAYOUT`, `GRINS_FTPS_REMOTE_DIR` | Перенести в `.env.local`; candidate-переменные не переносить вне активной source migration |
| Stocks-only | `GRINS_STOCK_LEDGER_ENABLED`, `GRINS_STOCK_SYNC_ENABLED`, `GRINS_STOCK_MANIFEST_ENABLED`, `GRINS_STOCK_RECONCILIATION_ENABLED`, `GRINS_MANIFEST_CLOCK_SKEW_SECONDS`, `GRINS_STOCK_MANIFEST_MAX_AGE_HOURS`, `GRINS_STOCK_ROLLBACK_RUNS`, `SYNC_ALERT_EMAIL` | Перенести текущее согласованное сочетание; до fence scheduled sync disabled |
| Clients | `GRINS_CLIENTS_FTPS_REMOTE_DIR`, `GRINS_CLIENTS_ALERT_EMAIL`, `GRINS_CLIENTS_SYNC_ENABLED` и только реально заданные `GRINS_CLIENTS_MAX_*`/`MIN_ROWS` overrides | Перенести; до fence `GRINS_CLIENTS_SYNC_ENABLED=false` |
| Operator path | `GRINS_OPERATIONS_DIR` | Не копировать Windows path. Создать новый приватный Linux-каталог вне app/document root; не переносить stale request files |

Linux/Plesk-specific:

- В Plesk Node.js environment обязательно задать `CLIENT_IP_SOURCE=passenger`.
  `server.js` читает его до инициализации Next/dotenv, поэтому одной записи в
  `.env.local` недостаточно.
- `NODE_ENV=production` задаётся Application mode. `HOST` и `PORT` со старого IIS
  не переносить: сокетом управляет Passenger.
- `VERCEL_*`, test/E2E/restore/write-ack variables и FTPS candidate variables в
  production runtime не переносить.
- `.env.local` нужен Scheduled Tasks: они не обязаны наследовать Plesk Node.js env.
  Файл — вне `public`, владелец/группа только приложения, mode `0600`; команды cron
  не содержат секретов.

Безопасная процедура:

1. На Windows вывести только **имена** ключей `.env.local`, не строки целиком, и
   сравнить их с `.env.example` и таблицей выше. Отдельно записать отсутствующие и
   лишние имена; значения не помещать в ticket/chat/log.
2. Значения переносить через одобренный password manager либо бинарным download/upload
   через защищённые Plesk/SFTP-сессии. Не вставлять secret в command line, shell history,
   Git, скриншоты или Scheduled Task.
3. На Linux сначала загрузить во временный приватный путь вне webroot, установить
   owner/mode, затем атомарно поместить как `<APP_ROOT>/.env.local`. Не использовать
   `cat`, `set -x` или диагностические команды, печатающие значения.
4. Сравнить набор имён на обоих серверах. При необходимости сравнить checksum всего
   файла только в закрытом операторском журнале; checksum не публиковать.
5. Удалить временную копию. Сборку выполнять только после установки production env,
   потому что `NEXT_PUBLIC_*` попадает в bundle во время build.

## 4. Scheduled Tasks и timezone

Новый сервер работает в UTC. Запрещено кодировать постоянное смещение `UTC+2` или
`UTC+3`: `Europe/Riga` меняется по правилам EU DST. Команды ниже вычисляют Riga time
через системную tzdata и корректны при летнем/зимнем времени.

Во всех шаблонах:

```sh
cd <APP_ROOT> && PATH=/opt/plesk/node/24/bin:/usr/local/bin:/usr/bin:/bin /opt/plesk/node/24/bin/npm run <script>
```

### 4.1 GrinS stocks-only — переносится

Подтверждённый production path — `npm run sync:stocks:scheduled`; FULL
`sync:products:scheduled` не включать, `SYNC_PULL_ENABLED` оставить `false`.
Текущий рабочий интервал: каждый час в `:20`, только 08:20–22:20 Europe/Riga.

- Plesk cron: `20 * * * *` (UTC server).
- Command с Riga guard:

  ```sh
  h=$(TZ=Europe/Riga date +%H); if [ "$h" -ge 8 ] && [ "$h" -le 22 ]; then cd <APP_ROOT> && PATH=/opt/plesk/node/24/bin:/usr/local/bin:/usr/bin:/bin /opt/plesk/node/24/bin/npm run sync:stocks:scheduled; fi
  ```

- Timeout: 50 минут; overlapping run дополнительно блокируется application lock.
- До переключения `GRINS_STOCK_SYNC_ENABLED=false`; включать только после остановки
  старой задачи. Source-side hourly GrinS exporter не переносится и не выключается.

### 4.2 Ежедневный импорт клиентов GrinS — переносится

Целевое время: 20:30 Europe/Riga, после exporter в 19:30 Riga.

- Plesk cron: `30 17,18 * * *`.
- Command выполняется только в настоящее 20:30 Riga; второй UTC trigger становится no-op:

  ```sh
  if [ "$(TZ=Europe/Riga date +%H:%M)" = "20:30" ]; then cd <APP_ROOT> && PATH=/opt/plesk/node/24/bin:/usr/local/bin:/usr/bin:/bin /opt/plesk/node/24/bin/npm run sync:clients:scheduled; fi
  ```

- Timeout: 30 минут. До fence `GRINS_CLIENTS_SYNC_ENABLED=false`.
- Эта схема устраняет старые недели рассинхронизации US/EU DST, появлявшиеся из-за
  Pacific Time на Windows Plesk.
- Client exporter на машине GrinS (19:30 Riga) остаётся без изменений.

### 4.3 Admin email outbox — переносится

- Plesk cron: `*/15 * * * *`; timezone не влияет.
- Это осознанное изменение прежнего ежеминутного расписания, а не увеличение обычной
  задержки письма: текущий код сначала пытается отправить уведомление сразу после ответа
  на создание заказа через `after()`. Scheduled Task остаётся гарантией доставки для
  retry, прерванного `after()` и восстановления stale lease. Интервал 15 минут совпадает
  со сроком lease и, в отличие от ежеминутного опроса, оставляет Neon окно для
  5-минутного autosuspend. При откате на код без немедленной отправки сначала вернуть
  `* * * * *`, затем откатывать код.
- Script: `notifications:admin:scheduled`.
- Command:

  ```sh
  cd <APP_ROOT> && PATH=/opt/plesk/node/24/bin:/usr/local/bin:/usr/bin:/bin /opt/plesk/node/24/bin/npm run notifications:admin:scheduled
  ```

- Включать после остановки старой задачи; первый ручной запуск должен завершиться
  с агрегатами `claimed/sent/retryScheduled/failed`. Детали и rollback —
  [`admin-order-email-outbox-plesk.md`](./admin-order-email-outbox-plesk.md).

### 4.4 Что не переносится автоматически

| Задача | Решение |
|---|---|
| GrinS product/client exporters | Остаются на source-машине GrinS; они публикуют FTPS input и не зависят от web-host OS |
| `sync:products:scheduled` FULL | Не является текущим production path; не создавать и держать `SYNC_PULL_ENABLED=false` |
| Hairshop/nopCommerce catalog exporter и `Sync-HairshopNewProducts.ps1` | Runbook не доказывает, что задача включена. Если inventory старого Plesk подтверждает enabled state, оставить её на Windows рядом с MSSQL и перенести только API secret/доступ к новому domain; перенос самой задачи на Linux — отдельный проект |
| Backup/restore, BrandLine, stock rollback/deinitialize, checkout close/open, reports | Operator-only commands, не recurring tasks |
| GitHub Actions cron | В текущих workflows recurring schedule отсутствует |

Если inventory старого Plesk содержит другую enabled recurring task, cutover
останавливается до определения owner, команды, env, идемпотентности и rollback.

## 5. DNS, SSL и rollback

### SSL до DNS

1. Предпочтительно выпустить ACME certificate через DNS-01 для apex + `www` и
   привязать его к новому vhost заранее.
2. Проверить chain, SAN, срок и SNI через `curl --resolve` с внешней машины.
3. Не копировать private key старого сертификата через чат/репозиторий. Импорт
   существующего сертификата допустим только через защищённый Plesk flow и с
   отдельным решением владельца.

### Условия быстрого отката

- TTL 300 уже виден после истечения старого TTL.
- Старый vhost, сертификат, code SHA и env сохранены; запуск приложения и health были
  проверены до активации write-fence, есть доступ для обратного запуска.
- Записан прежний A target, но IP не хранится в репозитории.
- Есть независимый доступ к DNS-панели даже при недоступности нового сервера.

### Два уровня rollback

**Web rollback (минуты):** сначала остановить Passenger-приложение на новом сервере,
чтобы оно больше не принимало записи. Затем вернуть A на старый target, проверить
authoritative DNS и только после этого снять write-fence/запустить старое приложение и
проверить его health/TLS. Два web-приложения, способных писать в общую БД, одновременно
не держать. База не восстанавливается: она общая и cutover не содержит migration/data
conversion.

**Полный rollback, включая jobs:** перед снятием старого write-fence отключить новые
scheduled tasks и их kill-switches, дождаться завершения активных runs/освобождения lock;
затем выполнить web rollback выше и только после него включить старые kill-switches/tasks.
Никогда не включать старую задачу «на всякий случай» до подтверждения, что новая
остановлена.

Rollback запускается немедленно при любом из условий: TLS/SNI invalid; health DB
неустойчив; startup/OOM loop; заметный рост 5xx; checkout/order/payment regression;
реальный client IP под Passenger остаётся `unknown` для всех запросов или принимается
подменённый IP; stocks-only run нарушает guards. При проблеме только одной фоновой
задачи сначала выключается эта задача, не обязательно откатывать web.

## 6. Production verification после DNS

1. TLS/HTTP: apex и `www`, redirect policy, `/api/health` → `status: ok, db: ok`.
2. Storefront: `/lv`, каталог, поиск, карточка товара, cart/checkout до шага создания
   заказа; одна image-optimization request → 200.
3. Auth/admin: обычный вход и `/admin`; audit/rate-limit видит реальный public IP.
   Контрольный запрос со spoofed `X-Forwarded-For`, `X-Real-IP`,
   `CF-Connecting-IP` и `!~Passenger-Client-Address` не должен создать audit/rate-limit
   с подменённым IP. Если Passenger отклоняет `!~` ещё до Node, это ожидаемый PASS.
4. Payments: одобренные методы видны как до cutover; unsigned webhook probe получает
   штатный отказ. Реальную оплату/заказ выполнять только как отдельный согласованный
   production E2E.
5. Mail: проверить outbox aggregate и доставку следующего реального уведомления;
   не отправлять лишнее production-письмо только ради cutover.
6. Jobs: первый stocks-only run `completed`/безопасный `skipped`, client task в своё
   окно, outbox без необъяснимых `failed`; на старом сервере новых запусков нет, old app
   остаётся под write-fence и не отвечает динамически при проверке через старый target.
7. Наблюдение: Passenger/app logs, memory/OOM, health latency, API 5xx, SMTP и sync
   alerts. Не печатать request bodies, env или credentials.

### Открытые эксплуатационные вопросы (решить до go/no-go)

Выявлены на staging (`docs/linux-plesk-migration.md` §7). Настройки Passenger и
ModSecurity до решения не меняются.

1. **Холодный старт Passenger.** Наблюдения на staging (2026-12-08/09):
   -   первый запрос после старта процесса ждёт ≈ 19 с, из них ≈ 9 с — пробуждение
       ветки Neon; для production-БД ожидается ≈ 5–10 с (старт Next + warm-up
       изображений в `server.js`);
   -   процесс завершается при каждом reload Apache: Plesk делает его при выпуске и
       продлении сертификатов, изменении настроек любого домена сервера, обновлениях;
       плюс deploy/«Restart App». На staging за один вечер — 4 reload'а;
   -   без запросов процесс не останавливается (наблюдение: 48 минут простоя, 2026-12-08): у Passenger
       `PassengerMinInstances` по умолчанию = 1, и idle-очистка не снимает последний
       процесс. Холодный старт возникает только после старта/reload Apache и деплоя;
   -   живой процесс не держит Neon: pg-pool закрывает простаивающие соединения через
       10 с, ветка staging перешла в `idle` через 5 минут при работающем процессе.

   **Решение (владелец, 2026-12-09): `PassengerPreStart`, без регулярных пингов.**
   По справочнику Passenger для Apache `PassengerPreStart` допустим только в глобальной
   конфигурации (не в vhost, не в `.htaccess`), а `PassengerMinInstances` — в
   server/vhost/directory, но не в `.htaccess`. Без root не применить — настройку
   выполняет хостер. Prestart-запрос (HEAD, без проверки сертификата) Passenger
   отправляет на localhost с `Host` из URL; в Plesk с proxy mode Apache слушает только
   `127.0.0.1:7080` (там HTTP→HTTPS 301, приложение не стартует) и `127.0.0.1:7081`
   (HTTPS → Passenger), порта 443 на localhost нет. Поэтому для хостера:

   ```apache
   # /etc/apache2/conf-available/hairshoppro-passenger-prestart.conf; a2enconf; apache2ctl -t; reload
   <IfModule mod_passenger.c>
       PassengerPreStart https://<production-domain>:7081/robots.txt
   </IfModule>
   ```

   Домен в URL должен совпадать с `ServerName` vhost'а, путь обязателен. `/robots.txt`
   — маршрут Next без БД (`app/robots.ts`); если появится `public/robots.txt`, его отдаст
   Apache и prestart перестанет поднимать приложение — тогда выбрать другой маршрут без
   БД. `PassengerMinInstances 1` уже действует по умолчанию; явно задавать не нужно.
   Проверка после настройки (до DNS switch, на production-vhost нового сервера — запрос
   идёт на localhost, DNS не нужен): reload Apache → через несколько секунд без внешних
   запросов есть процесс `Passenger NodeApp`, в `nodejs.log` — `Image optimizer warm-up`,
   обращений к БД нет. Для staging prestart не нужен: Basic Auth вернёт ему 401.
   Deploy: шаг runbook «Restart App → `/api/health`» оставить — одно обращение к БД.
   Регулярные пинги не настраиваются (решение владельца).

2. **Ложные блокировки ModSecurity.** В Apache включён ModSecurity с правилами Comodo
   (на staging закрывает `/.env*`, `/.htaccess` — это полезно). До DNS switch на staging
   прогнать запросы, похожие на атаку по содержимому: сохранение HTML/rich text в
   админке (блог, CMS, шаблоны писем), загрузку изображений, длинные описания товаров,
   unsigned webhook probe Paysera, `/api/v1` с API-ключом; затем проверить domain
   `error_log` на `ModSecurity: Access denied` (403). Срабатывания закрывать
   точечным отключением конкретных rule ID для домена (Plesk → Web Application
   Firewall), а не выключением WAF целиком; режим «Detection only» на первые дни —
   отдельное решение владельца.

   **Статус 2026-12-09:** функциональная приёмка staging (клиент, админка, MFA,
   загрузка изображений) прошла без блокировок ModSecurity. Найдено одно правило с
   риском для серверных клиентов: Comodo `217200` отклоняет POST без `Content-Length`
   (chunked или пустое тело). Перед cutover проверить в `error_log` нового production-vhost
   (до DNS switch, через `--resolve`): unsigned webhook probe Paysera/PayPal и `/api/v1`
   тем клиентом, который реально используется; при 403 по `217200` — точечное отключение
   правила для домена.
3. **FTPS и почта остаются на старом Windows-сервере.** Проверка с нового сервера
   2026-12-09 — только соединение и TLS, без входа, передачи файлов и писем; Node 24
   (OpenSSL 3.5):
   -   SMTP 465 (implicit TLS): TLS 1.3, сертификат валиден для имени хоста. 587
       недоступен — приложение использует 465 (`SMTP_SECURE=true`); production-значения
       `SMTP_*` сверить при переносе env.
   -   FTPS 21 (explicit `AUTH TLS`): TLS 1.2, сертификат выдан только на технический
       hostname старого сервера — для других имён Node отклоняет его
       (`ERR_TLS_CERT_ALTNAME_INVALID`). `GRINS_FTPS_HOST` в production должен быть этим
       hostname — сверить. 990 закрыт. Пассивный диапазон без входа не проверить: его
       проверяет preflight `npm run verify:ftps` (раздел 2).
   -   FTPS-сервер (IIS FTP), почтовый сервер и текущий production web — один хост.

   **Решение (владелец, 2026-12-09):** старый Windows-сервер после переноса Hairshop Pro
   не отключается; FTPS и почта продолжают работать на нём. Сертификат FTPS на старом
   сервере должен продлеваться с тем же hostname. `GRINS_FTPS_HOST` напрямую не сверен
   (production env доступен только на старом сервере); косвенно: production stocks-only
   синк успешно читает FTPS с обязательной проверкой сертификата, а сертификат FTPS этого
   хоста валиден только для технического hostname — сверить значение при переносе env.

## 6a. Оставшиеся действия (на 2026-12-09)

Владелец (Plesk UI):
1. Новый Plesk → Scheduled Tasks: создать три задачи раздела 4 **выключенными**
   (`<APP_ROOT>` — абсолютный путь каталога приложения в подписке).
2. Старый Plesk: read-only inventory включённых Scheduled Tasks (T−7, шаг 7), если ещё не снят.
3. Старый Plesk: определить и проверить без выполнения органы write-fence production-vhost
   (Dedicated IIS Application Pool → Stop; автозапуск не включён) и порядок его снятия.
4. Назначить окно T0 не раньше 2026-12-10 20:45 EET, ответственных и rollback-доступ.

Хостер: глобальная директива `PassengerPreStart https://<production-domain>:7081/robots.txt`
(раздел 6, вопрос 1); можно добавить заранее — без включённого Node.js она безвредна.

По отдельному разрешению владельца, в окне cutover:
5. Включить Node.js на production-vhost нового сервера («Skip to Node.js settings»:
   Node 24, Application Root/Document Root `…/public`, `server.js`, `production`,
   `CLIENT_IP_SOURCE=passenger`); `cutover-check.sh new`; проверка ModSecurity для
   webhook/`/api/v1` (раздел 6, вопрос 2).
6. T−30 → T0 по разделу 2 с проверками `jobs` → `old` → `dns` → `new`; затем вернуть
   исходные fence-флаги (`GRINS_STOCK_SYNC_ENABLED=true`, `GRINS_CLIENTS_SYNC_ENABLED=true`,
   `SYNC_PULL_ENABLED=false`), Restart App и только после этого включить три задачи.
7. После DNS: перевыпуск сертификата с HTTP-01 для автопродления.

## 7. Короткий go/no-go checklist

- [ ] Tested SHA и Windows rollback SHA записаны; schema migration отсутствует либо вынесена из cutover.
- [ ] Linux production app собран отдельно от `staging-app`; Node 24, Passenger, startup file и pool проверены.
- [ ] Production env перенесён защищённо; имена сверены; `CLIENT_IP_SOURCE=passenger` задан в Plesk env.
- [ ] Сертификат apex + `www` валиден на новом vhost до DNS switch.
- [ ] Старый DNS TTL истёк, фактический TTL = 300; old/new DNS targets записаны вне репозитория.
- [ ] Inventory enabled tasks совпал с разделом 4; новые tasks созданы disabled.
- [ ] Старые consumer tasks остановлены, активных runs/lock нет; source exporters остаются включены.
- [ ] Обратимый write-fence старого application pool/Node app подготовлен и проверен без остановки DNS; порядок rollback исключает одновременный запуск old/new web writers.
- [ ] FTPS/client preflight для tested SHA/env подтверждён без повторного полного теста.
- [ ] Новый health/TLS/storefront smoke через `--resolve` успешен.
- [ ] Владелец окна, DNS-оператор, наблюдающий и человек с rollback-доступом назначены.
- [ ] Старый сервер гарантированно остаётся доступен минимум 48 часов.
- [ ] `PassengerPreStart` для production-vhost настроен хостером и проверен; решение по ложным блокировкам ModSecurity принято; `GRINS_FTPS_HOST` сверен (раздел 6, «Открытые эксплуатационные вопросы»).

Любой незакрытый пункт — **NO-GO**.
