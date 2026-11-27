# Multi Git (Obsidian plugin)

A desktop-only Obsidian plugin that finds every git repository in a vault (vault = client, sub-folder = project repo) and manages them through a friendly right-sidebar UI. It covers repo selection, changes and commits, colour-coded branches with per-branch parked changes, fetch/pull/push, merge into main, git-native review branches, plain-language conflict resolution and a git graph. It uses plain git only, with no hosting-platform APIs.

## Current milestone

**M0 (scaffolding): not started.** Update this line at the end of every milestone.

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

To be filled in during M0 (`npm run dev`, `build`, `typecheck`, `lint`, `test`).

## Conventions

- British English in UI text, docs and comments. Never use the em dash character; use `:` or `,`. In Markdown, put a blank line before every list and around every table.
- CSS class prefix `.mgit-`; Obsidian CSS variables only; no `innerHTML`; no `console.*`.
- Layers: `src/core` (git and services, no DOM, never imports `ui`), `src/ui`, `src/shared`, `src/settings`; `src/main.ts` only wires things together.
- Git: argument arrays only, mutations serialised per repo, never force push, never `reset --hard`, never rebase, confirm destructive actions.
- Never run state-changing git commands against real user vaults; use the test vault and temp-dir fixtures.
- Use the skilldex context7 MCP for library and Obsidian API documentation.
- Do not deviate from a documented decision without reason: when one proves unworkable, pick the least surprising alternative within the safety rules and log it in `dev/decisions.md`.
