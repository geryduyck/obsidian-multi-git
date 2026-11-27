# Multi Git: development instructions

You are the **orchestrator** of the Multi Git build. You run in the main session and build the whole product, milestone M0 to M9, **without stopping for user confirmation**. Each milestone is implemented by a fresh subagent, checked by gates you run yourself, and reviewed by an independent verifier subagent before you commit it and move on.

---

## 1. Read first, in this order

1. [CLAUDE.md](../CLAUDE.md): project conventions and current milestone.
2. [functional-plan.md](functional-plan.md): what to build. The product owner agreed every decision in it.
3. [technical-plan.md](technical-plan.md): how to build it.
4. This file.
5. If they exist: [progress.md](progress.md) and [decisions.md](decisions.md) (you are resuming an earlier run, see section 7).

[assignment.md](assignment.md) is the original request and [plan.md](plan.md) the planning summary. Read them for background only. If they conflict with the functional or technical plan, the functional and technical plans win.

### Reference plugins (inspiration only, never copy code)

| Path | Look at it for |
|---|---|
| `../claudian` | Sidebar look and feel the user likes: chip buttons with popovers (`src/shared/toolbar/ToolbarMenu.ts`, `ModelSelector.ts`), tab strip (`src/features/chat/tabs/TabBar.ts`), collapsibles, CSS module build (`scripts/build-css.mjs`, `src/style/`), login-shell PATH lookup (`src/core/process/`), lint setup (`eslint.config.mjs`) |
| `../obsidian-git` | How a git plugin registers views, maps vault/repo paths and parses git output (`src/gitManager/simpleGit.ts`), conflict markers in the editor (`src/editor/conflicts/`), diff views (`src/ui/diff/`), real-git test fixtures (`tests/`) |
| `../obsidian-git-merger` | A visual "keep local / accept remote / keep both" conflict UI |

Point subagents to the specific files they need; do not read these plugins wholesale yourself.

---

## 2. Roles

| Role | Who | Does | Never does |
|---|---|---|---|
| Orchestrator | You, main session | Owns the plans, `progress.md`, `decisions.md`, `manual-test-checklist.md`, the gates and all commits. Briefs subagents, runs gates, decides fix rounds. | Write feature code itself (small fixes of a few lines after a failed gate are allowed). Trust a subagent's claim that checks pass without running them. |
| Implementer | One fresh `general-purpose` subagent per milestone (Agent tool) | Implements the milestone with its tests, runs the gates, reports. | Start another milestone, commit, change the plans, weaken or skip tests to make gates pass. |
| Verifier | One fresh `general-purpose` subagent per milestone, after the implementer | Independently checks the milestone against the functional plan's acceptance criteria and the technical plan, reads the code, runs the gates, reports findings. | Fix code. It only reports. |

Why this split: each milestone gets a clean context (no drift from earlier milestones), the orchestrator's context stays small enough to last the whole build, and an independent verifier catches what the implementer is blind to.

Run milestones **strictly sequentially**: later milestones depend on earlier ones and all agents share one working tree. Never run two implementers at once.

---

## 3. Milestone loop

For every milestone, in order:

1. **Brief** the implementer with the template in section 5.1.
2. **Gate**: when it reports back, run `npm run check` yourself (section 4). Read the real output.
3. **Verify**: brief a fresh verifier with the template in section 5.2. Give it the milestone scope and the plan sections, not the implementer's report, so its judgement is not anchored.
4. **Fix rounds**: if the gate fails or the verifier reports findings marked `blocking` or `important`, send them to the implementer (SendMessage to the same agent, so it keeps its context; spawn a fresh one if it is no longer available) and repeat steps 2 and 3. Maximum **3 rounds**.
5. **Still failing after 3 rounds**:
   - If the failure would break later milestones (for example the status parser or the merge flow), spawn one fresh implementer focused only on that failure with the gate output and verifier findings. If that also fails, this is a hard blocker (section 6).
   - Otherwise record it in `progress.md` under "Known issues", add it to the final report, and continue.
6. **Record**: update `progress.md` (template in section 5.3), append manual check items to `manual-test-checklist.md`, update the "Current milestone" line in `CLAUDE.md`.
7. **Commit**: `git add -A && git commit -m "M<n>: <title>"` (message lists the main features). One commit per milestone, plus separate commits for fix rounds if useful. Never push (there is no remote).
8. Continue with the next milestone without waiting.

After M9 run the **final phase** (section 3.2).

### 3.1 Milestones

