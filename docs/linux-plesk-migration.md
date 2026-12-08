# Перенос на Linux/Plesk: Node.js 24 LTS

Рабочий документ переноса `eshop02` с действующего Windows/IIS/Plesk (iisnode,
Node.js 22) на новый Linux/Plesk (Ubuntu 24.04, Phusion Passenger). Действующий
прод описан в [`deploy-plesk.md`](./deploy-plesk.md) и до переключения не меняется.
Хосты, логины и пути конкретного сервера в репозиторий не записываются.

Последующий production cutover, перенос env и Scheduled Tasks, DNS/SSL и rollback
описаны отдельно в [`linux-plesk-production-cutover.md`](./linux-plesk-production-cutover.md),
чтобы не дублировать технические решения этого документа.

## 1) Решение: Node.js 24 LTS (2026-12-08)

-   Новый сервер работает на **штатном Node.js 24 LTS** из Plesk Node.js extension
    (`/opt/plesk/node/24`). Node.js 22 на новый сервер **не устанавливается**.
-   Почему не 22: Plesk предлагает только 24/26/27; добавить 22 может лишь
    администратор Plesk. Установка в домашний каталог (tarball/nvm) не видна в
    интерфейсе Plesk, а nodenv-каталог `~/.nodenv/versions` Plesk может пересоздать —
    прод молча сменит рантайм. Кроме того, поддержка Node.js 22 заканчивается
    30.04.2027, Node.js 24 — в апреле 2028.
-   **Запрещено:** Node.js 27 (alpha) и любые не-LTS ветки для прода. Версия домена
    выбирается в Plesk (Node.js → Version) и хранится в `.node-version` корня приложения.
-   Совместимость по зависимостям: `engines.node` проекта `>=22.13.0`; в
    `package-lock.json` нет пакетов, чей `engines.node` исключает 24 (кроме
    `@img/sharp-win32-ia32`, который на Linux не ставится). Native-аддонов,
    привязанных к ABI Node, нет: `bcryptjs` — чистый JS, `sharp` и Next SWC — N-API /
    готовые бинарники под платформу.

**До завершения переноса не меняются:** `.nvmrc` (22.13.1), `engines`, Node 22 в
основных CI-джобах и на Windows/IIS-проде. После переключения DNS и стабилизации —
отдельным PR перевести `.nvmrc` и CI на 24 и убрать джобу-дубль.

## 2) CI

`quality.yml` → джоба **`node24-runtime`** (ubuntu-24.04, Node `24`, одноразовый
Postgres-сервис, без секретов). Выполняет только шаги, результат которых зависит от
версии Node: `npm ci`, `prisma generate`, unit- и integration-тесты, `prisma db push`
в сервисную БД, `npm run build:plesk`, запуск `server.js` (`NODE_ENV=production`,
`CLIENT_IP_SOURCE=passenger`) с проверкой `/api/health` и warm-up оптимизатора
изображений (`sharp`, ожидается `status=200`). Lint, typecheck, аудиты и
`prisma validate` от версии Node не зависят и остаются в `static-and-unit` (Node 22).

## 3) `server.js` под Passenger

-   **IP клиента — обязательно `CLIENT_IP_SOURCE=passenger`.** Без iisnode заголовка
    `x-iisnode-remote_addr` нет, и в режиме по умолчанию все клиенты получают IP
    `unknown`: общий бакет rate-limit входа/сброса пароля/форм на весь сайт. В режиме
    `passenger` доверяется только `!~Passenger-Client-Address` — защищённый заголовок
    Passenger (≥ 5.0.21; на сервере 6.2.0): запрос клиента с любым заголовком `!~`
    Passenger отклоняет. `X-Forwarded-For`, который Passenger дописывает, по-прежнему
    отбрасывается. Режим `passenger` безопасен только когда перед Node стоит
    Passenger: при прямом доступе к процессу (IIS, `npm start` без Passenger)
    этот заголовок может прислать клиент. **VERIFY ON SERVER:** на тестовом запуске убедиться, что в
    `AuthAuditEvent`/логах появляется реальный IP, а не `unknown` и не `127.0.0.1`
    (если Passenger стоит за Apache, а nginx проксирует в Apache, адрес клиента должен
    восстанавливаться штатно Plesk; проверить фактом).
