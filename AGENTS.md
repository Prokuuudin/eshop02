# AGENTS.md — eshop02

Project rules for every agent live in [`CLAUDE.md`](./CLAUDE.md): read it in full before
any work. It covers production, deployment, database, ERP sync, security, verification
and reporting. Below: its access section (repeated) and the handoff rules for every agent.

Production deploys (every agent): since 2026-12-14 only the release-directory procedure in
[`docs/deploy-plesk.md` §2a](./docs/deploy-plesk.md#2a-сборка-вне-production-и-переключение-релиза)
applies, with the owner's explicit approval for each release: off-host Docker build,
SSH delivery, `import-artifact`, `activate` with automatic rollback. Never build on the
production server or the staging Plesk.

## Access and owner involvement

* If the current authorized session (Plesk, browser, SSH, GitHub or any other service) is unavailable, ask the owner to sign in at once.
* Never look for access in old sessions, other browsers or profiles, history or caches.
* Carry out technical operations yourself as far as the available access allows.
* Involve the owner only for actions that need their access or decision, as short sequential instruction blocks. Involve the hoster only for a critical blocker that cannot be removed otherwise.
* Do not repeat completed checks without an objective reason: a relevant change, a failure or new evidence.

## Handoff and resumption

Applies to all Hairshop Pro work and every agent (Codex, Claude Code, others). Work must not
depend on one agent, session or chat history: Git (branches, commits, PRs) and the task document
are the single source of current state.

* A multi-step task keeps one working document `docs/tasks/<task>.md` with a short "Current state"
  section on top: date, stage, done/open, branch, PR, SHA, production state if relevant, decisions,
  checks run, known issues, next step, owner approvals pending. Keep it current, not a log.
* Update it after each significant stage and before handing over. Record decisions when made, not
  at session end; nothing important lives only in agent memory or chat.
* Where the task allows commits, commit each finished logical part to the working branch and push
  verified commits. Mark unfinished work and checks not run explicitly.
* Never commit secrets or other agents' uncommitted changes. Parallel agents use separate branches
  and worktrees and never edit the same files at once. Never clear someone else's changes with
  destructive Git operations (reset, stash, checkout, clean); establish their state first.

On resumption:

1. Read this file, `CLAUDE.md` and the task document.
2. Compare Git state: branch, PR, SHAs, uncommitted changes.
3. Establish the actual continuation point; continue from the last recorded step.
4. Do not repeat completed diagnostics, checks or agreed decisions without an objective reason.
5. Update the task document when done.
