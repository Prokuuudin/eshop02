---
name: release
description: Prepare a Hairshop Pro GitHub PR, wait for CI, and merge only after a separate explicit approval. Never deploy production.
disable-model-invocation: true
---

# Hairshop Pro release

Coordinate the GitHub release boundary. Apply `CLAUDE.md`; do not repeat its standing rules here. A release ends at the merged commit, not at Plesk deployment.

## Prepare the PR

1. Inspect the branch, `git status`, commits and diff against `origin/main`. Preserve unrelated worktree changes and stage explicit paths only.
2. Summarize the intended release and determine the handoff facts:
   - whether `package.json` or `package-lock.json` changed, so the owner knows whether Plesk needs NPM Install;
   - whether `prisma/schema.prisma` or `prisma/migrations/` changed; list migration directories or state `migrations: none`;
   - required environment changes, or `env changes: none`;
   - verification already completed and any intentionally skipped checks.
3. Run only missing checks justified by the diff. Before committing, run `git diff --check`; do not bypass the repository pre-commit hook.
4. Commit only release-scoped paths. Push the current feature branch and create or update a PR to `main` with `gh` when the invocation requests an actual PR, not merely a release assessment.
5. Keep the PR body concise: Summary, Verification, and Deployment notes (NPM Install, migrations, env). Do not include secrets, private infrastructure details or customer data.

## CI and review

- Wait for GitHub checks with `gh pr checks --watch`. The active workflows are `Quality Gates` and `Text Encoding Check`; report each actual failure or skip accurately.
- Inspect failure logs before changing code. Fix only release-scoped causes, push the fix, and wait for the new checks. Do not compensate for CI by starting unrelated local audits.
- If review is requested, use the `targeted-review` skill and carry forward its unresolved findings.

## Merge gate

Present the PR URL, head SHA, CI state, unresolved review findings, and deployment notes. Then wait for explicit permission to merge. Invoking `/release`, pushing the branch, or approving the PR plan is not merge permission.

After explicit approval, use the repository's merge-commit convention (`gh pr merge --merge`) unless the user chooses another method. Confirm the PR is merged and obtain the merge commit SHA from GitHub.

Do not deploy, operate Plesk, run production migrations, merge another repository, or trigger infrastructure changes. Finish with the PR URL, merge SHA, migration/env/NPM-install handoff, and a clear statement that production deployment remains an owner action.
