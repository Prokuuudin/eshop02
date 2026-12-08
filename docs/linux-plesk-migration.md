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
| — | FTPS / SMTP на новом сервере (§4) | не выполнялось |