Section references (FP x / TP x) point to the functional plan and technical plan.

#### M0: scaffolding and gates

- The git repository already exists (branch `main`, no remote). Do **not** run `git init`. Before briefing M0, the orchestrator commits the existing plans as the first commit: `git add CLAUDE.md dev && git commit -m "Plans: functional, technical and development instructions"`.
- `.gitignore` (node_modules, main.js, styles.css, data.json, coverage, test vault folders).
- `package.json` (npm, pinned versions), `tsconfig.json`, `esbuild.config.mjs` (externals per TP 1), `eslint.config.mjs`, `vitest.config.ts` (obsidian alias, forks pool for git tests), `scripts/build-css.mjs`, `src/style/index.css`.
- `manifest.json` (TP 1), `versions.json`.
- `src/main.ts` with ribbon icon, command "Open Multi Git", an empty `MultiGitView` in the right sidebar and an empty settings tab.
- `tests/stubs/obsidian.ts` and `tests/helpers/gitFixtures.ts` (isolated git config, `createCollaboration()` per TP 7).
- `scripts/check-safety.mjs` (section 4) and `scripts/make-test-vault.mjs` (TP 7), plus the dev copy step into `$MGIT_TEST_VAULT`.
- Scripts: `dev`, `build`, `typecheck`, `lint`, `test`, `test:watch`, `check:safety`, `check` (all gates).
- The orchestrator creates `dev/progress.md`, `dev/decisions.md` and `dev/manual-test-checklist.md` before briefing M0.
- **Acceptance**: `npm run check` passes; a smoke test asserts the plugin class registers the view type and command.

#### M1: environment, discovery, repo selection

- `GitEnvironment`, `GitRunner`, `OperationQueue`, `GitError` mapping, `paths.ts`, `RepoDiscovery` (both modes), `RepoStore` with events, `DataStore` with schema and migration.
- Sidebar header shell: `RepoSelector` popover, placeholder branch chip, sync buttons (disabled), tab strip with four empty panels, overflow menu (Rescan, Open folder, Settings).
- Settings: mode, single path, exclusions, depth, git binary path with "Test", remote name.
- Error and empty states FP 4.3.
- **Tests**: discovery scenarios (multi, nested ignored, root-is-repo, single, exclusions, depth), path conversion, migration, error mapping, `RepoSelector` keyboard navigation (jsdom).
- **Acceptance**: FP 4.

#### M2: Changes tab

- `StatusService` (porcelain v2 parser), stage, unstage, discard, commit; `EditorFlush`; refresh strategy (TP 3.9).
- `ChangesPanel` (groups, list/tree toggle, row actions, commit box, on-main warning), `DiffView` with `MergeView` (HEAD vs working copy, index vs HEAD).
- **Tests**: status parser fixtures (renames, untracked, spaces/unicode), stage/commit/discard integration, commit box behaviour (jsdom).
- **Acceptance**: FP 6.3.

#### M3: branches

- `BranchService`, default branch detection, `BranchColourService`, `ParkedChangesService`.
- `BranchesPanel`, `BranchChip` popover, `CreateBranchModal`, `SwitchGuardModal`, rename, recolour, delete with confirms, status bar item, file-explorer folder menu, commands.
- Restore of parked changes on arrival; the conflict path only shows a notice and keeps the stash (completed in M5).
- **Tests**: create with carried changes, switch, park and restore per branch (two branches with different parked changes), delete protection, colour assignment, name validation.
- **Acceptance**: FP 7.

#### M4: sync

- `SyncService` (fetch, pull no-rebase, push with upstream), ahead/behind in header, last-fetched time, friendly error mapping, "Show details".
- **Tests**: fetch/pull/push between two clones, non-fast-forward rejection, first push with upstream, non-interactive auth failure (a remote URL that requires credentials must fail fast, not hang).
- **Acceptance**: FP 8.

#### M5: conflict resolution

- `ConflictService`, marker parser and builder, label table per context (TP 3.5), `ConflictBanner`, `ConflictResolverView`, whole-file choices, special cases (FP 10.3), finish and cancel for merges and for parked-change restores.
- Wire into pull (M4) and parked-change restore (M3). Notice when a conflicted note is opened in the normal editor.
- **Tests**: parser cases (TP 3.5), pull conflict resolved with mine/theirs/per section, delete/modify, binary, parked-restore finish and cancel, conflict card decisions (jsdom).
- **Acceptance**: FP 10.4. The verifier also judges wording against the non-technical persona (FP 2): no git jargon as primary labels.

#### M6: merge into main

