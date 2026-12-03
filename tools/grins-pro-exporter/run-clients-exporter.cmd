@echo off
rem One-shot CLIENT export run (job "clients") for Windows Task Scheduler: POTREB.DB -> clients XML -> FTPS.
rem Separate task, config, folders and lock from the product export (run-exporter.cmd).
rem Mode comes from config.clients.json ("shadow" by default); extra arguments (--dry-run, --shadow) are passed through.
rem Exit codes: 0 ok, 10 skipped (lock), 20 config, 30 snapshot, 40 source, 50 preflight, 60 publish, 70 internal.
setlocal
cd /d "%~dp0"
if not defined GRINS_PYTHON set "GRINS_PYTHON=C:\Program Files\Python313\python.exe"
if not exist "%GRINS_PYTHON%" (
  echo Python not found: %GRINS_PYTHON% 1>&2
  exit /b 70
)
"%GRINS_PYTHON%" -E -s -B -m grins_pro_exporter --config "%~dp0config.clients.json" run %*
exit /b %ERRORLEVEL%
