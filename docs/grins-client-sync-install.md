# Синхронизация клиентов GrinS → Hairshop Pro: установка, деплой, приёмка, откат

Рабочий документ задачи: `docs/tasks/grins-client-sync.md`. Общий runbook экспортёра:
`docs/grins-pro-exporter-runbook.md` (требования к машине, права, Credential Manager — те же).

Каждый шаг ниже выполняется **только после разрешения владельца**. Порядок важен: сначала деплой
кода Pro с выключенной синхронизацией, затем экспортёр, затем пробный read-only прогон Pro и только
потом включение.

## 0. Что меняется и что нет

- На компьютере GrinS появляется **отдельная копия** экспортёра 1.2.0 в своей папке со своим
  конфигом, данными, логами и отдельной задачей Планировщика. Установленный товарный экспортёр
  (1.1.0) и его задача **не трогаются**.
- В Pro — новый скрипт `npm run sync:clients:scheduled` и отдельная задача Plesk. Товарная
  синхронизация, приглашения, рассылки, бонусы не меняются. Миграций нет.
- На FTPS — отдельный каталог для клиентской выгрузки (хранится ≤ 3 последних пар файлов).

## 1. Компьютер GrinS (PowerShell, под учётной записью задачи экспортёра)

Подставьте свои значения в первые строки. `$Root` — папка, где уже установлен экспортёр.

```powershell
$Root     = '<папка установленного экспортёра>'          # например C:\GrinsProExporter
$Src      = '<папка tools\grins-pro-exporter из main>'    # main e00b0103 или новее (версия 1.2.0)
$GrinsDb  = '<папка таблиц GrinS>'                         # та же, что source.dbPath товарного конфига
$Python   = 'C:\Program Files\Python313\python.exe'
function Save-Json($obj, $path) { [IO.File]::WriteAllText($path, ($obj | ConvertTo-Json -Depth 5), (New-Object Text.UTF8Encoding $false)) }
$App      = Join-Path $Root 'clients-app'
$Data     = Join-Path $Root 'clients-data'

# 1.1 Код в отдельную папку (товарный app\ не меняется)
New-Item -ItemType Directory -Force $App | Out-Null
Copy-Item -Recurse -Force (Join-Path $Src '*') $App
'work','out','logs','state' | ForEach-Object { New-Item -ItemType Directory -Force (Join-Path $Data $_) | Out-Null }

# 1.2 Самопроверка кода (без данных GrinS): ожидается OK
Push-Location $App; & $Python -B -m unittest discover -s tests -t tests; Pop-Location
```

Права NTFS — как у товарного экспортёра (runbook, раздел 1): учётная запись задачи — чтение и
выполнение на `clients-app`, изменение на `clients-data`; остальным запретить запись в `clients-app`.
В `clients-data\work` лежит снимок `POTREB.DB` (полная клиентская таблица): доступ только этой
учётной записи и администраторам.

### 1.3 Конфиг (сначала shadow, без publish)

```powershell
$cfg = [ordered]@{
  job = 'clients'; mode = 'shadow'
  source = @{ dbPath = $GrinsDb }
  paths = [ordered]@{ workDir = "$Data\work"; outputDir = "$Data\out"; logDir = "$Data\logs"; stateDir = "$Data\state" }
  snapshot = [ordered]@{ maxAttempts = 3; pauseBetweenCopiesSeconds = 5; retryDelaySeconds = 60; keepRuns = 1 }
  keepOutputs = 3
  clientsPreflight = [ordered]@{ minClients = 10000; maxDropRatio = 0.05; maxGrowthRatio = 0.10 }
  alerts = @{ type = 'none' }
}
Save-Json $cfg (Join-Path $App 'config.clients.json')

& (Join-Path $App 'run-clients-exporter.cmd') --dry-run; "exit=$LASTEXITCODE"   # 0 = снимок, схема, preflight OK
& (Join-Path $App 'run-clients-exporter.cmd') --shadow;  "exit=$LASTEXITCODE"   # пишет только локально в clients-data\out
Get-Content (Get-ChildItem "$Data\out\*\clients.manifest.json" | Sort-Object FullName | Select-Object -Last 1) |
  ConvertFrom-Json | Select-Object kind, clientCount, xmlSizeBytes, sourceSnapshotAt
```

Ожидается `kind = grins-clients`, `clientCount` около 11 250. Код выхода ≠ 0 — см. таблицу
кодов в runbook (раздел 11); `40` = схема POTREB изменилась: остановиться и сообщить.

### 1.4 Каталог на FTPS и проверка публикации

Каталог создаётся один раз (той же учётной записью FTPS, что и товарная выгрузка), рядом с
товарным каталогом, **не внутри него**, например `/hairshop-pro-clients`:

```powershell
$FtpsHost  = '<FTPS host>'
$RemoteDir = '/hairshop-pro-clients'
Push-Location $App
& $Python -B -c "import ftplib,ssl,sys; from grins_pro_exporter.credentials import read_windows_credential as r; c=r('GrinsProExporter/ftps'); f=ftplib.FTP_TLS(context=ssl.create_default_context()); f.connect(sys.argv[1],21); f.auth(); f.login(c.username,c.secret); f.prot_p(); f.mkd(sys.argv[2]); f.quit(); print('created')" $FtpsHost $RemoteDir
Pop-Location
```

