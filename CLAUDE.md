# Multi Git (Obsidian plugin)

A desktop-only Obsidian plugin that finds every git repository in a vault (vault = client, sub-folder = project repo) and manages them through a friendly right-sidebar UI. It covers repo selection, changes and commits, colour-coded branches with per-branch parked changes, fetch/pull/push, merge into main, git-native review branches, plain-language conflict resolution and a git graph. It uses plain git only, with no hosting-platform APIs.

## Current milestone

**All milestones M0 to M9 and the final phase are done: release candidate 0.1.0.** Remaining work is the human checks in `dev/manual-test-checklist.md` and the known issues in `dev/progress.md`. Update this line at the end of every milestone.

## How the build runs

The main session is the orchestrator. It builds M0 to M9 without stopping for confirmation, using a fresh implementer subagent and an independent verifier subagent per milestone. It runs the gates itself (`npm run check`) and commits each milestone. Progress lives on disk, so a restarted session can resume: see [dev/development-instructions.md](dev/development-instructions.md) sections 3 and 7. The git repo already exists (branch `main`, no remote): never run `git init`, never push.

## Plans (read before writing code)

| File | Content |
|---|---|
| [dev/functional-plan.md](dev/functional-plan.md) | What to build: features, flows, UI, acceptance criteria, out of scope |
| [dev/technical-plan.md](dev/technical-plan.md) | How to build it: stack, architecture, git commands, algorithms, testing, pitfalls |
| [dev/development-instructions.md](dev/development-instructions.md) | Orchestration flow, milestones M0 to M9, gates, subagent templates, stop rules, resume, kick-off prompt |
| `dev/progress.md` | Per-milestone status, commits, known issues (created at the start of the build) |
| `dev/decisions.md` | Deviations from the plans and why (created at the start of the build) |
| `dev/manual-test-checklist.md` | Checks only a human can do in Obsidian (created at the start of the build) |
| [dev/plan.md](dev/plan.md) | Planning summary and decisions taken with the product owner |
| [dev/assignment.md](dev/assignment.md) | Original request (background only) |

## Commands

All commands run from the repository root with npm and need Node 22.22.2 or later (the `engines` field of `package.json` is the source of truth). Dependencies are pinned to exact versions.

| Command | What it does |
|---|---|
| `npm install` / `npm ci` | Install dependencies (`npm ci` for a clean, lockfile-exact install) |
| `npm run dev` | Build `main.js` and `styles.css` in watch mode (inline sourcemap) and, when `MGIT_TEST_VAULT` points to a vault made by `scripts/make-test-vault.mjs` (it holds the `.mgit-test-vault` marker; the home folder, the filesystem root and the project folder are refused), copy `main.js`, `manifest.json` and `styles.css` into `$MGIT_TEST_VAULT/.obsidian/plugins/multi-git/` after every build. Otherwise it only builds and says why nothing is copied |
| `npm run build` | Production build: `main.js` without sourcemap, `styles.css`, no copy |
| `npm run typecheck` | `tsc --noEmit` over `src`, `tests` and `vitest.config.ts` |
| `npm run lint` | ESLint with `--max-warnings=0` (typescript-eslint type-checked, `eslint-plugin-obsidianmd`, import sorting, `no-console`, and the layer boundaries: `src/core` imports no `ui`, `settings` or Obsidian values, `src/ui` does not import `core/git`) |
| `npm test` | Vitest, once (`npm run test:watch` for watch mode). Node environment; a test file opts in to jsdom with `// @vitest-environment jsdom` |
| `npm run check:safety` | `scripts/check-safety.mjs`: forbidden git operations (force pushes, hard resets, history rewriting, `git clean` on directories) and DOM or logging APIs in `src/`, em dashes, American spellings in `src/ui/strings.ts`, skipped, focused, deleted or renamed-away tests |
| `npm run check` | All gates in order, stopping at the first failure: typecheck, lint, test, build, check:safety |
| `npm run test:perf` | Performance test, not part of `npm test` or `npm run check` (`vitest.perf.config.ts`, files `tests/perf/*.perf.ts`). It builds fixtures in a temp folder with isolated git config (a vault with 20 repositories, a repository with 5,000 commits made with `git fast-import`, a repository with 2,000 files), prints the measured times and asserts: discovery under 2 s, first history page (200 commits) under 1 s, status under 500 ms. Takes a few seconds |
| `npm run release` | Runs the full `npm run check`, then copies `main.js`, `manifest.json` and `styles.css` into `release/multi-git/` (ignored by git) and prints the three file sizes |
| `node scripts/make-test-vault.mjs <dir>` | Create a manual-test vault at `<dir>` (four repositories, a nested repository, two ready-made pull conflicts, incoming and outgoing review requests with notes, a review that conflicts when approved, and `<dir>/MGIT-TEST-CASES.md` listing what to try) with remotes and a colleague clone in `<dir>-remotes`. `<dir>` may start with `~/`. Refuses a non-empty `<dir>`, the home folder, the filesystem root, and a folder inside the project unless its name contains `test-vault`; `--force-recreate` rebuilds only a vault this script created |

Notes:

- Typical manual-test loop: `node scripts/make-test-vault.mjs ~/mgit-test-vault`, open that folder as a vault in Obsidian, then `MGIT_TEST_VAULT=~/mgit-test-vault npm run dev`.
- Tests that need git use `tests/helpers/gitFixtures.ts` (isolated git config, temp folders, `createCollaboration()`); `obsidian` is aliased to `tests/stubs/obsidian.ts`.
- `check:safety` scans `src/` as plain text, so the words it forbids (for example the history-rewriting verb and the force flags) must not appear in `src/` at all, not even in comments. The one exception is the flag `--no-rebase`.

## Conventions

- British English in UI text, docs and comments. Never use the em dash character; use `:` or `,`. In Markdown, put a blank line before every list and around every table.
- CSS class prefix `.mgit-`; Obsidian CSS variables only; no `innerHTML`; no `console.*`.
- Layers: `src/core` (git and services, no DOM, never imports `ui`), `src/ui`, `src/shared`, `src/settings`; `src/main.ts` only wires things together.
- Git: argument arrays only, mutations serialised per repo, never force push, never `reset --hard`, never rebase, confirm destructive actions.
- Never run state-changing git commands against real user vaults; use the test vault and temp-dir fixtures.
- Use the skilldex context7 MCP for library and Obsidian API documentation.
- Do not deviate from a documented decision without reason: when one proves unworkable, pick the least surprising alternative within the safety rules and log it in `dev/decisions.md`.