-   `listen`: Passenger перехватывает первый `server.listen()` и подставляет свой
    сокет; `PORT`/`HOST` при этом игнорируются. Ветка named pipe (iisnode) не мешает.
    Строка `Next.js is listening on http://0.0.0.0:3000` в логе при этом формальна.
-   Warm-up `/_next/image` берёт адрес из `server.address()` (TCP или socket path);
    ошибка warm-up не фатальна, только `console.warn`.
-   `SIGTERM`/`SIGINT` → `server.close()` → выход. На Linux это реально работает
    (на Windows — нет, см. `deploy-plesk.md` §6).
-   `NODE_ENV=production` задаётся в Plesk (Application mode: production).
-   Startup file: `server.js`; Application root — каталог с `package.json`.
    Сборка: `npm ci` → `npx prisma generate` (postinstall-хука нет) →
    `npm run build:plesk`; миграции сборка не запускает.

## 4) Проверка FTPS и SMTP под Node.js 24 (без импорта и без писем)

Выполняется на новом сервере, Node 24, из корня приложения с заполненным `.env.local`
(production-значения FTPS/SMTP; `SYNC_PULL_ENABLED` не задан или `false`).
Обе проверки ничего не пишут в БД и на диск.

1.  **Сеть (до приложения):** исходящие порты FTPS (21 + пассивный диапазон
    сервера GrinS) и `SMTP_PORT`. Если FTPS-сервер GrinS ограничивает доступ по IP,
    сначала добавить адрес нового сервера в его allowlist.
2.  **FTPS:** `npm run verify:ftps` = `tsx scripts/verify-ftps-source.ts --source
    primary --manifest --no-save`. Одна FTPS-сессия, чтение export + manifest в
    память, проверка SHA/размера/свежести; Prisma не импортируется, файлы не
    сохраняются. Ожидается `RESULT: PASS` (exit 0). Ошибка TLS (`EPROTO`,
    `unsupported protocol`, `dh key too small`, проверка сертификата) — признак
    несовместимости OpenSSL 3.5 (Node 24) с сервером FTPS: фиксировать текст ошибки,
    не ослаблять TLS в коде без отдельного решения.
3.  **SMTP:** `nodemailer` `transporter.verify()` с той же конфигурацией, что в
    `lib/mailer.ts` (host/port/secure/requireTLS/auth из `SMTP_*`): соединение,
    EHLO, STARTTLS/TLS, AUTH, QUIT — письмо не отправляется. Одна команда:

    ```sh
    node --env-file=.env.local -e "
    const n=require('nodemailer'); const s=process.env.SMTP_SECURE==='true', i=process.env.SMTP_IGNORE_TLS==='true';
    n.createTransport({host:process.env.SMTP_HOST,port:Number(process.env.SMTP_PORT??587),secure:s,
      auth:{user:process.env.SMTP_USER,pass:process.env.SMTP_PASS},requireTLS:!s&&!i,ignoreTLS:i,
      connectionTimeout:15000,greetingTimeout:15000,socketTimeout:30000})
     .verify().then(()=>console.log('SMTP verify: OK'),e=>{console.error('SMTP verify: FAIL',e.code,e.message);process.exit(1)})"
    ```

    Ожидается `SMTP verify: OK`. Вывод не содержит секретов; `.env.local` не печатать.
4.  Результаты (дата, версия Node, PASS/FAIL, текст ошибок без секретов) записать в
    раздел 6 этого документа.

## 5) Открытые вопросы до первого запуска

-   Память: 7.9 GiB без swap; `next build` на 3 vCPU + число процессов Passenger.
    Ограничить пул (1–2 процесса) и проверить пик памяти сборки на сервере.
-   SSL для production-домена: предпочтительно выпустить до DNS switch через
    DNS-01; технический домен остаётся для предварительной проверки. Вариант
    HTTP-01 после switch и его риск описаны в production cutover runbook.