Добавить в конфиг секции `publish` и `alerts` (SMTP — как у товарного экспортёра, получатель
info@hairshop.lv), оставив `mode = 'shadow'`, и проверить сервер:

```powershell
$cfg = Get-Content (Join-Path $App 'config.clients.json') -Raw | ConvertFrom-Json
$cfg | Add-Member -Force publish ([ordered]@{ label = 'clients'; host = $FtpsHost; port = 21; remoteDir = $RemoteDir;
  layout = 'run-files'; keepRemoteRuns = 3; credentialTarget = 'GrinsProExporter/ftps'; requireRemoteSize = $true })
# $cfg.alerts = <скопировать объект alerts из товарного config.json, поле to = info@hairshop.lv>
Save-Json $cfg (Join-Path $App 'config.clients.json')

Push-Location $App
& $Python -E -s -B -m grins_pro_exporter --config config.clients.json check-config; "exit=$LASTEXITCODE"
& $Python -E -s -B -m grins_pro_exporter --config config.clients.json probe-ftps;  "exit=$LASTEXITCODE"   # 0 = run-files поддерживается
Pop-Location
```

### 1.5 Публикация и задача Планировщика

```powershell
$cfg = Get-Content (Join-Path $App 'config.clients.json') -Raw | ConvertFrom-Json
$cfg.mode = 'publish'
Save-Json $cfg (Join-Path $App 'config.clients.json')
& (Join-Path $App 'run-clients-exporter.cmd'); "exit=$LASTEXITCODE"          # первая публикация вручную

schtasks /Create /TN "GrinsProClientExporter" /SC DAILY /ST 19:30 /RU <DOMAIN\учётная-запись-задачи> /RP /TR "`"$App\run-clients-exporter.cmd`""
```

Как у товарной задачи: не «Do not store password» (иначе нет доступа к Credential Manager),
«Do not start a new instance», остановка через 1 час. Время 19:30 — по часам этой машины
(часовой пояс Риги: проверить `Get-TimeZone`).

## 2. Hairshop Pro (Plesk) — деплой кода, синхронизация выключена

1. Владелец мержит PR и деплоит стандартно (`docs/deploy-plesk.md`): Pull → NPM Install
   (в `package.json` добавлены только npm-скрипты, новых зависимостей нет) → `build:plesk` →
   Restart App → `/api/health`. **Миграций нет.**
2. В `.env.local` на сервере добавить. Scheduled task получает окружение только из этого файла,
   как и товарная синхронизация (`sync:products:*`, `sync:stocks:scheduled`). Переменные из панели
   Plesk Node.js и из `.env` задача не видит. Файл, где лежат рабочие `DATABASE_URL` и
   `GRINS_FTPS_HOST`, можно найти, не выводя значения (печатаются только имена файлов):
   ```
   cmd /c "cd /d <APP_ROOT> && findstr /m /b /c:DATABASE_URL= /c:GRINS_FTPS_HOST= .env .env.local"
   ```
   Ожидается `.env.local`. Если его нет, остановиться и сообщить.
   - `GRINS_CLIENTS_FTPS_REMOTE_DIR=/hairshop-pro-clients` (тот же каталог, что в 1.4; должен
     отличаться от товарного — скрипт это проверяет);
   - `GRINS_CLIENTS_ALERT_EMAIL=info@hairshop.lv`;
   - `GRINS_CLIENTS_SYNC_ENABLED` не задавать или `=false`: любое значение, кроме `true`, значит
     «выключено».
   FTPS-учётка берётся из существующих `GRINS_FTPS_HOST/USER/PASSWORD/PORT`; SMTP — из `SMTP_*`.
3. Проверка без записи (READ ONLY транзакция, ничего не пишет и не отправляет). Запускать так же,
   как товарную задачу: Plesk → Scheduled Tasks → Run a command (тот же рабочий каталог и та же
   форма команды, что у задачи `sync:stocks:scheduled`) → «Run Now»:
   ```
   cmd /c "cd /d <APP_ROOT> && npm run sync:clients:dry-run"
   ```
   Нужен код не старше исправления загрузки `.env.local` (PR «fix(sync): load .env.local before
   Prisma in client sync»). В `e00b0103` скрипт падал с `No DATABASE_URL set` при любом
   содержимом `.env.local`: Prisma-клиент создавался раньше, чем dotenv читал файл.
   Не использовать `npm exec -- node …` или `node --env-file=…`: `npm exec node` скачивает пакет
   `node` (другую версию Node.js) во временный кеш и запускает скрипт не той версией, что приложение.
   В выводе `grins_client_sync_complete` с `status: completed`, `dryRun: true` и счётчиками
   `counts.created / phoneFilled / nameFixed` (ожидается немного — клиенты, добавленные в GrinS
   после 2026-12-03) и `conflictsOpen` (около 373 на данных 03.12; в Excel администратору было
   391 строка — там каждая строка отдельно, здесь одна запись на категорию+карту).
   Dry-run проверяет и пороги: если накопилось больше изменений, чем разрешено, он покажет
   `status: halted` с причиной — это информация, записи всё равно нет.
   Персональные данные не печатаются.

## 3. Включение (после разрешения владельца по итогам dry-run)

0. **Выполнено 2026-12-03** (временная ветка от состояния до разового импорта, после проверки
   удалена; итоги — `docs/tasks/grins-client-sync.md`, «Результаты проверок»). Повторять не нужно,
   если код синхронизации не менялся. Исходное описание шага: проверить пишущий путь на
   **временной ветке Neon** от production (TTL 7 дней): локально `DATABASE_URL` = строка ветки,
   `GRINS_CLIENTS_SYNC_ENABLED=true`, `GRINS_CLIENTS_ALERT_EMAIL`/`SYNC_ALERT_EMAIL` и `SMTP_*` не
   задавать (письма не уходят), FTPS — те же учётные данные только на чтение. Ожидается
   `status: completed` со счётчиками как в dry-run, повтор — `skipped`. Это единственная проверка
   advisory lock / `LOCK TABLE` / `SET LOCAL` через Neon-адаптер Prisma (локально проверено
   на PostgreSQL 17, но не на Neon). После проверки ветку удалить.
1. В `.env.local`: `GRINS_CLIENTS_SYNC_ENABLED=true`.
2. Первый запуск вручную: `cmd /c "cd /d <APP_ROOT> && npm run sync:clients:scheduled"` →
   `status: completed`. Админка → «База клиентов» → панель «Синхронизация клиентов GrinS».
3. Задача Plesk (Scheduled Tasks → Run a command): ежедневно в 20:30 по Риге (час после
   экспортёра; проверить часовой пояс cron сервера), таймаут 30 минут,
   `cmd /c "cd /d <APP_ROOT> && npm run sync:clients:scheduled"` (не `npx tsx …` напрямую: скрипту
   нужен `node --conditions=react-server`, это зашито в npm-скрипт).
   Коды выхода: `0` — выполнено / пропущено / выключено; `1` — остановлено или ошибка
   (письмо на `GRINS_CLIENTS_ALERT_EMAIL`).

Пороги (меняются только по решению владельца, через env): `GRINS_CLIENTS_MAX_CREATES` (50),
`GRINS_CLIENTS_MAX_PHONE_FILLS` (100), `GRINS_CLIENTS_MAX_NAME_FIXES` (50),
`GRINS_CLIENTS_MIN_ROWS` (10000), `GRINS_CLIENTS_MAX_ROW_DROP_RATIO` (0.05),
`GRINS_CLIENTS_MAX_AGE_HOURS` (36).

## 4. Финальная приёмка (после разрешения владельца)

1. В GrinS завести тестового клиента: новый номер карты, имя без цифр, email тестового ящика
   владельца, без блокировки.
2. Дождаться вечерних задач или запустить вручную: экспортёр (1.5, ручной запуск) → через минуту
   `npm run sync:clients:scheduled` в Pro.
3. Проверить: в админке счётчик «Добавлено клиентов» = 1; клиент найден по карте в «Базе клиентов»
   как неактивированный; писем клиенту система не отправляла.
4. На сайте «Активировать карту» с номером карты → письмо со ссылкой приходит на тестовый ящик →
   установка пароля → вход. Это единственное письмо приёмки, и его инициирует сам тестировщик.
5. Тестовую карту после приёмки отозвать в Pro (Клиенты с картой → Отозвать) и заблокировать в GrinS
   (синхронизация пользователей не удаляет).

## 5. Откат

- **Остановить синхронизацию Pro:** убрать `GRINS_CLIENTS_SYNC_ENABLED=true` (kill-switch, выход 0
  без действий) и/или отключить задачу Plesk. Уже созданные спящие аккаунты остаются — они ничем
  не отличаются от созданных разовым импортом.
- **Откат кода Pro:** revert merge-коммита PR (изменения изолированы: новые файлы + панель на странице
  «База клиентов» + 2 npm-скрипта). KV-документы `grins-client-sync:*` можно оставить или удалить —
  на другой код они не влияют.
- **Экспортёр клиентов:** `schtasks /Change /TN "GrinsProClientExporter" /DISABLE`; полное удаление —
  `schtasks /Delete /TN "GrinsProClientExporter" /F`, удалить `clients-app` и `clients-data`.
  Товарный экспортёр и его задача не затрагиваются. Файлы на FTPS в клиентском каталоге удалить
  вручную (содержат ПДн).
- **Данные одного запуска:** каждый запуск — одна транзакция; остановленный или упавший запуск
  ничего не записал. Каждый успешный запуск хранит в `grins-client-sync:state:v1` (история 30
  запусков) внутренние id созданных и дополненных аккаунтов (`changes`, без ПДн). Если нужно отменить
  успешный запуск — по решению владельца, отдельной проверенной процедурой по этим id (как rollback
  разового импорта: удаляются только неактивированные аккаунты без сессий, заказов и изменений).
