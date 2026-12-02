---
name: db-safe-change
description: Plan and execute an explicitly approved Hairshop Pro database correction with read-only scoping, proportional safeguards, exact production approval, and post-change verification.
disable-model-invocation: true
---

# Safe database change

This is a two-phase workflow. Invocation authorizes read-only diagnosis and a change plan only; it is never permission to write to production.

## 1. Diagnose and scope read-only

Define the violated invariant, target environment, and smallest affected set. Prefer existing read-only admin views and reports. When database evidence is required, reuse the production read-only procedure in [`verify`](../verify/SKILL.md); do not duplicate or weaken it.

Identify records by stable IDs and capture the exact predicate, expected row count, relevant before-values, and a reproducible snapshot or fingerprint. Stop on ambiguous identity or unexpected scope.

## 2. Choose the safest mechanism

Prefer an existing audited administrative action or project script over direct SQL. Inspect its implementation and dry-run behavior before proposing it. Direct SQL is a last resort.

Choose safeguards proportional to risk: previous-value capture for a narrow reversible edit; and, for bulk, destructive, relational, or hard-to-reverse work, a fresh restorable backup or PITR point, transaction and isolation strategy, preconditions/locks, abort threshold, and named rollback or restore path. Use [`test-account-cleanup-runbook.md`](../../../docs/test-account-cleanup-runbook.md) as a scoped fingerprint-and-approval pattern and [`production-runbooks.md`](../../../docs/production-runbooks.md) for current recovery guidance—not as blanket authorization.

## 3. Obtain operation-specific approval

Before any production write, present the exact database/branch, tool or command, stable IDs and count, fields and before/after values, expected side effects, backup evidence, rollback path, and verification query or admin check. Wait for explicit approval of that concrete operation. Earlier generic approval or Skill invocation is insufficient; any drift invalidates approval and requires a new plan.

Never use production-destructive Prisma commands prohibited by `CLAUDE.md`. Do not broaden the approved scope or combine cleanup with the requested correction.

## 4. Execute and verify

Immediately before the approved write, re-check the target database/branch, stable IDs, row count, and material before-values or fingerprint. When concurrent changes are possible, validate those preconditions in the same transaction with suitable locking or isolation. On any mismatch, stop without writing and request new approval.

Execute only the minimum operation with the planned safeguards. Verify through the admin surface and/or a new read-only query: compare actual IDs, counts, invariants, audit/history evidence, and fingerprint with the expected result. Report discrepancies without attempting unapproved cleanup. Preserve the recovery evidence and record what actually ran.
