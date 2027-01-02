# Production cutover: Windows/IIS/Plesk → Linux/Passenger/Plesk

> **Статус: перенос выполнен 2026-12-10, T0 21:00 Europe/Riga.** Production Hairshop Pro
> работает на Linux/Passenger. Итог окна, результаты наблюдения и оставшиеся задачи —
> раздел 6a, «Итог окна (2026-12-10)», первый релиз после переноса — «Первый рабочий
> релиз (2026-12-11)». Ниже — исходный план в утверждённой редакции.

Эксплуатационный план переноса `hairshoppro.lv` с действующего Windows/IIS на
новый Linux/Plesk. Технические решения по Node.js 24, Passenger, client IP,
FTPS/SMTP и уже выполненные проверки не повторяются здесь: они описаны в
[`linux-plesk-migration.md`](./linux-plesk-migration.md). Действующий регламент деплоя —
[`deploy-plesk.md`](./deploy-plesk.md).

План не разрешает менять production, Neon, DNS или Plesk вне согласованного окна.
В окне шаги выполняет агент: по SSH на новом сервере и через браузерную автоматизацию
в авторизованных владельцем сессиях обоих Plesk; владелец авторизуется при
необходимости и принимает решение GO/NO-GO (раздел 6a). Имена хостов,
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
- Два web-приложения не обслуживают запросы к общей БД одновременно: старое
  останавливается write-fence'ом до смены A-записи (T0), новое при откате закрывается
  до запуска старого. Все scheduled consumers в каждый момент работают только на одном
  сервере.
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
    `SYNC_PULL_ENABLED=false` — их вернуть только на T0 шаге 5, после остановки старого
    экземпляра.
-   С нового сервера PASS: `GRINS_FTPS_HOST` = технический hostname, строгий TLS;
    `npm run verify:ftps`; SMTP `verify()` без отправки.
-   SSL: wildcard Let's Encrypt через DNS-01 (TXT в зоне старого Plesk), apex + `*.`, до
    2027-03-09. Ручной DNS-01 не продлевается сам — после переключения DNS перевыпустить
    сертификат с HTTP-01 (автопродление) до истечения.
-   TTL A и CNAME `www` снижен до 300 с 2026-12-09 20:43:47 EET; прежний TTL — сутки, поэтому
    переключение DNS не раньше 2026-12-10 20:45 EET.
-   Каталог `~/grins-operations` (0700); crontab пользователя доступен, `TZ=Europe/Riga` корректен.

**Итог подготовки 2026-12-09 (только чтение, production не менялся).**

-   Браузерная автоматизация обоих Plesk (старого и нового) работает в авторизованных
    сессиях владельца; агент выполняет в окне действия в панелях сам.
-   Старый Plesk, Scheduled Tasks: подтверждены три задачи — stocks-only, импорт клиентов,
    admin email outbox; outbox работает **каждые 15 минут** (не ежеминутно). Других
    recurring-задач подписки нет. Серверные задачи вне подписки (Tools & Settings) не
    проверены из-за ограниченных прав учётной записи — остаточный риск, самостоятельно
    не блокирующий перенос: Hairshop Pro пишет в БД только своим кодом, а его задачи
    находятся в подписке.
-   Dedicated IIS Application Pool production-домена изолирован (других сайтов в нём
    нет). Write-fence старого приложения — **только Stop/Start** пула. «Switch Off»
    выделенного пула не использовать: сайт перейдёт в общий пул и приложение продолжит
    работать.
-   Редактор DNS-зоны старого Plesk доступен.
-   Новый Plesk: Node.js production-vhost управляется только из панели (без root
    конфигурацию vhost по SSH не изменить); в окне это делает агент через браузер.
-   Сборка нового сервера `c9ca8dda` против текущего Windows production `d3d6c7f4`:
    изменения runtime — только поддержка `CLIENT_IP_SOURCE` (`server.js`,
    `server-client-ip.js`; без переменной поведение прежнее, `iisnode`), плюс
    `.env.example`, CI (`node24-runtime`), тесты и документация. `package*.json`, Prisma и
    миграции не менялись. Rollback SHA Windows — `d3d6c7f4`.
-   DNS: `ftp` оставлен на старом сервере — 2026-12-09 20:12Z CNAME `ftp` → apex (TTL
    86 400) заменён на A `ftp` → `<OLD_IP>` с TTL 300; оба авторитетных NS отдают новую
    запись, остальные записи зоны не менялись.
-   Веб-процесс фоновых записей при старте не запускает (в `server.js` только прогрев
    изображений, `instrumentation` нет); пишет только в ответ на входящие запросы.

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
| `dns` | T−48, T0 шаги 7–8 | authoritative TTL ≤ 300; цель A; ответы публичных резолверов; старый сервер продолжает отвечать как DNS |
| `old` | T0 шаг 4, rollback | через старый IP с production `Host` `GET /api/health`, `POST /api/health` (маршрут без POST и без БД), `GET /lv` → 5xx без признаков приложения |
| `new` | T0 шаги 2, 5, 6, раздел 6 | ответ через Passenger, строгий TLS, `/api/health` → `db: ok`, `CLIENT_IP_SOURCE`; состояние new-fence (`smoke` — INFO до T0, `on` — FAIL) |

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
3. На старом Plesk отключить consumer tasks из раздела 4 (и прочие, если inventory их
   покажет) — **после** завершения плановых запусков stocks в :20 и clients в 20:30 Riga,
   если окно рядом с ними. `.env.local` старого host не редактировать: задачи — его
   единственный путь запуска sync, ручные запуски заморожены (шаг 1), а приложение
   останавливается на T0. Source-side экспортёры GrinS не останавливать.