-   Production cutover и Scheduled Tasks: см.
    [`linux-plesk-production-cutover.md`](./linux-plesk-production-cutover.md); задачи
    создаются выключенными и включаются только после fence старого Windows scheduler.

## 6) Журнал проверок

| Дата | Что | Результат |
|---|---|---|
| 2026-12-08 | `npm ci`, `prisma generate`, typecheck, lint — Linux-контейнер `node:24.23.0` (npm 11.21.3) | PASS |
| 2026-12-08 | unit (4417) / integration — там же | PASS; 1 таймаут PGlite-теста `lib/sync/manual-price-query.test.ts` (лимит 5 с) под полной нагрузкой контейнера, отдельно 2.8 с (Node 22: 2.4 с) — не связан с Node 24 |
| 2026-12-08 | `prisma db push` + `npm run build:plesk` (локальный Postgres 17) | PASS, 112 с; предупреждения сборки те же, что на Node 22 |
| 2026-12-08 | `sharp` 0.35.5 (libvips 8.18.7) | загружается; `/_next/image` → 200 `image/webp`, warm-up `status=200` |
| 2026-12-08 | `server.js` (`NODE_ENV=production`, `CLIENT_IP_SOURCE=passenger`) | старт, `/api/health` → `db: ok` (PrismaPg), `/lv` → 200, `SIGTERM` → штатное закрытие |
| 2026-12-08 | Сервер: `npm ci` / `prisma generate` / `npm run build:plesk`, Node 24.23.0, npm 11.21.3, `main` 854861ad | PASS: 253 с / 7 с / 422 с (651 страница, 2 воркера); пик суммарного RSS ≈ 3.0 GiB, минимум MemAvailable ≈ 4.2 GiB — без swap запас есть |
| 2026-12-08 | Сервер: `server.js` на `127.0.0.1` (без Passenger), staging-ветка Neon | `/api/health` → `db: ok` (PrismaNeon, wss), `/lv` и каталог → 200, warm-up `status=200`, SIGTERM → закрытие |
| 2026-12-08 | Стенд через Passenger (Plesk Node.js 24.23.0, Proxy mode, Smart static выкл.), подробности §7 | PASS: холодный старт 19 с, затем health/главная/каталог/товар/`/_next/image` (webp) → 200; без пароля 401; реальный IP клиента в `AuditLog`, подмена `X-Forwarded-For`/`X-Real-IP`/`!~Passenger-Client-Address` не проходит |
| 2026-12-09 | Функциональная приёмка staging: клиентская часть владельцем; админка, MFA, загрузка изображений и ModSecurity — браузерной автоматизацией ChatGPT | PASS (подробности §7) |
| 2026-12-09 | Сервер: FTPS / SMTP — только соединение и TLS, без входа (Node 24.23.0, OpenSSL 3.5.9) | PASS: SMTP 465 — TLS 1.3, сертификат валиден; FTPS 21 `AUTH TLS` — TLS 1.2, сертификат валиден только для технического hostname старого сервера; 587 и 990 недоступны. Подробности и следствия — `linux-plesk-production-cutover.md` §6 |
| — | `npm run verify:ftps` и SMTP `transporter.verify()` с учётными данными (§4) | не выполнялось: нужны production-значения; выполняется как preflight cutover |

## 7) Staging-стенд на новом сервере

Изолированный стенд для первой выкладки до переноса прода. Конкретные имена хостов,
пути и учётные данные — вне репозитория (память проекта / локальный файл владельца).

**Размещение.** Отдельный каталог приложения `~/staging-app` (клон `main`, вне
`httpdocs`), отдельный технический домен `<staging-domain>` (wildcard-имя Plesk
`*.plesk.page`, DNS прода не меняется). Document root — **только** `staging-app/public`:
при document root = каталогу приложения nginx отдал бы `.env.local` и исходники.
Версия Node выбирается в Plesk (`.node-version` = `24` в корне приложения).

**БД.** Временная ветка Neon от production со сроком жизни 7 дней и отдельной ролью,
созданной только на ветке (её нет в production, поэтому учётные данные стенда к проду
не подходят). Ветка обезличена одной транзакцией до первого запуска приложения:

