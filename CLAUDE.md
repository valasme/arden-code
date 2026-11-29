# Arden Code

A desktop cockpit for Claude Code and Codex on Windows 11 and Linux, built on Tauri 2 and React. Pre-alpha: the app foundation is built (merged in #29); work continues issue by issue.

## The rule above all: `main` is never red

- Never push to `main`. Every change arrives by pull request.
- Merge only when CI passed on the pull request's latest commit, on a branch up to date with `main`. Branch protection enforces both.
- A test that fails sometimes is a failing test. Run a new or changed end-to-end or screenshot test 10 times (Playwright's `--repeat-each 10`) before merging.
- If `main` turns red anyway, stop: fixing it, or reverting the change that broke it, comes before any other work.

## Sources of truth

- `GLOSSARY.md`: the project's language. Name code, tickets, commits and UI copy with its terms.
- `docs/PLAN.md`: the current plan. Read the section for the area you're changing first.
- `docs/adr/`: why each decision was made. To change a decision, write a new ADR that supersedes the old one.

## Workflow

- Work happens on a branch from `main` with one pull request, merged when CI is green on the Windows and Linux runners. Related issues can share a branch, one commit each.
- Work the issues in dependency order. After each issue: commit and push; once CI is green, close it with a comment linking the commit, so a session can end at any point without losing work.
- Build test-first with /tdd.
- Before merging, review the pull request's diff with /code-review. Run its Standards and Spec axes yourself, one after the other, with separate reports: this repo works in a single agent, without subagents.
- Write Conventional Commits.

## Agent skills

All of Matt Pocock's skills are installed, whatever a session's partial skill list shows. Start with `/mattpocock-skills:ask-matt`.

### Issue tracker

GitHub Issues on `valasme/arden-code`, managed with the `gh` CLI. See `docs/agents/issue-tracker.md`.

### Triage labels

The five default roles, each label named after its role. See `docs/agents/triage-labels.md`.

### Domain docs

Single-context: one `GLOSSARY.md` and `docs/adr/` at the repo root. See `docs/agents/domain.md`.
