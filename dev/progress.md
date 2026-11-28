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
| M1 Environment, discovery, repo selection | done |
| M2 Changes tab | done |
| M3 Branches | done |
| M4 Sync | done |
| M5 Conflict resolution | done |
| M6 Merge into main | done |
| M7 Reviews | done |
| M8 History graph | done |
| M9 Polish | done |
| Final phase | done (release candidate 0.1.0) |

## Known issues

None yet.

## Milestone entries

## M0: scaffolding and gates
- Status: done
- Commit: 12ada3a
- Summary: npm project with pinned dependencies, TypeScript strict, esbuild (merge bundled, Obsidian packages external), ESLint with obsidianmd rules, Vitest with obsidian stub and real-git fixtures (`createCollaboration()`), CSS build, safety gate, test-vault generator and dev copy step. Plugin shell registers the `multi-git-sidebar` view, ribbon icon and `multi-git:open` command.
- Main files: package.json, esbuild.config.mjs, eslint.config.mjs, vitest.config.ts, src/main.ts, src/ui/sidebar/MultiGitView.ts, src/settings/SettingsTab.ts, tests/helpers/gitFixtures.ts, scripts/check-safety.mjs, scripts/make-test-vault.mjs
- Tests: 241 in 14 files (far more than M0 needed, mostly tooling tests), all gates green: yes (run by the orchestrator)
- Fix rounds: 1 hardening pass on verifier minor findings, verifier verdict: PASS
- Deviations: decisions.md #1 to #9
- Known issues: safety check is regex based (not a tokeniser), so unusual spellings of forbidden git commands could slip through; deleted-test check only sees changes against HEAD (a deletion already committed is not flagged). The "no console / no innerHTML" rules are also enforced by ESLint.

