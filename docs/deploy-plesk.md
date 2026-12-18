# Deploy: Linux Plesk (Passenger)

Действующий регламент деплоя `eshop02` в production. С 2026-12-10 production Hairshop Pro
работает на Linux Plesk под Phusion Passenger. Технические решения по Node.js 24,
Passenger и client IP описаны в [`linux-plesk-migration.md`](./linux-plesk-migration.md),
ход и итоги переноса — в [`linux-plesk-production-cutover.md`](./linux-plesk-production-cutover.md),
фоновые задачи — в [`production-runbooks.md`](./production-runbooks.md#фоновые-задачи-на-linuxplesk-после-переноса).
Прежний Windows/IIS (iisnode) runbook больше не действует; он остаётся в истории Git этого файла.

Хосты, учётные записи, IP-адреса и абсолютные пути сервера в репозиторий не записываются:
ниже `<APP_ROOT>` — корень приложения (каталог с `package.json` и `.env.local`).

## 1) Как устроен production

-   **Рантайм:** Node.js 24 LTS из Plesk Node.js extension (`/opt/plesk/node/24`),
    Application mode `production`, startup file `server.js`. Сокетом управляет Passenger,
    `HOST`/`PORT` не задаются.
-   **Код (с 2026-12-14):** startup `<APP_ROOT>/server.js` — постоянный загрузчик
    (`passenger-start.cjs`), он запускает релиз, на который указывает
    `<APP_ROOT>-deploy/current` (`<APP_ROOT>-deploy/releases/<RELEASE_ID>`). Сам `<APP_ROOT>` —
    прежний git-клон: его `.env.local` общий для релизов, его checkout хранится для отката
    первого перехода. Интеграция Plesk Git не настроена.
-   **Не использовать** Plesk Node.js → Deployment → Redeploy: он выполняет `npm ci` и
    `npm run build` без `git fetch`/`checkout`, то есть пересобирает старый код и
    переустанавливает `node_modules`.
-   **Перезапуск** = `touch <APP_ROOT>/tmp/restart.txt` (это же делает Restart App в Plesk).
    Каталог `tmp/` не в Git, поэтому `git status` показывает `?? tmp/`; это ожидаемо.
-   **Кто деплоит:** владелец или агент, но только с явным согласованием владельца на
    конкретный релиз. Согласование одного релиза не распространяется на следующий.

## 2) Деплой релиза

**С 2026-12-14 не применяется:** production работает из каталога релизов, деплой — только по
разделу 2a. Раздел сохранён для истории и для пункта «Перед деплоем» (миграции, env). Порядок проверен на первом рабочем релизе 2026-12-11 (PR #107, итоги — в
[`linux-plesk-production-cutover.md`](./linux-plesk-production-cutover.md#первый-рабочий-релиз-2026-12-11)).

### Перед деплоем

1.  Целевой SHA — merge-коммит в `main` с зелёным CI. Rollback SHA — текущий HEAD
    сервера (`git rev-parse HEAD` в `<APP_ROOT>`); записать оба.
2.  По diff между ними определить дополнительные шаги (по умолчанию не нужны):
    -   изменились `package.json`/`package-lock.json` → `npm ci`, затем `npx prisma generate`
        (postinstall-хука нет);
    -   изменилась `prisma/schema.prisma` → `npx prisma generate`;
    -   есть новые `prisma/migrations/` → отдельно согласованный шаг
        `npm run db:migrate:deploy` до сборки, со своим планом отката;
    -   новые или изменённые env → в Plesk Node.js env и/или `.env.local` до сборки
        (`NEXT_PUBLIC_*` попадают в bundle при сборке).
3.  Время — с минимальной нагрузкой: сборка идёт на месте и вызывает частичную
    недоступность (раздел «Окно деградации»).

### Шаги (SSH, пользователь подписки)

```sh
cd <APP_ROOT>
git status --porcelain                  # ожидается только '?? tmp/'
git rev-parse HEAD                      # rollback SHA
git fetch origin main
git merge-base --is-ancestor <TARGET_SHA> FETCH_HEAD && echo target-in-main
git diff --stat HEAD <TARGET_SHA> -- package.json package-lock.json prisma/
umask 022                               # nginx читает public/ напрямую: файл 0600 отдаёт 403
git checkout --detach <TARGET_SHA>
export PATH=/opt/plesk/node/24/bin:$PATH NEXT_TELEMETRY_DISABLED=1
```

**Сборка с read-only доступом к БД.** `build:plesk` запускает только `next build --webpack`
(без миграций и без `prisma generate`), но при сборке страницы могут читать БД. Поэтому
`DATABASE_URL` подменяется только в процессе сборки: прямой endpoint Neon (без `-pooler`)
и startup-параметр `default_transaction_read_only=on`. Любая попытка записи уронит сборку,
а не изменит данные. `.env.local` только читается: Next и Prisma не перезаписывают уже
заданную переменную процесса. URL на экран и в журнал не выводится.

```sh
# source в текущем shell; прерывается, если в URL уже есть options=
raw=$(grep -m1 -E '^DATABASE_URL=' .env.local | cut -d= -f2- | tr -d '\r')
raw=${raw#\"}; raw=${raw%\"}; raw=${raw#\'}; raw=${raw%\'}
case "$raw" in *options=*) echo "abort: options already set"; return 1;; esac
ro=${raw/-pooler./.}
case "$ro" in *\?*) ro="$ro&";; *) ro="$ro?";; esac
export DATABASE_URL="${ro}options=-c%20default_transaction_read_only%3Don"
unset raw ro
```

При желании до сборки проверить сессию драйвером приложения (`@neondatabase/serverless`):
`SHOW transaction_read_only` = `on`, `CREATE TEMP TABLE` отклоняется.

```sh
setsid nohup npm run build:plesk > <PRIVATE_LOG_DIR>/build.log 2>&1 < /dev/null &
# дождаться завершения и кода 0, затем сразу:
touch tmp/restart.txt
```

`setsid nohup` нужен, чтобы ≈ 7–8-минутная сборка пережила обрыв SSH. Журнал сборки и
служебные скрипты держать в приватном временном каталоге вне `<APP_ROOT>` и удалить
после релиза.

### После перезапуска

1.  `GET /api/health` — `200`, `status: ok`, `db: ok`; первый ответ после холодного
    старта занимает несколько секунд.
2.  `git rev-parse HEAD` на сервере = целевой SHA.
3.  Целевая приёмка изменения — skill `production-check`: минимальные проверки
    затронутой поверхности, журнал приложения за окно деплоя без ошибок.

### Окно деградации

Сборка пересоздаёт `.next` в рабочем каталоге, пока старый процесс продолжает обслуживать
запросы. В начале сборки старые JS-чанки пропадают: HTML и `/api/health` отвечают 200,
но страницы без JS не работают (2026-12-11 — около 2 минут 10 секунд). После `touch` новый
процесс поднимается за секунды. Поэтому сборку не прерывать, перезапуск — сразу после
успешной сборки. Сборка вне рабочего каталога, переключение готового релиза и быстрый
откат внесены в [приоритетные технические задачи](./linux-plesk-production-cutover.md#приоритетные-технические-задачи).

### Откат

-   **Сборка упала:** рабочий `.next` уже испорчен, поэтому откат обязателен сразу:
    `git checkout --detach <ROLLBACK_SHA>`, та же read-only сборка, `touch tmp/restart.txt`,
    health.
-   **Ошибка после перезапуска:** тот же порядок шагов с rollback SHA. Откат миграций в этот
    порядок не входит: релиз с миграцией откатывается по своему плану.
-   Откат занимает столько же, сколько сборка (≈ 8 минут), с тем же окном деградации.

## 2a) Сборка вне production и переключение релиза

**Действующий порядок с 2026-12-14** (первый переход на каталоги релизов выполнен, итоги — в
[`tasks/safe-deployment.md`](./tasks/safe-deployment.md#первый-production-переход)). Раздел 2
больше не применяется. На production-сервере и на staging Plesk (та же машина) сборку не
запускать.

**Сборочный стенд.** Docker Desktop оператора, образ из `scripts/plesk/worker/Dockerfile`:
Ubuntu 24.04 (зафиксированный digest) и Node.js той же версии, что на Plesk (сверка SHA-256
дистрибутива). Контейнер одноразовый, постоянно ничего не работает. При смене Node.js на
сервере обновить `NODE_VERSION`/`NODE_SHA256` в Dockerfile и тег в `build-worker.mjs`.

**Сборочный env** — приватный файл вне репозитория: `DATABASE_URL` роли `hairshop_build_ro`
(прямой endpoint без `-pooler`, `options=-c%20default_transaction_read_only%3Don`) и все
`NEXT_PUBLIC_*` с теми же значениями, что в production env. Других секретов в нём нет. Роль
читает только таблицы, столбцы и ключи `KeyValueSetting` (RLS), нужные prerender (перечень и SQL — в
[рабочем документе](./tasks/safe-deployment.md#read-only-роль-сборки)).

1.  Целевой SHA — merge-коммит в `main` с зелёным CI, rollback = активный релиз
    (`node <APP_ROOT>-deploy/bin/release.mjs <APP_ROOT> cwd`; `release.sh` команду `cwd` не принимает). Миграции и env — по разделу 2 «Перед деплоем», до сборки.
    Время активации — вне запусков stocks (`:20`) и импорта клиентов (20:25–21:05 по Риге),
    без запланированных рассылок в пределах ±30 минут: `activate` ждёт задачи не дольше
    60 секунд и при занятом lock завершается без переключения.
2.  На машине оператора, из клона репозитория:

    ```sh
    node scripts/plesk/build-worker.mjs <FULL_SHA> <PRIVATE_BUILD_ENV> <OUTPUT_DIR>
    ```

    Печатает `ARTIFACT <RELEASE_ID> <SHA256>`. В `<OUTPUT_DIR>`: `<RELEASE_ID>.tar.gz`,
    `<RELEASE_ID>.operator.tar.gz` (операторские скрипты того же SHA) и `<RELEASE_ID>.sha256`.
    Prerender идёт в два воркера (`HAIRSHOP_BUILD_WORKERS`, 1–4): каждый держит свой пул
    соединений с production-БД: при первой сборке и после изменения числа воркеров следить
    за числом сессий роли и нагрузкой Neon (пик до 20). Сборка останавливается, если в `.next` попал URL или пароль
    сборочной БД.
3.  Передать оба архива по SSH в приватный входящий каталог `<APP_ROOT>-deploy/incoming`
    (mode `0700`) под именем `*.part`, сверить `sha256sum` с файлом `.sha256`, затем
    `chmod 0400` и `mv -T` на окончательное имя. Операторские скрипты распаковать в
    `<APP_ROOT>-deploy/bin`.
4.  На сервере (`setsid nohup`, журнал в приватном каталоге):

    ```sh
    bash <APP_ROOT>-deploy/bin/release.sh <APP_ROOT> import-artifact <ARCHIVE> <FULL_SHA> <SHA256>
    bash <APP_ROOT>-deploy/bin/release.sh <APP_ROOT> activate https://<DOMAIN> <RELEASE_ID>
    ```

    Импорт не трогает обслуживающий релиз. `activate` ждёт фоновые задачи, переключает
    `current`, перезапускает приложение и проверяет health, ID релиза, витрину и JS/CSS
    обеих версий. При провале сам откатывает. После обрыва — `release.sh <APP_ROOT> recover
    https://<DOMAIN>`. Задача, запущенная во время переключения, отложена (код 75 в её
    журнале). Отложенный импорт клиентов запустить вручную: `run-task.sh clients now`;
    stocks, outbox и рассылки догоняют следующим плановым запуском.
5.  Целевая приёмка — skill `production-check`. Повторная проверка обслуживающего релиза без
    блокировок: `release.sh <APP_ROOT> check https://<DOMAIN>`. Ручной откат без сборки:
    `release.sh <APP_ROOT> rollback https://<DOMAIN> <PREVIOUS_ID>`. В отличие от
    `activate`, он не требует исправности текущего релиза и разрешён после неудачного
    перехода. Если цель не прошла проверку, `rollback` возвращает заменяемый релиз, когда тот
    прошёл предварительную проверку (до 10 секунд). Иначе `current` остаётся на цели, задачи
    отложены: `recover https://<DOMAIN> 120` повторяет проверку с большим сроком. `rollback` на
    ID текущего релиза при незавершённом журнале проверяет его и снимает журнал. Пока идёт фоновая
    задача, `rollback` ждёт 60 секунд и пишет причину отказа; срок —
    `HAIRSHOP_JOB_DRAIN_SECONDS`.

**Файлы `data/`.** Каждый релиз — отдельный каталог. Восстановление конфигурации из резервной
копии в админке пишет `data/*.json` в каталог обслуживающего релиза. Эти файлы не переходят в
следующий релиз и в релиз отката. Настройки, хранящиеся в `KeyValueSetting`, не затрагиваются.
После такого восстановления повторить его на новом релизе или перенести изменения в репозиторий.

## 3) Переменные окружения

Источник полного списка — `.env.example`. Ниже — назначение ключей. Приложение видит
Plesk Node.js env и `.env.local`; фоновые задачи (crontab) читают только `.env.local`.
`CLIENT_IP_SOURCE` задаётся только в Plesk Node.js env: `server.js` читает его до загрузки
`.env.local`. Изменение env вступает в силу после перезапуска, без пересборки — кроме
`NEXT_PUBLIC_*`, которые требуют сборки.

### Обязательные для запуска production

| Переменная | Зачем |
|---|---|
| `DATABASE_URL` | Neon Postgres: рантайм и явная операторская команда `npm run db:migrate:deploy`; обычная сборка миграции не запускает |
| `NEXT_PUBLIC_SITE_URL` | canonical/OG/JSON-LD/robots/sitemap; без него в production `lib/site-url.ts` **бросает исключение** |
| `NODE_ENV=production` | задаётся Application mode; переключает secure-cookie флаг, CSP (`upgrade-insecure-requests`, HSTS), режим Next.js |
| `CLIENT_IP_SOURCE=passenger` | IP клиента для rate limit, Turnstile и аудита из защищённого заголовка Passenger. Значение по умолчанию `iisnode` осталось от Windows и в production дало бы всем клиентам IP `unknown`. Неизвестное значение останавливает `server.js` при старте |
| `NEWSLETTER_UNSUB_SECRET` | подпись ссылок отписки от рассылки и ссылки отказа от приглашений (`lib/newsletter-store.ts`, `lib/invitation-suppression.ts`). Независимое случайное значение ≥ 32 байт (`openssl rand -hex 32`), не переиспользовать другие секреты. Без него в production приглашения (массовые, одобрение заявки, самоактивация карты) и рассылки отвечают **503** и ничего не создают; ссылки отписки/отказа отвечают 503. Смена значения делает недействительными ранее выданные ссылки отписки и отказа |

### Обязательные только для конкретных функций

| Переменная | Функция |
|---|---|
| `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASS`, `SMTP_FROM` | письма (регистрация, инвойсы, уведомления, контактная форма) |
| `SMTP_SECURE`, `SMTP_IGNORE_TLS` | опциональные модификаторы транспорта SMTP |
| `CONTACT_TO` | обязательный production-адрес для заявок с контактной формы; fallback на `SMTP_USER` отсутствует |
| `NEXT_PUBLIC_TURNSTILE_SITE_KEY` + `TURNSTILE_SECRET_KEY` | anti-spam на чекауте/контакте/заявках. **Оба или ни одного** — частичная настройка бросает ошибку (`lib/turnstile-server.ts`) |
| `MFA_ENCRYPTION_KEY` | шифрование TOTP-секретов (AES-256-GCM); без него включение MFA сломано; не ротировать |
| `PAYSERA_PROJECT_ID`, `PAYSERA_CLIENT_ID`, `PAYSERA_CLIENT_SECRET` | Paysera Checkout Modern |
| `PAYSERA_CHECKOUT_ENABLED` | `true` — Paysera виден в чекауте и выдаёт новые ссылки; любое другое значение/отсутствие — скрыт, API отвечает `payment_method_unavailable`. Webhook работает всегда. Включать только для live-проекта Paysera |
| `BUY_X_GET_Y_ENABLED` | `true` разрешает включать и применять акции «Товар в подарок»; при любом другом значении или без него доступны только неактивные черновики. Не включать до выпуска этапа 2 ([`tasks/gift-promotions.md`](./tasks/gift-promotions.md)) |
| `PAYPAL_CLIENT_ID`, `PAYPAL_CLIENT_SECRET`, `PAYPAL_API_BASE` | PayPal Orders v2 REST |
| `PAYPAL_WEBHOOK_ID` | верификация подписи `/api/webhooks/paypal` |
| `GRINS_FTPS_*`, `GRINS_STOCK_*`, `GRINS_CLIENTS_*`, `SYNC_ALERT_EMAIL` | синхронизация с GrinS (stocks-only и импорт клиентов); состав и флаги — `.env.example` и cutover runbook §3 |

### Optional (есть безопасный дефолт/деградация)

| Переменная | Поведение без неё |
|---|---|
| `ADMIN_SETUP_TOKEN` | без него — свой контроль доступа внутри роута (не блокер) |
| `ADMIN_API_TOKEN` | доп. заголовок `X-Admin-Token` для `/api/admin/orders/send-invoice`; без него остаётся штатная admin-сессия/permission-проверка |

### Не нужны в production

-   Development/test: `SEED_ADMIN_EMAIL`, `SEED_ADMIN_PASSWORD`, `MAILPIT_API_URL`, `LOAD_*`,
    `SHOT_BASE_URL`, `ERP_BENCH_ITERATIONS`, `ERP_PARSE_P95_BUDGET_MS`, `RESTORE_*`,
    `BACKUP_FILE`, `BACKUP_DIR` (backup/restore — [`production-runbooks.md`](./production-runbooks.md)),
    `PLAYWRIGHT_*`, `CI`.
-   `HOST`, `PORT`: сокетом управляет Passenger.
-   `VERCEL_URL`, `VERCEL_ENV`, `VERCEL_OIDC_TOKEN`: используются только как fallback вне
    production или не читаются кодом.

Реальные значения секретов в репозиторий не добавляются — только имена и пояснения.

## 4) Прочие требования рантайма

-   **`sharp`** — production-зависимость для `next/image`; бинарник платформенный, поэтому
    `node_modules` ставится `npm ci` на самом сервере и не копируется с другой машины.
-   **HTTPS** обязателен: session-cookie выставляются с `Secure` при `NODE_ENV=production`.
    Сертификаты — Plesk SSL/TLS; сроки перевыпуска — cutover runbook, «Оставшиеся задачи».
-   **Диск:** приложение во время работы файлы не пишет (медиа — в Neon, `MediaAsset`);
    запись нужна только `.next` при сборке и `tmp/restart.txt`.
-   **Neon:** рантайм работает через `@prisma/adapter-neon` + WebSocket (исходящий 443).
    `npm run db:migrate:deploy` через `prisma.config.ts` идёт на direct endpoint
    (обычно TCP 5432) — доступ с сервера проверить перед первым релизом с миграцией.
