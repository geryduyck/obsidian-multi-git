# Multi Git: build progress

Maintained by the orchestrator. One entry per milestone, newest at the bottom. The source of truth for resuming a run (see development-instructions.md section 7).

## Run log

- Run started: 2026-11-27.
- Starting point: git repository on `main`, commit `bf5b6ce initial` already holds CLAUDE.md and the plans in `dev/`, so no separate "Plans" commit was needed.
- Environment: git 2.54.0, Node 22.23.2, npm 10.9.8.
- Process change from M1 onwards (decision #10): lighter per-milestone validation (orchestrator runs the gate and a quick review, no per-milestone verifier), dedicated verification in the final phase.

## Milestone status

| Milestone | Status |
|---|---|
| M0 Scaffolding and gates | done |
| M1 Environment, discovery, repo selection | not started |
| M2 Changes tab | not started |
| M3 Branches | not started |
| M4 Sync | not started |
| M5 Conflict resolution | not started |
| M6 Merge into main | not started |
| M7 Reviews | not started |
| M8 History graph | not started |
| M9 Polish | not started |
| Final phase | not started |

## Known issues

None yet.

## Milestone entries

## M0: scaffolding and gates
- Status: done
- Commit: M0 commit on `main` (see `git log`)
- Summary: npm project with pinned dependencies, TypeScript strict, esbuild (merge bundled, Obsidian packages external), ESLint with obsidianmd rules, Vitest with obsidian stub and real-git fixtures (`createCollaboration()`), CSS build, safety gate, test-vault generator and dev copy step. Plugin shell registers the `multi-git-sidebar` view, ribbon icon and `multi-git:open` command.
- Main files: package.json, esbuild.config.mjs, eslint.config.mjs, vitest.config.ts, src/main.ts, src/ui/sidebar/MultiGitView.ts, src/settings/SettingsTab.ts, tests/helpers/gitFixtures.ts, scripts/check-safety.mjs, scripts/make-test-vault.mjs
- Tests: 241 in 14 files (far more than M0 needed, mostly tooling tests), all gates green: yes (run by the orchestrator)
- Fix rounds: 1 hardening pass on verifier minor findings, verifier verdict: PASS
- Deviations: decisions.md #1 to #9
- Known issues: safety check is regex based (not a tokeniser), so unusual spellings of forbidden git commands could slip through; deleted-test check only sees changes against HEAD (a deletion already committed is not flagged). The "no console / no innerHTML" rules are also enforced by ESLint.

