# CLAUDE.md — eshop02

## Project

`eshop02` (do not rename): production multilingual B2B shop for professional hair, beauty and nail products (Hairshop Pro). Stack: Next.js, React, TypeScript, Prisma, PostgreSQL (Neon), shadcn/ui, Zustand.

## Production

* **VAT (2026-12-21):** [PR #181](https://github.com/Prokuuudin/eshop02/pull/181) merged, the owner accepted production, technical work closed (GO). Active release SHA `f5894af87be6b98bc32301432a186f9e4688e620`, ID `f5894af87be6b98bc32301432a186f9e4688e620-1797861759753-4426c4b1`, activated at 21:33–21:34 Riga by §2a (28.915 s switch). Order/admin RU/LV/EN, legacy VAT, LV/EN invoice previews, cart empty state and isolated regressions verified; no financial records, migrations or env changed. `BUY_X_GET_Y_ENABLED=true`. Rollback release `4d9683ad06ccf9c7e81a4ebced919f5b4d5723a6-1797752727349-1e3afa71` remains available. Stage 3 awaits the accountant (delivery, points, gifts) and confirmation of Cena2; start only after owner approval. Cart React #418 hydration predates this release and is [deferred separately](docs/tasks/cart-hydration-418.md). See [VAT task and accepted deployment](docs/tasks/vat-calculation.md).

* **Buy X Get Y (2026-12-20):** the owner accepted activation, verdict GO. `BUY_X_GET_Y_ENABLED=true` since 08:56:38 Riga, on the accepted release `2573b80be5960a9421c2f13332cbfe133ad3b024`. Activation changed the shared runtime `.env.local` and restarted Passenger; health, admin form and runtime flag verified, no gift campaigns created. Disable the flag and restart Passenger for feature rollback. See [activation acceptance](docs/tasks/gift-promotions-activation.md) and [compact promotion guide](docs/admin-guide-2026-12-20.md).

* **Promotion help (2026-12-20):** approved documentation PR #179 and UI PR #180 are merged into `main`. Production release `4d9683ad06ccf9c7e81a4ebced919f5b4d5723a6` activated at 09:58 Riga by §2a (17.568 s switch, GO); health, authenticated admin RU/LV/EN and mobile help acceptance passed, `BUY_X_GET_Y_ENABLED=true`, configuration, campaign data and cron unchanged. Previous release `2573b80be5960a9421c2f13332cbfe133ad3b024` remains available for rollback. See [deployment and task completion](docs/tasks/promo-campaign-help.md).

* **Linux cutover acceptance (2026-12-11):** the owner accepted the first-day review. The previous sustained CPU load did not recur (Plesk: 8.1% mean, 17.4% p95 over 24 hours). All three scheduled jobs ran as expected: GrinS stock, GrinS client import and admin email outbox. The priority deployment follow-up is to build in a separate release directory, switch to a verified release and support fast rollback. See [the day-one results and follow-up](docs/linux-plesk-production-cutover.md#суточная-эксплуатационная-проверка-2026-12-11).

* **Hosting:** Linux Plesk + Passenger (Node 24). Since 2026-12-14 the app runs from a release directory: the startup `server.js` is a fixed loader that serves the release `<APP>-deploy/current` points to (first cutover: `docs/tasks/safe-deployment.md`). Plesk Git and "Redeploy" are not used. Deploy only with the owner's explicit approval for that release, and only via `docs/deploy-plesk.md` §2a: build off-host in the disposable Docker worker (`scripts/plesk/build-worker.mjs`, read-only build role `hairshop_build_ro`), deliver over SSH, `import-artifact`, `activate` with automatic rollback, targeted acceptance; manual rollback = `release.sh rollback` to the previous release ID. Never build on the production server or on the staging Plesk, which shares its machine; the old in-place procedure (§2) no longer applies. Release handoffs state whether env changes or migrations are needed.
* **Vercel:** not the production host; previews = staging on a separate Neon branch.
* **Neon:** production DB. `.env.local` points at it: never test mutations via local dev; use a temporary Neon branch. Builds never migrate; migrations run only via `npm run db:migrate:deploy` after approval.
* Against production Neon, never run `prisma migrate dev`, `prisma migrate reset`, `prisma db push`, `--force-reset` or any other command that can drop, reset or rewrite schema or data. A repaired migration history does not lift this ban.
* Temporary Neon branches (backups, tests) expire 7 days after creation; a longer life needs an agreed exception with its reason and date. Permanent production and staging branches are exempt.
* **GrinS (ERP):** source of truth for stock and prices of linked products. Exporter on the GrinS machine (no agent access) → export + manifest on FTPS → scheduled stocks-only pull; it updates stock only (sum of the Hairshop warehouses), never prices. Prices come from full or prices-only imports, primary tier `price2` (`SYNC_PRIMARY_PRICE_TIER`) → `Product.price`. No write-back to GrinS. `stock = 10000` on unlinked products means "in stock", not an actual quantity; it is not an error.
* **hairshop-unified:** separate repo, not deployed, no production DB. Code flows only eshop02 `main` → `develop/unified-shop` by owner-started merges. Do not edit it from here or bring its code back without instruction.
* Repo is public: no hosts, logins, server paths, secrets or real customer data in commits; fixtures are synthetic.

## Working rules

* Simplest safe change; reuse existing patterns. No new abstractions, dependencies or infrastructure without a concrete need (justify any new dependency).
* Inspect only relevant files. Do not refactor or fix unrelated code, or turn a fix into an audit: finish, then report adjacent findings. Stop and report at once if continuing risks security, production data, payments or irreversible damage.
* Plan in writing only for multi-subsystem, schema/data, auth/security, ERP, payment, destructive or architecturally open work. Otherwise: inspect → implement → verify → report.
* Subagents only for clearly parallel, independent investigation; minimum number. No worktrees or extra branches for routine work.
* Never commit, merge, deploy or run destructive Git operations without explicit instruction.
* Keep context lean; suggest a fresh session if the task changes substantially.
* Handoff between agents and sessions: follow "Handoff and resumption" in [`AGENTS.md`](./AGENTS.md); task state lives in `docs/tasks/`.

## Access and owner involvement

* If the current authorized session (Plesk, browser, SSH, GitHub or any other service) is unavailable, ask the owner to sign in at once.
* Never look for access in old sessions, other browsers or profiles, history or caches.
* Carry out technical operations yourself as far as the available access allows.
* Involve the owner only for actions that need their access or decision, as short sequential instruction blocks. Involve the hoster only for a critical blocker that cannot be removed otherwise.
* Do not repeat completed checks without an objective reason: a relevant change, a failure or new evidence.

## Verification

Proportional to real risk:

* **Ordinary change:** targeted `tsc`, lint on changed files, relevant tests, then CI. CI has no secrets: it skips browser E2E and `next build`.
* **Critical change** (auth, payments, checkout, pricing, inventory, ERP sync, schema, security, deployment config): broader checks of the affected system, a local production build if build/runtime may change or before declaring a major workstream complete, independent review where warranted.
* **After review fixes:** verify the delta, not the whole project, unless the fix touches shared or critical code.
* Do not rerun expensive checks without relevant changes. Never claim success without passing verification.

## Code conventions

* Before changing pages, components, styles, forms or API routes read [`.instructions.md`](./.instructions.md) and use the global `web-standards` skill for general web rules. Reuse `components/ui` and existing helpers before writing new ones.
* Project skills live in [`.claude/skills/`](./.claude/skills/). An agent that does not load them itself opens the matching `SKILL.md` when the task fits its description; a skill marked `disable-model-invocation: true` only when the user asks for it by name. A skill never replaces the permissions required above.

## Known agent mistakes

* 2026-08-17: a new test file overwrote an existing one and lost 11 tests → check that the path is free before creating a file, and compare the test count before and after.
* 2026-09-11: raw `<select>` and checkboxes in new admin code → use `components/ui`.
* 2026-10-21, repeated 2026-12-09: UTC timestamps without a time zone, read by raw `pg` on a Riga machine, looked hours off and led to false incident reports → select `col::text` or run Node with `TZ=UTC`.

## Domain rules

* **Security:** separate exploitable vulnerability / architectural weakness / defense-in-depth / code quality; "critical" needs a realistic attack or failure path. Never weaken auth, authorization, CSRF, rate limiting, validation, security headers, payment verification or data protection.
* **Auth:** server-side only; UI guards are not controls. Onboarding or forced-password-change users get no unrestricted access. Trace server APIs before changing session semantics.
* **Money:** no floating point; keep Decimal/integer-safe handling. Restricted B2B prices never reach unauthenticated surfaces (API, metadata, JSON-LD, HTML).
* **ERP sync:** do not invent behaviour. Before changes, define source of truth, field ownership, direction, conflicts, idempotency, stock consistency, retries. Never assume last-write-wins. No production sync/write-back without explicit instruction and safeguards. No placeholder stock as real inventory.
* **Database:** no destructive schema/data change without approval. Migrations: explain the change, risks and rollback; verify before calling them production-ready. Never migrate production to test an idea.

## Completion report

Concise: what changed, key files, verification and result, open risks or decisions.

<!-- BEGIN:nextjs-agent-rules -->

# This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->