## M1: environment, discovery, repo selection
- Status: done
- Commit: 37b8143
- Summary: GitEnvironment (login-shell PATH, non-interactive env), GitRunner, OperationQueue, GitError mapping, paths, RepoDiscovery (multi and single mode), RepoStore with events, DataStore with migration; sidebar header (RepoSelector, branch chip placeholder, sync buttons disabled, tab strip, overflow menu), settings, FP 4.3 states, rescan command.
- Main files: src/core/git/*, src/core/discovery/RepoDiscovery.ts, src/core/repo/RepoStore.ts, src/core/paths.ts, src/settings/*, src/shared/*, src/ui/sidebar/*
- Tests: +182 (423 total), all gates green: yes (run by the orchestrator, quick review only, no verifier by decision #10)
- Fix rounds: 0
- Deviations: decisions.md #11
- Known issues: for M4: `GIT_SSH_COMMAND=ssh -o BatchMode=yes` overrides the user's `core.sshCommand`; Git Credential Manager may still show a UI despite `GIT_TERMINAL_PROMPT=0` (consider `GCM_INTERACTIVE=never`). A login shell whose start-up file hangs delays the first git lookup by up to 10 s. Real Obsidian `Setting`/`Menu` rendering is only covered by the stub.

## M2: Changes tab
- Status: done
- Commit: 742dd49
- Summary: StatusService (porcelain v2 parser), ChangesService (stage, unstage, discard, commit, all through OperationQueue), EditorFlush, refresh triggers, ChangesPanel (groups, list/tree, row and group actions), CommitBox (Cmd/Ctrl+Enter, stage-all-and-commit, on-main warning), ConfirmModal/BaseModal, DiffService and DiffView on MergeView.
- Main files: src/core/services/{StatusService,ChangesService,DiffService}.ts, src/core/git/statusParser.ts, src/ui/sidebar/{ChangesPanel,CommitBox,FileRow}.ts, src/ui/views/DiffView.ts, src/ui/integration/{EditorFlush,refreshTriggers,openers}.ts
- Tests: +235 (658 total), all gates green: yes (orchestrator run; discard path reviewed by hand)
- Fix rounds: 0
- Deviations: decisions.md #12
- Known issues: dropdown dirty dot for the selected repo counts untracked files while other repos use the `-uno` summary (inconsistent); binary diff shows only "Binary file changed" (image side-by-side from TP 4.3 not built); row actions show no spinner; files marked intent-to-add are skipped by discard.

## M3: branches
- Status: done
- Commit: b925290
- Summary: BranchService (single for-each-ref read, create/switch/rename/delete with service-enforced protection), default branch detection, BranchColourService, ParkedChangesService (per-branch stash), SwitchFlow with injected guard, BranchesPanel, BranchChip popover, Create/Rename/Colour/SwitchGuard modals, status bar item, folder menu, commands, palette and main-branch settings.
- Main files: src/core/services/{BranchService,ParkedChangesService,SwitchFlow,BranchColourService}.ts, src/core/git/{branchParser,stashParser}.ts, src/ui/sidebar/{BranchesPanel,BranchChip}.ts, src/ui/modals/*Branch*.ts, src/ui/integration/{StatusBarItem,folderMenu,BranchActions}.ts
- Tests: +246 (904 total), all gates green: yes (orchestrator run; delete and rename force flags reviewed by hand)
- Fix rounds: 0
- Deviations: decisions.md #13
- Known issues: parked-restore conflict flow is M5 (until then only a notice plus the Conflicts group, switching away is blocked); parked changes of a deleted branch stay in the stash list with no UI; remote delete runs inside the repo queue (slow network blocks other operations up to 60 s); counting versus main runs one rev-list per branch (4 at a time) and the list is not windowed, so hundreds of branches may be slow; the dropdown dot for a never-selected repo is neutral until its branches are read.

## M4: sync
- Status: done
- Commit: f2f2581
- Summary: SyncService (fetch --prune, pull --no-rebase, push with upstream, never forced), PullFlow with the dirty guard (park, pull, restore), lastFetchedAt from FETCH_HEAD, ahead/behind counters with tooltip, enabled Fetch/Pull/Push buttons with spinner and Cancel after 60 s of silence, friendly error messages with "Show details", core.sshCommand honoured, GCM_INTERACTIVE=never, commands fetch/pull/push.
- Main files: src/core/services/{SyncService,PullFlow}.ts, src/core/git/fetchHead.ts, src/ui/sidebar/{SyncButtons,AheadBehind}.ts, src/ui/integration/{SyncActions,syncErrors}.ts, src/ui/modals/ErrorDetailsModal.ts
- Tests: +130 (1034 total), all gates green: yes (orchestrator run; push, pull and fetch call sites reviewed by hand)
- Fix rounds: 0
- Deviations: decisions.md #14
- Known issues: for M5, after a park-and-pull that ends in a conflict the parked changes stay parked and nothing restores them when the merge finishes; a user's `core.askPass` could still open a dialog (the 60 s silence limit ends it); a cancel during the merge step of `git pull` is untested; remote branch delete still runs inside the repo queue.

## M5: conflict resolution
- Status: done
- Commit: 6fa980e
- Summary: conflict marker parser and builder (pure), ConflictService (whole-file, delete choices, per-section save, binary versions, finish and cancel for merges and parked restores), merge context model with generated Mine/Theirs labels, ConflictBanner, ConflictResolverView (cards, word diff, bulk actions, Edit), "Resolve with Multi Git" notice, park-and-pull continuation (parked changes come back after Finish or Cancel), external (terminal) merges detected.
- Main files: src/core/conflicts/*, src/core/services/ConflictService.ts, src/ui/sidebar/ConflictBanner.ts, src/ui/views/ConflictResolverView.ts, src/ui/integration/{ConflictActions,conflictNotice}.ts, src/ui/conflicts/mergeLabels.ts
- Tests: +145 (1179 total), all gates green: yes (orchestrator run; cancel path and file removal reviewed by hand)
- Fix rounds: 0
- Deviations: decisions.md #15
- Known issues: for M6, a squash merge conflict has no MERGE_HEAD so `finish` cannot commit it (M6 needs its own finish path); merge state is in memory only (after a restart the context is re-detected, but the "restore parked changes after Finish" continuation is lost, the changes stay parked); cherry-pick or rebase conflicts started in a terminal show files in the banner but Finish and Cancel only handle merges and parked restores; markdown notes that document conflict markers inside a conflicted file are read as real sections; resolver decisions are not reloaded if the file changes elsewhere; bundle grew to about 580 KB (diff package); full test suite now takes about 100 s.

## M6: merge into main
- Status: done
- Commit: 903336f
- Summary: MergeService (merge commit, squash, preview, abort), MergeFlow state machine (save notes, dirty guard, switch to main, optional pull main, merge, conflict banner resume, push main, delete branch) reusable with a remote source for M7, squash-conflict variant of the merge context (finish by commit, cancel by `reset --merge`), MergeModal, entry points (row menu, chip popover, command `multi-git:merge-into-main`).
- Main files: src/core/services/{MergeService,MergeFlow}.ts, src/ui/modals/MergeModal.ts, src/ui/integration/MergeActions.ts
- Tests: +86 (1265 total), all gates green: yes (orchestrator run; merge, delete and push call sites reviewed by hand)
- Fix rounds: 0
- Deviations: decisions.md #16
- Known issues: merge flow state is in memory only (after a restart during a conflict, Finish commits as a plain merge but push and delete do not continue); M7's Approve must fetch before calling `mergeSource` (preview and "pull main first" rely on the last fetch); cancelling a squash after re-editing an already staged file in the editor makes `reset --merge` refuse ("Could not cancel"); a successful merge can show several separate notices; the full suite takes about 120 s.

## M7: reviews
- Status: done
- Commit: 3b28472
- Summary: ReviewService (list, author and status from `Multi-Git-Review` trailers, notes written with commit-tree and pushed without checkout, author-side request review via commit-tree and a guarded update-ref), ReviewFlow (fetch, approved note, fetch, MergeFlow with a remote source), ReviewsPanel (Incoming, Outgoing, Approved groups, cards, status badges, inline View changes with diffs), ReviewNoteModal, approve variant of MergeModal, Request review entries and command.
- Main files: src/core/services/{ReviewService,ReviewFlow}.ts, src/core/git/{reviewTrailers,reviewLog,nameStatus}.ts, src/ui/sidebar/{ReviewsPanel,ReviewCard}.ts, src/ui/modals/ReviewNoteModal.ts, src/ui/integration/ReviewActions.ts
- Tests: +116 (1381 total), all gates green: yes (orchestrator run; note push and update-ref call sites reviewed by hand)
- Fix rounds: 0
- Deviations: decisions.md #17
- Known issues: "Check out to test" does not update an existing local copy that is behind (the reviewer has to Pull); after a rejected author-side push the "Pull" button pulls the current branch, which may not be the shared one; the review list repeats a few cheap git calls on every refresh and does not de-duplicate overlapping calls; "Last fetched" text is redrawn on events only, not on a timer.

## M8: history graph
- Status: done
- Commit: 8e66dae
- Summary: GraphService (paged `git log` with a fixed-field parser, `%D` parser, GraphSession), pure incremental `layoutPage`, HistoryPanel (windowed rows, one SVG per row, sentinel paging, All/Current filter, commit details panel, context menu with Create branch from here and Copy commit hash, review-note icon and label), history page size setting.
- Main files: src/core/git/{graphLog,graphLayout}.ts, src/core/services/GraphService.ts, src/ui/sidebar/{HistoryPanel,HistoryRow,graphSvg,CommitDetailsPanel}.ts
- Tests: +130 (1511 total), all gates green: yes (orchestrator run; log arguments reviewed by hand)
- Fix rounds: 0
- Deviations: decisions.md #18
- Known issues: tags created outside Obsidian only appear after the next reload; a selected commit beyond the first page stays selected until the history has fully loaded; the graph cell is capped at 10 lanes (commits further out are clipped); `aria-setsize` not set on the virtual list (M9); HistoryPanel.ts is about 630 lines (could be split in M9). Measured: first page of 200 commits on a 5,000-commit repo with 100 side branches took 36 ms (git, parse and layout).

## M9: polish
- Status: done
- Commit: M9 commit on `main` (see `git log`)
- Summary: accessibility pass (tab roles and keys, dialog focus trap and return, popover roles, live-region announcer, alerts for failures, `aria-setsize` on history rows, focus-visible and reduced-motion), CSS colour pass (all hard-coded colours replaced by Obsidian variables, test guards it), FP 4.3 and FP 15 state review (one gap fixed: deleted remote branch leaves the Reviews list), FP 13 integration check, perf test (`npm run test:perf`), README.md, `npm run release`, rejected-push "Pull" button only for the current branch, "Last fetched" redraw every 60 s.
- Main files: README.md, scripts/release.mjs, vitest.perf.config.ts, tests/perf/performance.perf.ts, src/shared/Announcer.ts, src/ui/sidebar/BusyAnnouncer.ts, src/ui/modals/BaseModal.ts
- Tests: +13 (1524 total), all gates green: yes (orchestrator run, perf test run by the orchestrator)
- Fix rounds: 0
- Deviations: decisions.md #19
- Performance (this machine): discovery of 20 repos 5 ms (target 2 s), first history page of 200 commits on a 5,000-commit repo 32 ms (target 1 s), status of 2,000 files 71 ms (target 500 ms). All targets met.
- Known issues: while another operation runs, stage and unstage buttons stay enabled and their clicks are queued with no spinner (only the commit button shows the busy state); HistoryPanel.ts is about 640 lines; the branch switcher command uses Obsidian's own search dialog (its own focus handling); busy announcements cover only the selected repository.

## Final phase
- Clean install (`rm -rf node_modules && npm ci`), `npm run check` and `npm run build`: all green (91 files, 1524 tests, 0 vulnerabilities).
- Two read-only final verifiers ran in parallel (coverage matrix against the functional plan; safety and git flows with real-git reproductions). Both returned FAIL. No blocking findings; the coverage matrix is otherwise DONE for every FP section and acceptance criterion.
- Important findings to fix (all reproduced or confirmed):
  - Round A (parking, discard, branch deletion, merge cleanup): F1 discard of an intent-to-add rename empties the file; F2 deleting a remote branch destroys commits that exist only on the shared copy (also during Approve when the author pushed late); F3 "Park changes and merge" plus "Delete branch" strands the parked work; F4 a failed parked restore applies part of the stash with a meaningless message, F8 fallback `stash pop` conflict not detected, F15 `symbolic-ref --short` wrong when a tag has the branch's name.
  - Round B (conflicts, repo disappearance, review checkout, wording): F5 a terminal cherry-pick or revert can be classified as a parked restore and Finish drops the stash; F11 resolver save overwrites a file changed on disk; F12 Cancel fails after a resolved file is edited again; F13 external rebase conflict shows Mine and Theirs inverted; F16 commit without a git identity gives a dead-end message; C1 selected repo that disappears is not rescanned automatically (FP 4.3); C2 "Check out to test" leaves a stale local copy; F17 wording ("HEAD", "clean tree", "next commit").
- Minor findings left as known issues: F6 cancel of a parked restore removes a pre-existing empty folder; F7 no per-repo re-entrancy guard in SwitchFlow (misfiled park under a double run, nothing lost); F9 parked changes made on a detached HEAD cannot be restored from the UI; F10 "Commit first" stages everything and Cancel leaves it staged; DiffService revs are not validated; image side-by-side preview for binary diffs not built; dropdown dirty dot and colours for never-selected repos; status bar repo not refreshed by vault events unless selected; tests missing for sidebar-visible refresh and for excluded-folder or depth rescans; `main.ts` and `HistoryPanel.ts` are about 640 lines.
- After both fix rounds: re-run the gate, ask the safety verifier to re-run its reproductions against the fixed code, then finalise the checklist, generate the test vault and commit "Release candidate 0.1.0".

### Final phase outcome
- Fix round A (commit 8f94cc3): F1, F2, F3, F4, F8, F15. Fix round B (commit a1847fb): F5, F11, F12, F13, F16, C1, C2, F17. Round C (release candidate commit): M1 to M6 leftovers from the re-verification (stash never dropped for a restore that was only detected, rename-aware stash comparison, cancel of a restore after re-editing, pull of a branch named like a tag, 8 second limit when inspecting the shared copy, two wording fixes).
- Re-verification by the safety verifier against HEAD a1847fb: PASS, every original reproduction fixed, no regression above minor.
- Final gate (orchestrator run): typecheck, lint (zero warnings), 91 test files with 1575 tests, production build, safety check all green; `npm ci` clean install earlier in the phase gave 0 vulnerabilities. Performance targets met by a wide margin (see M9).
- Test vault generated at `test-vault/` (remotes in `test-vault-remotes/`, both git-ignored) with the release build installed in `test-vault/.obsidian/plugins/multi-git/`.
- Remaining known issues (all minor): deleting a branch from the Branches tab while it holds parked changes strands them (the dialog warns); cancelling a parked-restore conflict can remove a pre-existing empty folder; concurrent switch runs could misfile parked work (nothing lost, modal overlay makes it unlikely); parked changes made on a detached HEAD cannot be restored from the UI; "Commit first" stages everything and Cancel leaves it staged; image side-by-side preview for binary diffs is not built; dropdown dirty dot and colours for repos never selected; the status bar repo is only refreshed on vault events when it is the selected repo; a terminal `stash pop` whose files overlap a stranded Multi Git entry is still read as a restore (accepted heuristic, the stash is now kept); merge flow state is in memory only (after a restart push and delete steps do not continue); `main.ts` and `HistoryPanel.ts` are about 640 lines.

