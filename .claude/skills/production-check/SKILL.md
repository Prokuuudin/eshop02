---
name: production-check
description: Perform a narrow read-only Hairshop Pro production check after a production deployment. Use for post-deploy health or change verification, not staging tests or incident remediation.
---

# Hairshop Pro production check

Verify only the deployed change and its immediate health signals. A merge does not prove deployment: compare the expected SHA with the server checkout (`git rev-parse HEAD` over SSH when access exists) or state that deployment identity is unconfirmed.

## Check

1. Establish the deployment time, expected SHA and affected public route or behavior. Use the existing public production URL without writing private host or server details into repository files.
2. GET `/api/health`. Expect HTTP 200 and JSON with `status: "ok"`, `db: "ok"`, `latencyMs`, and `ts`; a 503 or `db: "error"` is a failed check.
3. Make the smallest read-only GET checks that exercise the deployed change. Prefer one representative route and its required static asset or response field; do not crawl the site.
4. When relevant access already exists, inspect only the deployment-time log window for affected events or startup errors. Do not change monitoring, WAF, environment variables or server configuration.
5. If database evidence is essential, read only the **Inspect production (read-only)** section of `../verify/SKILL.md` and use its read-only transaction procedure. Do not duplicate or broaden it.

Use anonymous read-only checks by default. An authenticated read-only check requires separate explicit agreement on its account and scope. Before authenticating, identify possible side effects such as session creation or refresh, last-login/audit writes, MFA events and rate-limit counters; disclose them and include any unavoidable effect in that agreement. Prefer an already approved session when this reduces effects, and perform only the minimum authentication bootstrap needed for the agreed read-only views.

Outside that narrowly approved authentication bootstrap, never submit forms or send POST, PUT, PATCH or DELETE requests. Do not create orders, exercise checkout/payments, send email, run GrinS sync/imports, invoke admin write actions, or otherwise mutate production data to prove behavior. Move any check requiring other writes to an isolated temporary Neon branch or staging and request separate authorization.

On failure, capture the status, timestamp, safe response details and correlation ID if present, then stop. Report the evidence and likely boundary without repairing, redeploying or changing infrastructure.

Finish with checked SHA/identity, time window, URLs or surfaces checked, observed results, and anything left unverified.