-   удалены: сессии, токены сброса пароля / MFA-челленджи, приглашения и их доставки,
    rate-limit, заявки на доступ, сообщения контакт-формы и менеджеров, `AuditLog`
    (append-only триггер отключался только внутри транзакции на ветке), outbox писем,
    уведомления, подписки на товары, API-ключи и webhooks компаний;
-   из `KeyValueSetting` удалены подписчики рассылки, marketing opt-out/offer,
    сертификаты заявок, снимки слияния аккаунтов, состояние/конфликты синка клиентов
    GrinS, pending-импорт и запросы операций GrinS, маркер `grins-deployment-environment`
    (операторские GrinS-скрипты на стенде не пройдут проверку окружения), реестр
    отозванных карт, lock синка;
-   заменены синтетикой: email (`user-<hash>@example.test`), имена, телефоны, адреса,
    реквизиты компаний, номера карт (900000+, сквозное соответствие User↔Company),
    пароли (одинаковый неиспользуемый хеш), MFA-секреты сброшены, `pkLast3` и
    checkout-профили очищены, данные получателей в заказах, авторы отзывов, заметки;
-   сохранены без изменений: товары, цены, остатки, бренды, категории, медиа, промо,
    заказы (состав/суммы/статусы), бонусные движения, связи по id;
-   добавлены тестовые клиент и администратор (`@example.test`); пароли — у владельца.

Проверка после обезличивания: поиск email/телефонов по всем текстовым и JSON-колонкам
(остались только контакты производителей в каталоге и адрес самой компании),
маркер стенда, роль и тестовые учётки отсутствуют в production.

**Окружение (`.env.local`, 600, секреты сгенерированы на сервере).** Свои
`NEWSLETTER_UNSUB_SECRET` и `MFA_ENCRYPTION_KEY`; `SMTP_HOST=smtp.invalid` (любая
отправка падает и логируется); Paysera/PayPal пусты, `PAYSERA_CHECKOUT_ENABLED=false`;
Turnstile пуст; `SYNC_PULL_ENABLED=false`, `GRINS_FTPS_*` пусты, catalog/taxonomy sync
выключены; admin/API-токены пусты; Scheduled Tasks/cron для стенда не создаются.
`CLIENT_IP_SOURCE=passenger` задаётся в Plesk (Node.js → Custom environment variables):
`server.js` читает его до загрузки `.env.local`.

**Доступ.** В подписке без поля «Additional nginx directives» защита ставится
самостоятельно: `public/.htaccess` (локальный файл, в `.git/info/exclude`) —
Apache Basic Auth (`AuthUserFile` вне document root) для всего домена, кроме
`/.well-known/acme-challenge/`, и `Header always set X-Robots-Tag "noindex, nofollow,
noarchive"`. Работает потому, что в Plesk включён Proxy mode (nginx → Apache, Passenger
в Apache): Apache проверяет доступ и для маршрутов приложения, и для статики — при
Smart static files processing nginx отдаёт файл только после разрешения Apache.
Проверено без пароля: `/`, статика (`.jpg/.png/.svg`, каталоги), маршруты → 401,
`/.htaccess` → 403; с паролем — 200. Статику при Smart static отдаёт nginx без
заголовков Apache, поэтому `X-Robots-Tag` на ней есть только при выключенной обработке
статики nginx (индексации без пароля и так нет — 401). Proxy mode не выключать: без
него `.htaccess` не действует. `git clean` удалит `.htaccess` — после него восстановить.
Node.js включается в Plesk только после проверки, что без пароля отдаётся 401.
Smart static files processing на стенде выключен: всю статику отдаёт Apache, и
`X-Robots-Tag` есть на всех ответах с паролем (на ответах 401 его нет — они и так не
индексируются).

