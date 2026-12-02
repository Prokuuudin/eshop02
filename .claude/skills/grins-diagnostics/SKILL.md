---
name: grins-diagnostics
description: Diagnose a Hairshop Pro GrinS product-sync incident across ERP data, exporter output, FTPS delivery, XML/manifest validation, and shop import without starting or changing the synchronization.
---

# GrinS diagnostics

Invocation authorizes diagnosis only: do not run an exporter, scheduled task, import, synchronization, or production write without separate explicit approval.

## Trace the failing boundary

1. Fix the time window and exact product identifiers. Record the expected event and the latest relevant `SyncRun`, import-history entry, or log event.
2. Compare evidence in order: GrinS source data → exporter result → transferred XML/manifest → shop preflight/parser → `SyncRun` and import history. Do not infer success at one layer from another.
3. Use [`verify-ftps-source.ts`](../../../scripts/verify-ftps-source.ts) or `npm run verify:ftps` for the current read-only FTPS/XML contract. Keep `--no-save`; for operator-supplied files use its local-file options. Use [`compare-ftps-exports.ts`](../../../scripts/compare-ftps-exports.ts) only for immutable local exports whose SHA-256 values are recorded.
4. Classify the first broken boundary: incorrect/missing GrinS data, exporter failure or stale/incomplete output, transfer or file-selection failure, or shop parsing/preflight/import failure. Report the evidence and responsible owner, not a guessed cause.
5. Read current price-tier, warehouse, parsing, and update behavior from [`sync-rules.ts`](../../../lib/sync/sync-rules.ts), [`grins-warehouse-map.ts`](../../../lib/sync/grins-warehouse-map.ts), [`grins-xml-parser.ts`](../../../lib/sync/grins-xml-parser.ts), and [`upsert-products.ts`](../../../lib/sync/upsert-products.ts). Check `price1`–`price4`, warehouse slots, duplicates, leading zeros, and quarantine evidence independently. Treat `stock=10000` according to `CLAUDE.md`: it is an availability marker for an unlinked product, not a physical quantity.
6. If production evidence is indispensable, reuse the read-only procedure in [`verify`](../verify/SKILL.md). Do not start a sync to test a hypothesis.

Use the current contracts and operator paths in [`erp-ftps-source-migration.md`](../../../docs/erp-ftps-source-migration.md), [`grins-manual-import.md`](../../../docs/grins-manual-import.md), and [`production-runbooks.md`](../../../docs/production-runbooks.md); avoid copying schedules, hosts, paths, or current-state claims into the diagnosis.

## Commands for the GrinS computer

When direct access is unavailable, first obtain literal file, directory, log, and scheduled-task names from the operator. Then prepare only the necessary copy/paste read-only PowerShell commands, for example:

```powershell
Get-Item -LiteralPath '<export.xml>' | Select-Object FullName, Length, LastWriteTimeUtc
Get-FileHash -Algorithm SHA256 -LiteralPath '<export.xml>'
Get-Content -Raw -Encoding UTF8 -LiteralPath '<manifest.json>' | ConvertFrom-Json
Get-Content -Tail 200 -LiteralPath '<exporter.log>'
Get-ChildItem -LiteralPath '<export-directory>' -File | Sort-Object LastWriteTimeUtc -Descending | Select-Object -First 20 Name, Length, LastWriteTimeUtc
Get-ScheduledTask -TaskName '<confirmed-task-name>' | Get-ScheduledTaskInfo
```

Ask for complete output, timestamps, and exit codes. Never put credentials in commands, invent paths, or provide a command that starts the exporter, task, transfer, or shop synchronization by default.
