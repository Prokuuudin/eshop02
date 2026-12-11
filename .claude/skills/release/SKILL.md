---
name: release
description: Prepare a Hairshop Pro GitHub PR, wait for CI, and merge only after a separate explicit approval. Never deploy production.
disable-model-invocation: true
---

# Hairshop Pro release

Coordinate the GitHub release boundary. Apply `CLAUDE.md`; do not repeat its standing rules here. A release ends at the merged commit, not at production deployment.

## Prepare the PR

1. Inspect the branch, `git status`, commits and diff against `origin/main`. Preserve unrelated worktree changes and stage explicit paths only.
2. Summarize the intended release and determine the handoff facts:
   - whether `package.json` or `package-lock.json` changed, so the deployer knows whether `npm ci` and `prisma generate` are needed;
   - whether `prisma/schema.prisma` or `prisma/migrations/` changed; list migration directories or state `migrations: none`;
   - required environment changes, or `env changes: none`;
   - verification already completed and any intentionally skipped checks.
3. Run only missing checks justified by the diff. Before committing, run `git diff --check`; do not bypass the repository pre-commit hook.
4. Commit only release-scoped paths. Push the current feature branch and create or update a PR to `main` with `gh` when the invocation requests an actual PR, not merely a release assessment.
5. Keep the PR body concise: Summary, Verification, and Deployment notes (`npm ci`/`prisma generate`, migrations, env). Do not include secrets, private infrastructure details or customer data.

## CI and review

- Wait for GitHub checks with `gh pr checks --watch`. The active workflows are `Quality Gates` and `Text Encoding Check`; report each actual failure or skip accurately.
- Inspect failure logs before changing code. Fix only release-scoped causes, push the fix, and wait for the new checks. Do not compensate for CI by starting unrelated local audits.
- If review is requested, use the `targeted-review` skill and carry forward its unresolved findings.

## Merge gate

Present the PR URL, head SHA, CI state, unresolved review findings, and deployment notes. Then wait for explicit permission to merge. Invoking `/release`, pushing the branch, or approving the PR plan is not merge permission.

Record the exact PR head SHA that passed CI and received merge approval as `<SHA>`. Immediately before merging, query the current PR head with `gh pr view --json headRefOid` and require an exact match. If HEAD changed, stop without merging, report both SHAs, and require the new HEAD to pass the necessary CI/review and receive fresh approval.

Merge with the repository's merge-commit convention and the SHA guard: `gh pr merge --merge --match-head-commit <SHA>`. After merge, confirm the PR merge commit and read the full SHA of remote `main` (for example, `git ls-remote origin refs/heads/main`); do not substitute a stale local `main` SHA.

Do not deploy, operate Plesk, run production migrations, merge another repository, or trigger infrastructure changes. Finish with the PR URL, merge SHA, migration/env/`npm ci` handoff, and a clear statement that production deployment is a separate step requiring the owner's explicit approval (`docs/deploy-plesk.md`).
