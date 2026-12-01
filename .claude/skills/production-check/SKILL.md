---
name: production-check
description: Perform a narrow read-only Hairshop Pro production check after an owner deployment. Use for post-deploy health or change verification, not staging tests or incident remediation.
---

# Hairshop Pro production check

Verify only the deployed change and its immediate health signals. A merge does not prove that the owner deployed it; record the expected/deployed SHA or state that deployment identity is unconfirmed.

## Check

1. Establish the deployment time, expected SHA and affected public route or behavior. Use the existing public production URL without writing private host or server details into repository files.
2. GET `/api/health`. Expect HTTP 200 and JSON with `status: "ok"`, `db: "ok"`, `latencyMs`, and `ts`; a 503 or `db: "error"` is a failed check.
3. Make the smallest read-only GET checks that exercise the deployed change. Prefer one representative route and its required static asset or response field; do not crawl the site.
4. When relevant access already exists, inspect only the deployment-time log window for affected events or startup errors. Do not change monitoring, WAF, environment variables or server configuration.
5. If database evidence is essential, read only the **Inspect production (read-only)** section of `../verify/SKILL.md` and use its read-only transaction procedure. Do not duplicate or broaden it.

Never submit forms or send POST, PUT, PATCH or DELETE requests. Do not log in, create orders, exercise checkout/payments, send email, run GrinS sync/imports, invoke admin actions, or mutate production data to prove behavior. Move any check requiring writes to an isolated temporary Neon branch or staging and request separate authorization.

On failure, capture the status, timestamp, safe response details and correlation ID if present, then stop. Report the evidence and likely boundary without repairing, redeploying or changing infrastructure.

Finish with checked SHA/identity, time window, URLs or surfaces checked, observed results, and anything left unverified.