4. Дождаться завершения уже запущенных процессов: `cutover-check.sh jobs` → PASS (sync
   lock свободен, нет `SyncRun status='running'`, нет outbox-строк с живым lease и
   advisory lock'ов).
5. Preflight'ы `verify:ftps` не повторять: результат того же env зафиксирован 2026-12-08,
   с тех пор менялась только документация. Первый клиентский импорт на Linux — плановый
   в 20:30 Riga следующего дня; его результат проверяется отдельно.
6. Fence-флаги нового сервера (`GRINS_STOCK_SYNC_ENABLED`, `GRINS_CLIENTS_SYNC_ENABLED`,
   `SYNC_PULL_ENABLED`) остаются `false`, пока старый экземпляр не остановлен. Исходные
   значения возвращаются только на T0 после `cutover-check old` PASS, затем «Restart App»
   (веб-процесс использует `GRINS_STOCK_SYNC_ENABLED` через `stockLedgerFlags`, а Next
   загружает `.env.local` только при старте процесса).
7. Задачи на новом сервере включаются только после T0 и smoke (см. раздел 6a), до
   ближайшего stocks-запуска в :20. Пока задачи нигде не активны, задержка outbox
   допустима: письмо о заказе отправляется сразу через `after()`, задача — только
   страховка.

Здесь нет одного универсального «fence-флага». Безопасность даёт только весь порядок
переключения вместе:

| Consumer | Host-local fence | Общий DB guard |
|---|---|---|
| stocks-only | disabled Scheduled Task + `GRINS_STOCK_SYNC_ENABLED=false` | `sync-run-lock`; второй run безопасно пропускается |
| client import | disabled Scheduled Task + `GRINS_CLIENTS_SYNC_ENABLED=false` | PostgreSQL advisory lock; второй run безопасно пропускается |
| admin email outbox | disabled Scheduled Task; отдельного env kill-switch нет | `FOR UPDATE SKIP LOCKED`, `pending → processing` и lease token исключают двойной claim строки |
| FULL product sync | задачу не создавать, `SYNC_PULL_ENABLED=false` на обоих hosts | общий sync lock — только дополнительная защита, не причина включать этот path |

Флаги являются локальными для `.env.local` каждого host и сами по себе не доказывают,
что процесс на другом host завершился. Поэтому порядок такой: выключить старое
расписание, дождаться освобождения DB-lock/lease (`jobs` PASS) и лишь затем включить
новое расписание. На новом host флаги держат задачи закрытыми до окна; на старом host
fence даёт выключенное расписание плюс остановленное на T0 приложение. Для outbox
отсутствие флага компенсируется остановкой task и DB-claim protocol; краткое случайное
перекрытие workers безопасно, но не является штатным планом. Ручные sync/import и bulk
catalog/stock operations остаются замороженными до завершения fence.

Пауза касается фоновых consumers, а не магазина. Web-трафик продолжает идти на
Windows до отдельного write-fence непосредственно перед DNS switch.

### T0: переключение web-трафика

Принцип: в каждый момент публичные запросы может обработать только один экземпляр.
Новое приложение запускается уже за write-fence, флаги синхронизации на новом сервере
восстанавливаются только после остановки старого.

1. **До включения Node.js** на новом сервере: `new-fence.sh smoke` — `.htaccess` document
   root пропускает только запросы самого сервера (loopback и его собственный адрес),
   всем остальным Apache отвечает 403 до Passenger. Затем включить Node.js (раздел 6a).
   Сразу проверить с внешней машины (`curl --resolve` к новому адресу): ответ 403. Если
   внешний запрос дошёл до приложения — `new-fence.sh on` (запрет для всех), smoke
   переносится на после шага 3, флаги и DNS — только после повторной проверки.
2. Preflight нового узла с самого сервера через `--resolve`: валидный TLS, health
   `db: ok`, production SHA, Passenger process, `CLIENT_IP_SOURCE`, отсутствие
   startup/OOM errors; smoke раздела 6a. Флаги синхронизации ещё `false`, задачи
   выключены, посетители до приложения не доходят — параллельной записи нет.
3. На старом Windows/Plesk активировать обратимый write-fence: Websites & Domains →
   production-домен → **Dedicated IIS Application Pool → Stop**. Пул изолирован (в нём
   только этот сайт); IIS отвечает 503, iisnode-процесс Node завершается. Почта
   (MailEnable), DNS, IIS FTP (FTPS для GrinS) и webmail — отдельные Windows-службы/пулы и
   не затрагиваются. Не использовать «Switch Off» выделенного пула (сайт уйдёт в общий
   пул и продолжит работать), «Disable Node.js» (Plesk переписывает `web.config`, IIS
   начнёт отдавать файлы каталога), «Suspend» домена/подписки (отключает почту и FTP) и
   `app_offline.htm` (iisnode его не поддерживает). Остановленный пул сам не стартует;
   при перезагрузке Windows его состояние проверить. Обратное действие — **Start**.
4. Через старый target с production `Host` убедиться (`cutover-check old`), что
   динамическое приложение больше не отвечает и не может обработать
   `POST`/`PUT`/`PATCH`/`DELETE`; повторно подтвердить, что старые Scheduled Tasks
   disabled. Если old app поднялся — **STOP**, DNS не менять. Это намеренное короткое
   окно 503; оно допустимо только при подтверждённом TTL 300.
5. На новом сервере: `restore-fence-flags.sh apply` (исходные значения флагов), «Restart
   App» в Plesk Node.js, `cutover-check new` (это и прогрев).
6. `new-fence.sh off`, `cutover-check new` → «no new-host fence».
7. Изменить A-запись apex на адрес нового сервера. `www` оставить CNAME на apex.
   `mail`/`webmail` — отдельные A на старый сервер, MX — внешний spam-фильтр, SPF
   содержит техническое имя старого сервера (исходящая почта старого сервера остаётся
   разрешённой) — не менять. **`ftp` остаётся на старом сервере:** FTP-сервис не
   переносится, поэтому CNAME `ftp` → apex заранее (2026-12-09) заменён на A `ftp` →
   `<OLD_IP>`, TTL 300. Резолверы, закешировавшие прежний CNAME (TTL сутки) до замены,
   могут до 2026-12-10 ≈ 22:10 Riga вести `ftp` через apex на новый сервер, где этого
   FTP нет. GrinS и приложение используют техническое имя старого сервера (сертификат FTPS
   выдан только на него), поэтому синк не затронут ни в каком случае.
8. Проверить authoritative DNS, затем два внешних resolver'а и HTTP/TLS с сети,
   не использующей операторский DNS cache.
9. Выполнить production smoke по разделу 6. Старый сервер, vhost configuration, env и
   сертификат сохранить для rollback, но старое приложение не запускать: клиенты со stale
   DNS cache получают 503, а не пишут через два production-экземпляра.
10. Наблюдать минимум 60 минут и первый scheduled stock run. После этого продолжать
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

Все три задачи вызывают одну операторскую обёртку `run-task.sh` (вне репозитория и вне
webroot, рядом с application root в домашнем каталоге подписки):

```sh
/bin/bash <VHOST_HOME>/task-runner/run-task.sh stocks|clients|outbox
```

Почему обёртка, а не однострочник в поле Plesk:

-   в crontab символ `%` означает перевод строки, а Riga-guard требует `date +%H`;
    в команде Plesk `%` не остаётся;
-   Plesk Scheduled Tasks на Linux не имеют поля timeout: обёртка выполняет `npm run`
    под GNU `timeout -k 2m <limit>` (сигнал получает вся группа процессов npm/node),
    код 124 означает срабатывание таймаута;
-   Riga-guard проверяет только час Europe/Riga, поэтому расписание не зависит от
    timezone сервера и от DST (проверено для зимы и лета);
-   `flock` на каждую задачу пропускает запуск, если предыдущий ещё идёт на этом host
    (межсерверную защиту по-прежнему дают DB lock/lease);
-   журнал каждой задачи дописывается в `<VHOST_HOME>/task-logs/<task>.log` (ротация
    при 10 MiB, каталог mode 0700). Скрипты задач читают `.env.local` из `<APP_ROOT>`.
-   Второй аргумент `now` снимает только Riga-guard — для ручного первого запуска.

Обёртка проверена на сервере без приложения и БД (stub npm): окна stocks/clients,
`now`, outbox без окна, код возврата, timeout (124), пропуск при overlap, неизвестная
задача (exit 2). С настоящими путями вне окна задача выходит с 0, ничего не запуская.

**Управление задачами — пользовательский crontab, не Plesk UI.** `plesk bin scheduler`
требует root, а crontab пользователя подписки доступен по SSH. Операторский скрипт
`cron-tasks.sh` (рядом с обёрткой) держит три строки в выделенном блоке crontab между
маркерами; выключенная задача — закомментированная строка. Команды: `status`,
`install` (блок со всеми задачами **выключенными**), `enable|disable
stocks|clients|outbox|all`, `verify`. Перед каждым изменением предыдущий crontab
сохраняется в бэкап; строки вне блока (`MAILTO=""`, записанный Plesk) не меняются.
Проверено 2026-12-09: логика на stub-crontab; cron действительно исполняет задачи
пользователя (временная проба, удалена); блок установлен, все три задачи выключены.

Ограничение: Plesk хранит Scheduled Tasks в своей БД и пересобирает crontab пользователя
при изменении его задач в панели, приостановке подписки или восстановлении из бэкапа —
блок может пропасть. Поэтому Scheduled Tasks этой подписки в Plesk UI **не создавать и
не редактировать** (в панели эти задачи не видны — это ожидаемо). `cutover-check.sh jobs`
проверяет целостность блока (`verify`). Эксплуатационные правила, обязательные
проверки и восстановление блока — [`production-runbooks.md`](./production-runbooks.md#фоновые-задачи-на-linuxplesk-после-переноса). Уведомления cron отключены `MAILTO=""`; sync шлёт свои alert'ы, журнал — в
`task-logs`.

### 4.1 GrinS stocks-only — переносится

Подтверждённый production path — `npm run sync:stocks:scheduled`; FULL
`sync:products:scheduled` не включать, `SYNC_PULL_ENABLED` оставить `false`.
Текущий рабочий интервал: каждый час в `:20`, только 08:20–22:20 Europe/Riga.

- Plesk cron: `20 * * * *`; command `… run-task.sh stocks` (guard: час Riga 08–22).
- Timeout: 50 минут (в обёртке). Lease `sync-run-lock` — 30 минут с продлением во время
  run; если процесс убит, следующий запуск через 10 минут безопасно пропустится, пока
  lease не истечёт.
- До переключения `GRINS_STOCK_SYNC_ENABLED=false`; включать только после остановки
  старой задачи. Source-side hourly GrinS exporter не переносится и не выключается.

### 4.2 Ежедневный импорт клиентов GrinS — переносится

Целевое время: 20:30 Europe/Riga, после exporter в 19:30 Riga.

- Plesk cron: `30 * * * *`; command `… run-task.sh clients` (guard: час Riga = 20, то
  есть запуск только в 20:30 Riga; остальные 23 срабатывания — no-op без запуска node).
  Прежний вариант `30 17,18 * * *` верен только при UTC-timezone задач; ежечасный cron
  с guard от timezone не зависит.
- Timeout: 30 минут (в обёртке); повторный run блокирует advisory lock.
  До fence `GRINS_CLIENTS_SYNC_ENABLED=false`.
- Эта схема устраняет старые недели рассинхронизации US/EU DST, появлявшиеся из-за
  Pacific Time на Windows Plesk.
- Client exporter на машине GrinS (19:30 Riga) остаётся без изменений.

### 4.3 Admin email outbox — переносится

- Plesk cron: `*/15 * * * *`; timezone не влияет.
- Тот же интервал, что на старом сервере (подтверждено 2026-12-09); ранние runbook'и
  описывали ежеминутный запуск. Это не увеличивает обычную задержку письма: текущий код
  сначала пытается отправить уведомление сразу после ответа
  на создание заказа через `after()`. Scheduled Task остаётся гарантией доставки для
  retry, прерванного `after()` и восстановления stale lease. Интервал 15 минут совпадает
  со сроком lease и, в отличие от ежеминутного опроса, оставляет Neon окно для
  5-минутного autosuspend. При откате на код без немедленной отправки сначала вернуть
  `* * * * *`, затем откатывать код.
- Script: `notifications:admin:scheduled`; command `… run-task.sh outbox`, timeout
  14 минут (меньше интервала и lease 15 минут).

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
чтобы оно больше не принимало записи: оператор по SSH включает `new-fence.sh on` —
`Require all denied` в `.htaccess` document root, Apache отвечает 403 до Passenger
(тот же механизм, что Basic Auth staging; Plesk UI не нужен). Затем вернуть A на старый target, проверить
authoritative DNS и только после этого снять write-fence/запустить старое приложение и
проверить его health/TLS. Два web-приложения, способных писать в общую БД, одновременно
не держать. База не восстанавливается: она общая и cutover не содержит migration/data
conversion.

**Полный rollback, включая jobs:** перед снятием старого write-fence отключить новые
scheduled tasks и их kill-switches, дождаться завершения активных runs/освобождения lock;
затем выполнить web rollback выше и только после него включить старые tasks.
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

   **Решение (владелец, 2026-12-10): без хостера.** `PassengerPreStart` не
   настраивается (директива допустима только в глобальной конфигурации Apache, нужен
   root), регулярные пинги не добавляются. После каждого старта приложения — включение
   Node.js, deploy/«Restart App» — выполняется **однократный прогрев**: шаг runbook
   `/api/health` (одно обращение к БД; в окне cutover его делает `cutover-check.sh new`).
   Холодный старт после незапланированного reload Apache (продление сертификатов,
   изменения настроек Plesk) принят: первый посетитель ждёт ≈ 5–10 с.
   `PassengerMinInstances` по умолчанию = 1: без reload процесс не останавливается.
   Обращение к хостеру — только при критическом неустранимом блокере.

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

   **Обновление 2026-12-17.** После сбоя старого сервера (с 2026-12-15) FTPS GrinS перенесён на
   новый Linux-сервер: отдельная FTP-учётка, explicit TLS 21 с проверкой сертификата технического
   hostname нового сервера; оба экспортёра и импортёры переключены
   ([`docs/tasks/grins-ftps-migration.md`](tasks/grins-ftps-migration.md)). Делегирование DNS
   `hairshoppro.lv` переведено хостером на новый сервер. Приёмка 2026-12-17: импорт клиентов и
   плановая синхронизация остатков с нового FTPS — rc=0. **Переезд Hairshop Pro на новый сервер
   завершён; единственная известная оставшаяся зависимость от старого сервера — исходящая почта
   (SMTP `hairshop.lv`).** Её перенос отложен владельцем; диагностика, ограничения и варианты — в
   том же документе, раздел «SMTP».

## 6a. План окна 2026-12-10, T0 = 21:00 Europe/Riga

Роли: **А** — агент: SSH к новому серверу (операторские скрипты `cutover-check.sh`,
`new-fence.sh`, `restore-fence-flags.sh`, `cron-tasks.sh`, `run-task.sh`) и браузерная
автоматизация обоих Plesk в авторизованных сессиях владельца (Scheduled Tasks, IIS pool,
DNS-зона, Node.js), журнал окна со скриншотами. **В** — владелец: вход в панели, если
сессия истекла (А сообщает сразу), и решение GO/NO-GO; откат по триггерам раздела 5 А
начинает сам и сразу сообщает В. Хостер не участвует. Все времена — Europe/Riga. Старый
A target записан вне репозитория.

### До окна (10.12)

| # | Кто | Действие |
|---|---|---|
| 1 | — | Сделано 2026-12-09: задачи нового сервера в crontab выключены (`verify` PASS); на старом подтверждены три задачи, изолированный пул и доступ к DNS-редактору (раздел 2, «Итог подготовки») |
| 2 | — | Scheduled Tasks подписки в новом Plesk UI не трогать (раздел 4) |
| 3 | — | Сделано 2026-12-09 20:12Z: `ftp` — A на старый сервер, TTL 300; оба авторитетных NS подтверждают (T0 шаг 7) |
| 4 | А | До 20:10: загрузить на новый сервер текущие `new-fence.sh` (режим `smoke`) и `cutover-check.sh`; `new-fence.sh status` → OFF |
| 5 | А/В | До 20:15: обе Plesk-сессии в браузере активны; при истёкшей — В входит заново |

### Окно

| Время | Кто | Шаг | Проверка/результат |
|---|---|---|---|
| 20:15 | А | Freeze: без deploy, env-правок, bulk/ручных sync. Baseline: `cutover-check jobs`, `dns`; последние run IDs, outbox | PASS, записано |
| 20:20, 20:30 | — | Последние плановые stocks и clients на старом сервере | — |
| ≈20:35 | А | Браузер, старый Plesk → Scheduled Tasks: деактивировать stocks, clients, outbox | скриншот |
| ≈20:37 | А | `cutover-check jobs` (при идущем run — ждать) | PASS |
| ≈20:38 | А | `new-fence.sh smoke` — **до** включения Node.js | `status`: SMOKE |
| ≈20:40 | А | Браузер, новый Plesk → hairshoppro.lv → Node.js → **«Skip to Node.js settings»** (не Prepare/Auto-configure, не NPM install): Node 24, Application Root `/hairshoppro-app`, Document Root `/hairshoppro-app/public`, Startup `server.js`, Mode `production`, custom env `CLIENT_IP_SOURCE=passenger` → Enable | скриншот |
| ≈20:41 | А | С внешней машины `curl --resolve` к новому адресу | **403**; иначе `new-fence.sh on`, smoke после T0 шага 4 |
| ≈20:43 | А | С сервера: `cutover-check new` — это и однократный прогрев | PASS; fence SMOKE = INFO |
| ≈20:45 | А | Smoke с сервера через `--resolve`: `/lv`, каталог, карточка, `/_next/image`; unsigned webhook Paysera/PayPal и `/api/v1` → ответ приложения, не 403 ModSecurity (`error_log`); `new-fence on` → 403 → `smoke` → 200; startup/OOM в логах нет. Флаги синхронизации ещё `false` | PASS |
| 20:55 | В | GO/NO-GO по отчёту А | — |
| 21:00 | А | **T0.** Браузер, старый Plesk → Dedicated IIS Application Pool → **Stop** (не «Switch Off») | скриншот |
| 21:01 | А | `cutover-check old` | PASS (5xx без признаков приложения); иначе STOP, DNS не менять |
| 21:02 | А | `restore-fence-flags.sh apply`; браузер, новый Plesk → Node.js → **Restart App**; `cutover-check new` | значения сверены; PASS |
| 21:04 | А | `new-fence.sh off`; `cutover-check new` | «no new-host fence», PASS |
| 21:05 | А | Браузер, старая DNS-зона: A apex → `<NEW_IP>`; больше ничего | скриншот |
| 21:06–21:12 | А | `cutover-check dns`: authoritative → новый IP; публичные резолверы сходятся ≤ 5 мин; `cutover-check new` по публичному DNS; раздел 6, п. 1–3 | PASS |
| по желанию | В | Вход в `/admin` (MFA) | А видит реальный IP в audit |
| ≈21:13 | А | `cron-tasks.sh enable all` | `status`: три задачи `on` |
| 21:15–21:30 | А | Первый outbox (21:15/21:30) rc=0; первый stocks 21:20 → `SyncRun completed`/безопасный `skipped`; `task-logs` | PASS |
| 21:30–22:30 | А | Наблюдение: health, 5xx, Passenger/OOM, memory, alert'ы sync/SMTP | — |

Ожидаемая недоступность для посетителей: от Stop пула (21:00) до схождения DNS
(≈ 21:05–21:10) — 503 на старом сервере.

После окна: 11.12 в 20:30 — первый клиентский импорт на Linux (А проверяет результат);
старое приложение остаётся остановленным, старый сервер работает минимум 48 часов;
перевыпуск сертификата через HTTP-01 (апекс + `www`, без wildcard, назначение webmail не
менять) — в течение недели, обязательно до 2027-02-07.

### GO/NO-GO (20:55)

GO, только если всё выполнено: старые задачи деактивированы (скриншот) и `jobs` PASS;
внешний запрос к новому серверу под `smoke`-fence получает 403; `cutover-check new` PASS,
включая `CLIENT_IP_SOURCE`; smoke и fence-тест PASS; webhook и `/api/v1` не режутся
ModSecurity; TTL 300 подтверждён `dns`; браузерные сессии обоих Plesk активны.

NO-GO до T0 (магазин не прерывался): А — `new-fence.sh on`; А (браузер) — снова
активировать старые задачи; флаги нового сервера не восстанавливались; выключение
Node.js на новом сервере — без спешки. Новое окно — отдельно.

### Откат после T0

Триггеры — раздел 5. Выполняет А, порядок исключает два пишущих web-приложения:

1. `new-fence.sh on` — новое приложение больше не принимает запросы (403).
2. `cron-tasks.sh disable all`; дождаться `jobs` PASS (идущий run завершится сам; lock
   исключает параллель).
3. Браузер, старая DNS-зона — A apex обратно на прежний target (если уже менялась);
   `cutover-check dns`.
4. Браузер, старый Plesk — Dedicated IIS Application Pool → **Start**; старый сайт
   отвечает, health `db: ok`.
5. Браузер, старый Plesk — активировать три старые задачи.

Между шагами 1 и 4 сайт несколько минут недоступен (403/503) — намеренно. Данные не
откатываются: БД общая, миграций нет. Флаги нового `.env.local` можно не трогать: задачи
выключены, приложение за fence. Запись `ftp` остаётся на старом сервере.

### Готовность (2026-12-09)

Подготовка завершена; порядок write-fence, восстановления флагов и переключения
утверждён владельцем. Блокеров нет. 10.12 до 20:10 А загружает операторские скрипты
(п. 4 «До окна»), в 20:55 — GO/NO-GO.

Остаточные риски, не блокирующие перенос:

1. Серверные задачи старого Plesk вне подписки не проверены (ограниченные права).
2. До 2026-12-10 ≈ 22:10 Riga резолверы с закешированным прежним CNAME `ftp` могут вести
   `ftp.<domain>` на новый сервер; синк GrinS не затронут (техническое имя).
3. Истёкшая браузерная сессия Plesk в окне — В входит заново по запросу А.

### Итог окна (2026-12-10)

**Перенос выполнен.** Production обслуживает Linux/Passenger (`main` c9ca8dda, Node 24);
старое IIS-приложение остановлено (Stop пула), старый сервер продолжает обслуживать DNS,
почту и FTPS. Rollback не потребовался. Время — Europe/Riga.

| Время | Шаг | Результат |
|---|---|---|
| 20:15 | Freeze, baseline | `jobs`, `dns` PASS; SHA нового c9ca8dda, старого d3d6c7f4 |
| 20:20, 20:30 | Последние stocks и clients на старом | stocks `skipped` (экспорт уже импортирован), clients `completed` |
| 20:31 | `new-fence.sh smoke`, затем Node.js в новом Plesk | внешний запрос — 403 |
| 20:37–20:40 | `cutover-check new`, smoke с сервера | PASS; webhook Paysera без подписи → 401, `/api/v1` → 401, ModSecurity 0 срабатываний; fence `on` → 403, `smoke` → 200 |
| 20:42–20:43 | Старые задачи деактивированы, `jobs` | PASS |
| 20:45 | GO владельца | — |
| 21:00 | T0: Stop пула; `cutover-check old` | PASS (503 без признаков приложения) |
| 21:00:26–21:00:52 | `restore-fence-flags apply`, Restart App, `cutover-check new` | PASS |
| 21:01 | `new-fence.sh off` | внешний `/lv` 200 |
| 21:02 | A apex → новый сервер (TTL 300) | оба NS, публичные резолверы сразу; раздел 6 п. 1–2 PASS |
| 21:03 | `cron-tasks.sh enable all` | три задачи `on`, `verify` OK |
| 21:15, 21:30 | Первые outbox на Linux | rc=0 |
| 21:20 | Первый stocks на Linux | `completed` (сопоставлено 15 791), rc=0 |
| 21:21–22:30 | Наблюдение каждые 5 минут: health, 5xx в access log, ModSecurity, коды задач, OOM, память; отдельно `cutover-check new`/`old` и внешний `/lv` | PASS без отклонений (итоги ниже) |

Недоступность для посетителей — около 2 минут (21:00–21:02, 503 старого сервера).

**Итоги наблюдения 21:01–22:30** (Linux, access log production-vhost):

-   Около 31 800 запросов с 253 внешних адресов: 200 — 30 980, 307 — 730, 404 — 48,
    304 — 11, 401 — 1; **5xx — 0**. Срабатываний ModSecurity — 0. Ошибок приложения,
    OOM и перезапусков процесса нет (процесс работает непрерывно с Restart App в 21:00:40).
-   `/api/health` в 22:30: `status: ok`, `db: ok`, 157 мс.
-   Cron на Linux: outbox каждые 15 минут с 21:15 до 22:30 — все rc=0, очередь пустая;
    stocks 21:20 и 22:20 — `SyncRun completed`, сопоставлено 15 791, свежие выгрузки GrinS,
    rc=0. Клиентский импорт в этот день по расписанию не запускается (окно 20:30).
    В логах задач поле `environment` = `unknown` (cron не задаёт `NODE_ENV`) — косметика.
-   Старый сервер: в 22:30 `cutover-check old` PASS (503, приложение не отвечает), старые
    задачи деактивированы.
-   **RAM:** RSS процесса приложения вырос с ≈ 250 МБ после старта до ≈ 596 МБ к 22:30
    (≈ 1,5 часа под реальной нагрузкой); свободно ≈ 6,5 ГБ из 7,9 ГБ. Не блокер; динамика
    проверяется в суточной проверке (ниже). Устойчивый рост без выхода на плато — повод
    искать утечку.
-   **Перерыв мониторинга:** около 21:47–21:50 агентский 5-минутный цикл прервался из-за
    перезапуска сессии оператора и был запущен заново; соседние замеры (21:46 и 21:56)
    отклонений не показали, накопительный счётчик 5xx за весь период — 0.

Отклонения от сценария (на результат не повлияли):

1. Сессия старого Plesk дважды истекала; старые задачи деактивированы в 20:42 вместо ≈ 20:35,
   после повторного входа владельца.
2. Node.js нового домена оказался заранее включён с document root `/httpdocs` и
   `app.js`, который сразу завершался. Настройки изменены на месте, document root — первым.
3. Внешние проверки под `smoke`-fence дали шесть отказов `AH01630`, и fail2ban временно
   заблокировал адрес оператора на 80/443 (панель 8443 оставалась доступна). При
   следующих fence-тестах ограничиться одним внешним запросом.
4. Задачи на новом сервере включены в 21:03, раньше ориентира ≈ 21:13: после `dns` PASS и
   smoke, до ближайшего outbox.
5. Раздел 6 п. 3 (реальный IP в audit) не выполнялся: audit пишется только для учётных
   записей персонала; остаётся опциональным входом владельца в `/admin`.

**Почтовые SRV.** `_imaps`, `_pop3s` и `_smtps` указывали на apex и после смены A стали
вести на новый сервер, где почты Hairshop Pro нет: там работает собственный почтовый
стек Plesk с самоподписанным сертификатом. Владелец утвердил новую цель — техническое имя
почтового хоста старого сервера (сертификат валиден), TTL 3600; остальные записи не
меняются. Изменено в 21:51: все три записи — `0 10 <порт> <технический хост>`, TTL 3600
(вес 10 вместо 0: в Plesk нет значения 0; при одной цели на сервис не влияет). В 21:52
оба NS отдают serial 2026121002 с новыми значениями, 1.1.1.1 и 8.8.8.8 — тоже. Другие
резолверы могут отдавать прежние SRV до 24 часов (прежний TTL 86 400).
Приложение от локальной почты нового сервера не зависит: SMTP идёт на старый сервер.
Почтовый сервис домена в новом Plesk включён и пока не отключается. В нём один ящик
`info@` (4 КБ), переадресаций, алиасов и автоответов нет; письма несуществующим
адресатам отклоняются. Отключать ли почтовую службу домена на новом сервере — отдельное
решение владельца.

Первичная эксплуатационная проверка после переноса принята владельцем 2026-12-10.

### Первый рабочий релиз (2026-12-11)

Первый деплой после переноса: PR #107 (выбор получателей маркетинговых рассылок),
`main` `5e36e350`, rollback SHA `c9ca8dda`. Выполнен агентом по SSH с согласия владельца
по порядку из [`deploy-plesk.md` §2](./deploy-plesk.md#2-деплой-релиза); `npm ci`,
`prisma generate`, миграции и изменения env не требовались. Время — UTC.

| Время | Шаг | Результат |
|---|---|---|
| 09:21:32 | `checkout --detach 5e36e350`, read-only `DATABASE_URL`, старт `build:plesk` | дерево чистое, read-only проверен |
| 09:21:35–09:23:44 | Частичная недоступность | JS-чанки главной — 500 (≈ 2 мин 10 с); HTML и `/api/health` — 200 |
| 09:29:04 | Сборка завершена (rc=0, 652/652 страниц), `touch tmp/restart.txt` | ошибок read-only 0, минимум свободной памяти ≈ 3,5 ГБ |
| 09:29:11–09:29:17 | Новый процесс, `/api/health` | 200, `db: ok`, первый ответ 3,6 с |

Итого 7 минут 45 секунд от checkout до рабочего health. Ошибок в журнале приложения нет,
откат не понадобился. Целевая приёмка в браузере под учётной записью администратора
(без отправки писем) — PASS: аудитория рассылки по умолчанию и ручной выбор получателей,
ответ нового API совпадает с серверным расчётом аудитории, промо-фильтры страницы
уведомлений переключают тип, предварительный расчёт рассылки без отправки.

### Суточная эксплуатационная проверка (2026-12-11)

Владелец принял результаты. Перенос на Linux/Plesk признан успешным, магазин стабилен
в штатном режиме, срочных вмешательств не требуется. Период статистики — с 10.12
21:00 до 11.12 21:00, текущие замеры — 11.12 в 23:30–23:34. Время в этом разделе
указано по Риге. Проверка проведена на чтение, SQL — в транзакции `READ ONLY`.

| Показатель | Исходное состояние | Результат | Статус |
|---|---|---|---|
| Магазин и Neon | Health HTTP 200, `db: ok`, 157 мс | Четыре пары запросов к магазину и health вернули 200, Neon — `db: ok`. С сервера TTFB магазина 156–224 мс, полный ответ 561–647 мс, health 256–631 мс | PASS |
| CPU и load average | Windows: 35–50% CPU | Linux, 3 vCPU: 288 пятиминутных отсчётов Plesk, доля времени вне idle в среднем **8,1%**, p95 **17,4%**, максимум **52,7%**. ≥35% в 8 интервалах, ≥50% в 2. Секундные замеры 4–21%, load 0,14 / 0,29 / 0,43 | PASS |
| RAM, swap и диск | ≈6,5 ГБ доступной RAM, без swap | Доступно 6,4–6,6 ГиБ из 7,9 ГиБ, swap отсутствует. На диске 61 ГиБ свободно, занято 22% | PASS |
| Passenger, Node.js и OOM | RSS ≈250 МБ при запуске, ≈596 МБ через 90 минут. В первичном окне OOM и перезапусков не было | Passenger 6.2.0 под Apache, один процесс Node.js. RSS 258–289 МиБ через 11–13 минут после деплоя, максимум процесса 339 МиБ. Счётчики OOM ядра и Apache — 0. Причина запуска Apache в 08:27 не установлена | WARN |
| HTTP и ошибки приложения | ≈31 800 запросов, 0 HTTP 5xx в первичном окне | Apache: 70 312 запросов, из них 68 412 × 200, 1 534 × 3xx, 331 × 4xx, 35 × 5xx. Nginx отдельно зарегистрировал 108 редиректов HTTP → HTTPS. Из 35 ошибок 33 × 500 пришлись на JS-чанки в окнах сборок, 2 × 504 — на `/_next/image` вне сборок. В журнале приложения 7 клиентских ошибок JavaScript | WARN |
| ModSecurity и fail2ban | 0 срабатываний ModSecurity в первичном окне. При переключении был временный бан адреса оператора | ModSecurity отклонил 67 запросов по правилу `210492`. fail2ban активен, число банов за сутки не подтверждено | WARN |
| GrinS, остатки | Два успешных запуска на Linux, сопоставлен 15 791 товар | 17 из 17 запусков с `rc=0`: 16 импортов, один штатный пропуск `snapshot_replay`, ошибок в `SyncRun` нет. Выгрузка от 22:00:45 импортирована запуском 22:20 | PASS |
| GrinS, клиенты | Последний импорт на Windows завершён, первый запуск на Linux назначен на 20:30 | В 20:30 импорт завершился с `rc=0`. Выгрузка от 19:30, 11 256 строк. Создана 1 запись, исправлений имени и телефона — 0. Один новый конфликт, 378 открытых всего, 1 190 записей пропущены по правилам импорта | PASS |
| Outbox и расписания | Первые запуски с `rc=0`, очередь пуста | 96 из 96 суточных запусков outbox с `rc=0`. В Neon: 0 ожидающих, обрабатываемых, зависших и ошибочных сообщений, 7 ранее отправленных. Расписания, ограничения по времени Риги и флаги соответствуют утверждённой конфигурации | PASS |

Первоначальная проблема с постоянной нагрузкой CPU по результатам первых суток
устранена. Сравнение с Windows ориентировочное из-за различий оборудования и трафика.
Ресурсов достаточно для наблюдавшейся нагрузки. Все три автоматические задачи
работают штатно. За сутки outbox не получил новых сообщений, поэтому результат
подтверждает работу расписания и состояние очереди. Новая доставка за это окно
не наблюдалась.

#### Плановые наблюдения

- **RSS Node.js.** Устойчивый рост по имеющимся замерам не выявлен. Суточной истории
  RSS отдельного процесса нет. Текущий процесс моложе исходного 90-минутного замера,
  а штатные деплои прерывают измерения. При следующем наблюдении нужен ряд RSS
  одного процесса между релизами.
- **5xx и ошибки браузера.** 33 ошибки на чанках относятся по времени к четырём
  окнам сборок. Ещё 6 таких ошибок отмечены в трёх окнах сборок после суточной
  отсечки. Два тайм-аута обработки изображений произошли 10.12 в 22:39:18,
  точная причина не установлена. При повторении сопоставить с тайм-аутами
  источника изображений. Причины семи клиентских ошибок не установлены.
- **Apache, Passenger и системные журналы.** Текущий Node.js стартовал в 23:19
  после штатного деплоя `c1ecdd7a`. Причина запуска Apache в 08:27 требует
  системного журнала. Журнал ядра, журнал и сокет fail2ban недоступны пользователю
  подписки. При очередной штатной проверке уточнить события по этим источникам.

### Расход Neon Compute: эксперимент с перезапуском (2026-12-29 … 2027-01-02)

**Итог: NO-GO по долгосрочной экономии.** Перезапуск production compute снизил размер
с 0,5 до 0,25 CU только на 59 часов. Задача закрыта, перезапуск не повторять.

С 12.12.2026 расход вырос примерно с 6 до 12 CU·ч в сутки. Единственный согласованный
перезапуск выполнен 29.12 в 05:05 (Рига), настройки не менялись: 0,25–8 CU.

| Показатель | До | После, 0,25 CU | С 31.12 16:13 |
|---|---|---|---|
| Выделено, CU | 0,5 | 0,25 (99,5% измеренных минут) | 0,5 |
| RAM, медиана, МиБ | 693 | 568 | 717 |
| CPU, медиана, ядра | 0,024 | 0,014 | 0,014 |
| Расход, CU·ч в сутки | ~12 | ~6 | ~11,9 |

- **Полнота.** За 72 часа есть 3782 из 4320 минут. 538 минут 30.12 потеряны: замер
  опоздал, а Neon хранит графики 3 дня.
- **Факт экономии за 72 часа:** около 14,6 CU·ч ($1,55 по $0,106 за CU·ч) с оценкой
  потерянных минут по 0,25 CU. После 31.12 16:13 экономии нет.
- **Потенциал**, если бы 0,25 CU держалось постоянно: около $19 в месяц. Не подтверждён.
- **Работа магазина.** Outbox (288), остатки GrinS (45) и клиенты GrinS (3) за 72 часа
  завершились с `rc=0`, рассылки — `idle`.

**Что известно о росте памяти 31.12 (время Риги)**

1. 11:00–11:05: всплеск до 2,09 CU и 1258 МиБ. После него RAM осталась на 634 МиБ
   вместо 567, хотя файловый кеш уменьшился с 552 до 514 МиБ.
2. 16:13: переход на 0,5 CU, RAM 635 → 706 МиБ и далее около 717. Это выше расчётного
   порога возврата к 0,25 CU (около 685 МиБ). Часть прироста может быть следствием самого
   увеличения размера.

**Причина не установлена.** Соединений было 2–3, записи строк и роста рабочего набора
не было, деплоев, сборок и операций Neon в эти моменты тоже. Ни один тип запросов
к сайту не выделяется на фоне обычной частоты. Скачок в 11:00 совпал с запуском outbox,
но остальные 287 запусков за период с всплесками не совпали (в потерянных
минутах всплески неизвестны). Сбор журналов PostgreSQL в Neon не включён, поэтому
процесс, занявший память, определить нельзя.

По решению владельца дополнительные исследования, повторные перезапуски и замер после
следующего релиза отменены.

### Приоритетные технические задачи

1. **Безопасный деплой с быстрым откатом.** Собирать и проверять релиз в отдельном
   рабочем каталоге, атомарно переключать Passenger на готовую сборку и сохранять
   предыдущую сборку для быстрого отката без пересборки. Сейчас `build:plesk`
   пересоздаёт `.next` в рабочем каталоге приложения. Это объясняет окна ошибок
   чанков во время деплоев, а сбой сборки требует восстановления каталога.
   Будущая задача требует отдельного плана с учётом настроек Node.js в Plesk,
   `.env.local`, cron и `tmp/restart.txt`. До согласования действует
   [текущий регламент деплоя](./deploy-plesk.md).

### Оставшиеся задачи после переноса

| Срок | Задача |
|---|---|
| до 2026-12-12 21:00 (минимум) | Старый экземпляр сохраняется: IIS-пул остановлен (Stop), vhost, env и сертификат не трогать, старые задачи деактивированы; удаление/перенастройка — только отдельным решением |
| до 2027-02-07 | Перевыпуск сертификата apex + `www` через HTTP-01 на новом сервере (ручной wildcard DNS-01 сам не продлится; назначение webmail не менять) |
| при первом входе | Владелец входит в `/admin` (MFA) — проверить, что audit фиксирует реальный внешний IP (раздел 6 п. 3) |
| решение владельца | Отложенные почтовые и DNS-задачи — раздел «Отложенные инфраструктурные задачи» |

### Отложенные инфраструктурные задачи

1. **Сертификат `mail.<domain>`.** Почтовый сервер старого хоста для этого имени отдаёт
   самоподписанный сертификат Plesk, истёкший 2025-06-22; валиден только сертификат
   технического имени. Клиенты, настроенные на `mail.<domain>`, получают предупреждение
   TLS. Нужен действующий сертификат с этим именем на почтовом сервере либо перевод
   клиентов на техническое имя.
2. **Нет независимого резервного DNS.** Оба авторитетных NS — один адрес старого
   сервера; при наблюдении отдельные UDP-запросы к нему завершались таймаутом. Отказ этого
   сервера останавливает разрешение всех имён домена, включая сайт на новом сервере.
   Нужен вторичный DNS на независимой площадке.
3. **Почтовая служба домена на новом сервере.** Включена (один ящик `info@`, без
   переадресаций); отключать ли её — решение владельца, до него не трогать.
4. **CNAME `lists.<domain>` → apex.** После смены A ведёт на новый сервер; оставить,
   перенацелить или удалить — решение владельца.
5. **Локальная DNS-зона Plesk расходится с публичной.** Плитка DNS домена в Plesk
   показывает «Domain is not resolvable». Проверка 2026-12-11: делегирование домена —
   NS старого сервера; публичные apex и `www` (CNAME на apex) указывают на новый сервер,
   сайт разрешается и с самого сервера (его resolver — провайдерский, не локальный BIND).
   Предупреждение — следствие внешнего (для Plesk) DNS: имена NS те же, но публично они
   ведут на старый сервер, а в зоне Plesk — на новый; кроме того, результат может
   оставаться от проверки до переключения A (Plesk повторяет её раз в сутки в
   daily-задаче, вручную перезапускает только администратор сервера). На сайт
   предупреждение не влияет. Отдельный риск: локальный DNS-сервер Plesk
   отвечает на внешние запросы по зоне домена, а она устарела относительно публичной:
   NS, `mail`, `webmail`, MX, SRV, SPF и DKIM указывают на новый сервер, а `ftp` — CNAME
   на apex, тогда как публично `ftp` ведёт на старый сервер (FTPS для GrinS). Пока делегирование
   не менялось, резолверы эту зону не запрашивают. Перед любой сменой NS или включением
   вторичного DNS зону сверить с публичной. Отключить ли DNS-службу домена в Plesk —
   решение владельца.
### Управление после переноса

- **Панель Plesk** — только по каноническому HTTPS-адресу: техническое имя сервера
  `*.plesk.page`, порт 8443 (адрес — в локальных заметках оператора, не в репозитории).
  По IP панель отдаёт ошибку сертификата; её не обходить.
- **Учётная запись панели — клиентская.** Доступно всё на уровне подписки и домена:
  Node.js (Restart App, NPM install, Run script, env), Scheduled Tasks (тот же
  crontab, что и `cron-tasks.sh`), Hosting Settings, Apache & nginx, DNS-зона домена,
  SSL/TLS, Logs, File Manager, Databases, FTP, Backup & Restore, Git, Mail, WAF и Imunify,
  SSH Terminal. Недоступно серверное администрирование: Tools & Settings, расширения,
  службы, обновления Plesk, firewall, `plesk bin`/`plesk daily` — это только администратор
  сервера или хостер.
- **Техническая диагностика — по SSH** (пользователь подписки, read-only по умолчанию,
  без sudo): логи, процессы, crontab, `task-logs`, сетевые и DNS-проверки.
- **Браузер (Claude in Chrome)** — для действий, которые есть только в панели, и для
  визуальной проверки магазина. Сессию панели открывает владелец; агент паролей не
  вводит и не хранит.
- **Отдельное согласование владельца** перед каждым из действий: деплой, Restart App и
  другие перезапуски, изменения конфигурации (Node.js env, hosting, crontab, задачи),
  DNS, SSL, почта, удаление данных или файлов. Согласование одного действия не
  распространяется на другие.

## 7. Короткий go/no-go checklist

- [ ] Tested SHA и Windows rollback SHA записаны; schema migration отсутствует либо вынесена из cutover.
- [ ] Linux production app собран отдельно от `staging-app`; Node 24, Passenger, startup file и pool проверены.
- [ ] Production env перенесён защищённо; имена сверены; `CLIENT_IP_SOURCE=passenger` задан в Plesk Node.js env (значение из `.env.local` `server.js` не видит: он читает переменную до загрузки env Next) и виден в процессе приложения.
- [ ] Сертификат apex + `www` валиден на новом vhost до DNS switch.
- [ ] Старый DNS TTL истёк, фактический TTL = 300; old/new DNS targets записаны вне репозитория.
- [ ] Inventory enabled tasks совпал с разделом 4; новые tasks установлены в crontab выключенными (`cutover-check.sh jobs`).
- [ ] Старые consumer tasks остановлены, активных runs/lock нет; source exporters остаются включены.
- [ ] Обратимый write-fence старого application pool/Node app подготовлен и проверен без остановки DNS; порядок rollback исключает одновременный запуск old/new web writers.
- [ ] New-fence `smoke` включён до Node.js и внешний запрос получает 403; флаги синхронизации нового сервера восстанавливаются только после Stop старого пула.
- [ ] Запись `ftp` указывает на старый сервер (FTP не переносится).
- [ ] FTPS/client preflight для tested SHA/env подтверждён без повторного полного теста.
- [ ] Новый health/TLS/storefront smoke через `--resolve` успешен.
- [ ] Роли назначены (раздел 6a): А выполняет шаги по SSH и в браузере, В — вход в панели и GO/NO-GO.
- [ ] Старый сервер гарантированно остаётся доступен минимум 48 часов.
- [ ] Однократный прогрев после включения Node.js выполнен (`cutover-check new`); webhook/`/api/v1` не режутся ModSecurity; FTPS проверен 2026-12-08 тем же env (раздел 6, «Открытые эксплуатационные вопросы»).

Любой незакрытый пункт — **NO-GO**.
