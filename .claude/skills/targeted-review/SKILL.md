---
name: targeted-review
description: Review Hairshop Pro changes in proportion to their risk. Use for PR, commit or worktree review without expanding into a repository-wide audit or repeating completed full checks.
---

# Targeted review

Review is read-only unless the user separately asks for fixes. Use `CLAUDE.md` for standing domain and verification rules instead of restating them.

## Scope and evidence

1. Identify the requested comparison: PR base, named commits, or the merge-base with `origin/main`, plus relevant uncommitted changes. Separate unrelated user changes from the review scope.
2. Classify the delta as ordinary or critical using `CLAUDE.md`. Inspect changed files, direct callers, affected tests and configuration only as far as needed to establish behavior and risk.
3. Trace the concrete failure or attack path for a finding. Distinguish exploitable defects, correctness bugs, architectural weaknesses, defense-in-depth and maintainability notes.
4. Reuse valid CI and test evidence already produced for the same SHA. Run only the smallest missing check that can resolve a material uncertainty. Use `git diff --check` for patch hygiene.
5. Documentation or Skill-only changes need format, link/path and instruction-consistency checks; do not run TSC, lint or build solely for them.

Substantial changes to critical authorization, payment, bonus or security logic require an independent review of the affected boundary. Ordinary changes do not require independent review merely as process ceremony.

Do not turn a localized review into a security, architecture, dependency or infrastructure audit. After local fixes, review the fix delta rather than repeating the full review or unchanged suite. Widen only when the fix changes shared or critical behavior, invalidates earlier evidence, or introduces a new material dependency or risk.

## Report

List findings first, ordered by severity. Each finding must name the file and line, explain the impact, and cite the evidence or realistic failure path. Keep optional improvements separate from blockers and avoid style-only findings unless they reduce correctness or maintainability materially.

If no findings remain, say so explicitly and state residual risks or checks not performed. Do not merge, deploy or modify production as part of review.