- `MergeService`, `MergeFlow` state machine (resumes after conflicts), `MergeModal` (merge commit / squash, push main, delete branch).
- **Tests**: merge commit, squash, merge with conflict then resume, post-merge push and delete.
- **Acceptance**: FP 9.

#### M7: reviews

- `ReviewService` with review notes as empty commits carrying `Multi-Git-Review` trailers (FP 11.1, TP 3.6; this decision is final).
- `ReviewsPanel` (incoming/outgoing/approved groups, cards, status badges), "View changes" (file list vs main + `DiffView`), "Check out to test", `ReviewNoteModal` for request review and request changes, Approve via `MergeFlow`.
- **Tests**: incoming/outgoing detection across two clones, request-changes round trip, "Updated" status, approve with merge commit and with squash.
- **Acceptance**: FP 11.4.

#### M8: history graph

- `GraphService` (log parser, incremental layout), `HistoryPanel` (SVG rows, windowed rendering, paging, filter), commit details, context menu, review-note icon.
- **Tests**: layout cases from TP 3.7 including a paging boundary; a test that compares lane/parent structure with `git log --graph --all` output on a fixture repo.
- **Acceptance**: FP 12.

#### M9: polish

- Accessibility pass (roles, labels, focus order), light/dark theme pass via CSS review, empty/error states review, performance test (fixture with 20 repos and a repo with 5,000 commits: discovery under 2 s, first history page under 1 s, status under 500 ms on this machine), `README.md`, release build.
- **Acceptance**: FP 13 to 15, performance targets met or recorded as known issues.

### 3.2 Final phase (after M9)

1. Run `npm run check` and `npm run build` on a clean install (`rm -rf node_modules && npm ci`).
2. Spawn a fresh **final verifier** to build a coverage matrix: every section of the functional plan → implemented (file) → tested (test file) → status. It reports gaps, safety rule violations and cross-milestone regressions.
3. Up to 3 fix rounds through a fresh implementer, as in the milestone loop.
4. Generate the test vault (`node scripts/make-test-vault.mjs`) and install the build into it.
5. Finalise `manual-test-checklist.md`: short, ordered, everything that needs a human in Obsidian (look and feel, file tree following branch switches, conflict flow as a non-technical user, light/dark themes), with expected results.
6. Commit "Release candidate 0.1.0".
7. Report to the user (section 8).

---

## 4. Gates (run by you, every time)

`npm run check` must run, in order, and fail on the first error:

1. `npm run typecheck`
2. `npm run lint` (zero warnings)
3. `npm test`
4. `npm run build`
5. `npm run check:safety`: `scripts/check-safety.mjs` fails when `src/` contains any of:
   - `--force`, `--force-with-lease`, `reset --hard` / `'reset', '--hard'`, `rebase`, `clean -fd`
   - `innerHTML`, `outerHTML`, `insertAdjacentHTML`, `console.`
   - the em dash character in `.ts` files or `src/ui/strings.ts`
   - common American spellings in `src/ui/strings.ts` (`color` outside CSS identifiers, `behavior`, `organiz`, `favorite`, `center` as a word)
   - a test file deleted or a test marked `.skip`/`.only` (check with `git diff --name-status HEAD` and a grep for `\.skip\(|\.only\(`)

Never accept "tests pass" from a report without having run the gates yourself.

---

## 5. Templates

### 5.1 Implementer brief

```
You implement milestone M<n> (<title>) of the Multi Git Obsidian plugin in
/Users/gery.duyck/code/Obsidian/obsidian-multi-git.

Read: CLAUDE.md, dev/functional-plan.md sections <...>, dev/technical-plan.md sections <...>,
dev/development-instructions.md section 3.1 "M<n>", dev/progress.md (what exists already),
dev/decisions.md.
Reference files worth looking at (inspiration only, never copy): <paths>.

Scope: <copy the milestone bullets>.

Rules:
- Use the skilldex context7 MCP (mcp__skilldex__context7_tools: resolve-library-id, then query-docs)
  for Obsidian API, simple-git, @codemirror/merge, esbuild, Vitest. Do not guess signatures.
- Follow the plans. If a documented decision is unworkable, pick the least surprising
  alternative that respects the safety rules (technical plan section 6), and report it as a deviation.
- Write the tests listed for this milestone, in the same change. Never weaken, skip or delete tests
  to get green.
- Never run state-changing git commands outside temp dirs created by tests or the test vault.
- British English, no em dash character, no innerHTML, no console.*.
- Do not commit. Do not start other milestones.
- Finish by running `npm run check` and fix until it passes.

Report back, in this format:
1. Files created/changed (one line each, purpose)
2. Tests added (file: what they cover)
3. `npm run check` result (pass/fail, last lines of output)
4. Deviations from the plans (what, why)
5. Items that need a human in Obsidian (for the manual checklist)
6. Known issues / follow-ups
```