**Включение Node.js в Plesk 18.0.82 (расширение Node.js 2.7.0).** Кнопка «Get Started»
открывает мастер «Deploy a Node.js app» (Git-репозиторий или ZIP). Для уже собранного
каталога мастер не используется: его шаг **Prepare удаляет всё содержимое каталога
приложения** (включая `.env*`, `node_modules` и сборку), а «Auto-configure» перезаписывает
настройки хостинга, включая startup file, и сам запускает установку и сборку. Нужна
ссылка **«Skip to Node.js settings»** на экране мастера → обычные настройки:
Node.js 24.x, npm, Application Root `/staging-app`, Document Root `/staging-app/public`,
Application Startup File `server.js`, Application Mode `production`, переменная
`CLIENT_IP_SOURCE=passenger` → **Enable Node.js**. «NPM install», «Run script»,
«Auto-configure» не нажимать. Если ссылки нет, администратор сервера может отключить
мастер в `panel.ini`: `[ext-nodejs] projectWizardEnabled = false`. Через SSH без root
включить нельзя (`plesk bin`/`plesk ext` — только root).

**Проверка через Passenger (2026-12-08, без пересборки).**

-   Старт: первый запрос поднимает `Passenger NodeApp` за ≈ 19 с (из них ≈ 9 с —
    пробуждение ветки Neon); в `nodejs.log` — `Next.js is listening` и
    `Image optimizer warm-up: status=200`. Ошибок в логах нет.
-   Без пароля (с сервера и извне): `/`, `/lv`, каталог, `/api/*`, `/_next/image`,
    статика → 401; `/.env*` и `/.htaccess` → 403 (ModSecurity). HTTP → HTTPS 301.
-   С паролем: `/api/health` → `db: ok` (ветка стенда), `/`, `/lv`, `/en`, каталог,
    карточка товара → 200; `/_next/image` → `image/webp`, повтор — `x-nextjs-cache: HIT`;
    `robots.txt`, `sitemap.xml` → 200.
-   IP: неудачный вход тестового администратора пишет `auth.admin_login_rejected` с IP
    клиента — внешний запрос записан с реальным IP, запрос с подменой `X-Forwarded-For`,
    `X-Real-IP` и `!~Passenger-Client-Address` — тоже с реальным. Через nginx заголовок
    `!~…` отбрасывается; напрямую в Apache (`127.0.0.1:7081`) Passenger отвечает 400, до
    приложения запрос не доходит.
-   Ресурсы: один процесс приложения, RSS ≈ 230 MiB после прогрева (пик ≈ 450 MiB при
    первых страницах), в простое CPU ≈ 0; у сервера свободно ≈ 6.8 GiB.
-   Сертификат стенда пока самоподписанный Plesk; Let's Encrypt выпускается в
    «SSL/TLS Certificates» после открытия 80/443 (путь ACME в `.htaccess` открыт).

**Функциональная приёмка (2026-12-09) — PASS.** Владелец проверил клиентскую часть
(вход тест-клиента, витрина и каталог, без оплаты); ChatGPT браузерной автоматизацией
проверил админку: вход администратора с первичной настройкой и подтверждением MFA,
редактирование товара, загрузку и удаление изображения, открытие заказов и клиентов.
Пароли тестовых учёток и Basic Auth перед приёмкой ротированы. В журнале
домена за время приёмки ModSecurity не блокировал ни одного запроса браузера; все
срабатывания — сканеры (`/.env*`, `/.git/*`, `/.svn/*`) и один служебный запрос curl:
правило Comodo `217200` («POST request missing Content-Length Header») вернуло 403 на
POST без тела и без `Content-Length`. Браузер такой заголовок отправляет, поэтому UI не
затронут; серверные клиенты с `Transfer-Encoding: chunked` или пустым POST без
заголовка будут заблокированы.

**Обновление стенда.** `git pull` → `npm ci` → `npx prisma generate` →
`npm run build:plesk` (Node из `/opt/plesk/node/24/bin`) → «Restart App» в Plesk
(или `touch tmp/restart.txt`; каталога `tmp/` в клоне нет — создать).
Миграции на ветку — только отдельным решением.

**Срок ветки.** По истечении 7 дней ветка удаляется; для продолжения — новая ветка тем
же порядком (создание → роль → обезличивание → проверки → `DATABASE_URL` → restart).