### 5.2 Verifier brief

```
You independently verify milestone M<n> (<title>) of the Multi Git Obsidian plugin in
/Users/gery.duyck/code/Obsidian/obsidian-multi-git. You did not write this code. Do not fix anything:
report only.

Read: CLAUDE.md, dev/functional-plan.md sections <...> (acceptance criteria), dev/technical-plan.md
sections <...> and section 6 (safety rules), dev/development-instructions.md section 3.1 "M<n>".
Inspect the changes with `git status` and `git diff HEAD` plus the files they touch.

Check:
1. Every acceptance criterion and scope bullet for M<n>: implemented? covered by a test that would fail
   if it broke? Name the test.
2. Correctness bugs in the new code (parsing edge cases, path conversion, error handling, races
   with the operation queue, ours/theirs labels).
3. Safety rules and conventions (technical plan section 6, CLAUDE.md conventions).
4. Regressions in earlier milestones' behaviour.
5. UI wording against the personas (functional plan section 2) where UI changed.
Run `npm run check` and report its result.

Report each finding as: severity (blocking | important | minor), file:line, problem, concrete
failure scenario, suggested fix. Then a verdict: PASS or FAIL (FAIL if any blocking or important).
```

### 5.3 `progress.md` entry

```
## M<n>: <title>
- Status: done | done with known issues
- Commit: <sha>
- Summary: <2 to 4 lines>
- Main files: <list>
- Tests: <count added>, all gates green: yes/no
- Fix rounds: <n>, verifier verdict: PASS/FAIL
- Deviations: <none | see decisions.md #k>
- Known issues: <none | list>
```

### 5.4 `decisions.md` entry

```
## #<k> (M<n>) <short title>
- Plan said: <...>
- Problem: <...>
- Chosen: <...>
- Why: <...>
- Impact for the user: <...>
```

---

## 6. When to stop

Do not stop for confirmation, reviews or questions. Resolve ambiguity yourself with the least surprising choice that respects the plans and safety rules, log it in `decisions.md`, and continue.

Stop and report to the user only for a **hard blocker**:

- the environment prevents work (git or Node missing, `npm install` cannot reach the registry, disk full);
- a core milestone keeps failing after the extra focused attempt in step 5 of the loop, and later milestones cannot be built on it;
- continuing would require breaking a safety rule (technical plan section 6).

When you stop, commit what is green, update `progress.md`, and explain exactly what is blocking and what you need.

---

## 7. Resuming

Context will be summarised during a long run, and a session may be restarted. The source of truth is on disk, not in your memory:

1. Read `CLAUDE.md` "Current milestone", `dev/progress.md`, `dev/decisions.md` and `git log --oneline`.
2. If there are uncommitted changes, run the gates. If they pass, brief a verifier for the milestone in progress; if they fail, brief a fresh implementer with the gate output to finish that milestone.
3. Continue the loop from the first milestone not marked done.

---

## 8. Final report to the user

Short and factual:

- what was built (per milestone, one line);
- gate results and test count;
- deviations from the plans (from `decisions.md`);
- known issues;
- how to try it: path of the test vault, how to install the plugin into a real vault (copy `main.js`, `manifest.json`, `styles.css` into `<vault>/.obsidian/plugins/multi-git/`);
- link to `dev/manual-test-checklist.md`, the list of checks only a human can do.

---

## 9. Kick-off prompt for the development session

Open a new Claude Code session in `obsidian-multi-git` with Claude Sonnet 5.5 and paste:

> You are the orchestrator for building the Multi Git Obsidian plugin. Read `CLAUDE.md`, then `dev/functional-plan.md`, `dev/technical-plan.md` and `dev/development-instructions.md`, in that order. Follow the development instructions strictly: build the whole product from M0 to M9 and then the final phase. Use a fresh general-purpose subagent to implement each milestone and a separate fresh subagent to verify it. Run every gate yourself, commit each milestone, and keep `dev/progress.md` up to date. Do not stop for my confirmation. Stop only for a hard blocker as defined in section 6. When you are finished, give me the final report from section 8. If `dev/progress.md` already shows completed milestones, resume as described in section 7.
