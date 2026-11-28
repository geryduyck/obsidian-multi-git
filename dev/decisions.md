# Multi Git: decisions and deviations

Every deviation from the functional or technical plan is logged here, with the reason. Entries are numbered in the order they were taken.

Entry format:

```
## #<k> (M<n>) <short title>
- Plan said: <...>
- Problem: <...>
- Chosen: <...>
- Why: <...>
- Impact for the user: <...>
```

## Entries

## #1 (M0) esbuild pinned to 0.28.1
- Plan said: pin the current version of every dependency (`npm view`).
- Problem: on this machine esbuild 0.28.2 and 0.27.7 take about 10 s to start on every invocation; 0.28.0 and 0.28.1 start in under 0.01 s.
- Chosen: pin esbuild to 0.28.1.
- Why: a 10 s start-up on every build, watch restart and test that builds would slow the whole project.
- Impact for the user: none. Revisit when a newer esbuild no longer has the start-up cost.

## #2 (M0) typescript 6.0.3, @types/node 22.x, vite pinned explicitly
- Plan said: pin the current version of every dependency.
- Problem: typescript-eslint 8.74.0 requires typescript below 6.1.0, so the latest typescript (7.0.2) cannot be used. `@types/node` must match the local Node 22. vitest 5 needs `vite` as a peer.
- Chosen: typescript 6.0.3, `@types/node` 22.x, `vite` 8.4.0 pinned explicitly.
- Why: keeps lint, typecheck and tests consistent with each other.
- Impact for the user: none.

## #3 (M0) Explicit list of build externals
- Plan said: externals include `@codemirror/*` and `@lezer/*`.
- Problem: a wildcard would also externalise `@codemirror/merge`, which the same plan says must be bundled (Obsidian does not ship it).
- Chosen: an explicit list of the packages Obsidian provides (autocomplete, collab, commands, language, lint, search, state, view; lezer common, highlight, lr). `@codemirror/merge` is bundled and resolves state and view as externals.
- Why: matches the intent of TP 1 and is covered by a build test.
- Impact for the user: none.

## #4 (M0) Safety check allows the exact flag `--no-rebase`
- Plan said: `check:safety` fails when `src/` contains `rebase`.
- Problem: `SyncService` must pass `--no-rebase` to `git pull` (TP 3.5, functional plan section 8 "never rebases").
- Chosen: the exact token `--no-rebase` is allowed; every other occurrence of `rebase` still fails. Covered by tests.
- Why: the safety rule exists to forbid rebasing, and `--no-rebase` is the opposite.
- Impact for the user: none.

## #5 (M0) manifest.json carries an `author` field and minAppVersion 1.14.4
- Plan said: manifest as in TP 1, `minAppVersion` to be verified.
- Problem: Obsidian requires an `author` field. The latest Obsidian typings available are 1.14.4.
- Chosen: `author` is the git commit author name; `minAppVersion` is 1.14.4.
- Why: the manifest validates against Obsidian's rules.
- Impact for the user: change `author` in `manifest.json` if it should read differently.

## #6 (M0) Settings tab uses the declarative definitions API
- Plan said: `Setting` class in a settings tab (TP 1 UI row).
- Problem: the lint rule `obsidianmd/settings-tab/no-deprecated-display` flags the classic `display()` method in the installed Obsidian typings.
- Chosen: the settings tab implements `getSettingDefinitions()`. Later milestones that need richer controls (exclusions text area, git path with a "Test" button) use the declarative `control`/`action`/`render` items.
- Why: lint must pass with zero warnings and the rule reflects current Obsidian guidance.
- Impact for the user: none visible.

## #7 (M0) Lint rule on the plugin name in command names is off for `src/`
- Plan said: command "Open Multi Git".
- Problem: the obsidianmd rule forbids the plugin name in command names, and the agreed name contains it.
- Chosen: the rule is disabled for `src/` only.
- Why: the functional plan fixes the command wording.
- Impact for the user: none.

## #8 (M0) npm override for minimatch inside eslint-plugin-n
- Plan said: pin exact dependency versions.
- Problem: a transitive `minimatch` inside `eslint-plugin-n` had a reported vulnerability, so `npm audit` was not clean.
- Chosen: a nested `overrides` entry in `package.json` pins `minimatch` for `eslint-plugin-n` only.
- Why: keeps `npm audit` at zero findings without changing any direct dependency.
- Impact for the user: none (dev tooling only).

## #9 (M0) Extra helper files beyond the plan
- Plan said: the M0 file list in the development instructions.
- Problem: sharing the isolated git environment between fixtures and the test-vault script, and the dev copy step, needed small shared modules.
- Chosen: added `scripts/dev-copy.mjs`, `scripts/lib/isolated-git.mjs`, `tests/helpers/pluginManifest.ts` and `.npmrc` (`save-exact=true`).
- Why: avoids duplicated isolation logic, which is the thing most likely to drift.
- Impact for the user: none.

## #10 (process, from M0) Lighter validation per milestone, dedicated verification at the end
- Plan said: development-instructions sections 2 to 3: every milestone gets a fresh implementer, then a fresh independent verifier, with up to 3 fix rounds.
- Problem: the product owner found the M0 run too slow and too expensive (M0 alone took about 37 minutes for the implementer and 20 for the verifier, then a 12-item hardening pass on minor findings). Tooling tests were also far beyond what the milestone needed (48 tests for the safety script alone).
- Chosen (instruction from the product owner, applies to M1 onwards):
  - One fresh implementer per milestone, with a lean brief: build the milestone, write the tests listed for it (focused, not exhaustive), run `npm run check`.
  - The orchestrator runs `npm run check` itself and does a quick review (diff stat, skim the key files, confirm each acceptance criterion has a test by name). No per-milestone independent verifier.
  - Fix rounds only when a gate fails or the quick review finds a real defect: at most 1 or 2 rounds. Minor findings are logged in `progress.md` under Known issues, not fixed immediately.
  - Implementers update stale or affected earlier code as they go when a new milestone changes an interface.
  - After M9, the final phase runs dedicated verification: the coverage-matrix verifier and a focused safety and git-flow verifier (conflicts, merge, reviews, parked changes), then fix rounds for what they find.
  - Gold-plating of tooling (mutation-style tests of scripts, extra lint boundary work) is out unless a gate is actually unsafe.
- Why: the product owner asked for lightweight validation per step and heavier testing once the app is complete.
- Impact for the user: faster and cheaper build. Defects in earlier milestones may surface later, in the final phase, instead of straight after the milestone.

## #11 (M1) Git environment is filtered, plus small additions
- Plan said: set `GIT_TERMINAL_PROMPT=0`, `GIT_SSH_COMMAND`, `LC_ALL=C` (TP 3.1); simple-git instance per repo (TP 3.2).
- Problem: simple-git 4.1 refuses to start when `GIT_*`, `EDITOR`, `VISUAL`, `PAGER`, `SSH_ASKPASS` or `PREFIX` are present in the environment (this machine has `GIT_EDITOR`). The lint rule `hardcoded-config-path` forbids the literal `.obsidian`. simple-git rejects binary paths with brackets.
- Chosen: `GitEnvironment` drops those variables and keeps only `GIT_SSH_COMMAND`, `GIT_SSH`, `GIT_CONFIG_GLOBAL`, `GIT_CONFIG_SYSTEM`, `GIT_CONFIG_NOSYSTEM`, `GIT_EXEC_PATH`; `GitRunner` passes the `GIT_*` keys via `allowEnvironment`; `allowUnsafeCustomBinary: true` (no shell is used); discovery takes the config folder name from `app.vault.configDir`; the BatchMode SSH default is also skipped when the user set `GIT_SSH`; added a `repoDisappeared` store event, a refresh button and an `execFile` based "open folder" (Electron `shell` has no types here).
- Why: makes git start reliably regardless of the user's shell environment and protects against a stray `GIT_DIR`.
- Impact for the user: none visible. A custom `core.sshCommand` is currently overridden by the BatchMode default, to be revisited in M4.

## #12 (M2) Changes tab choices beyond the plans
- Plan said: untracked files are part of Changes (FP 6.1); conflicts handled in M5; "Create a branch instead" opens Create branch (FP 6.2).
- Problem: FP 6.1 reserves `U` for conflicts; M5 and M3 do not exist yet; `git add -A` would record nested repositories as embedded links.
- Chosen: untracked files show the letter `A` ("New file"); conflicted files get their own "Conflicts" group (letter `U`, no stage or discard, commit blocked) until M5 adds the banner; "Create a branch instead" is disabled with a tooltip until M3 wires it; repositories nested inside a repository are hidden from the lists and excluded from "Stage all"; open notes are also saved before stage and commit, not only before discard; no on-main warning on a repository without commits.
- Why: avoids a clash of letters, protects data, and keeps the first commit possible.
- Impact for the user: small, visible only in those edge cases.

## #13 (M3) Branch handling choices beyond the plans
- Plan said: stash list `%gd%x00%s`; create with `git switch -c`; main fixed colour (FP 7.5) but "any branch colour can be overridden"; delete confirm for unmerged work.
- Problem: a rename must carry the parked stash and `%s` is not the reflog message; case-only renames fail on case-insensitive file systems; FP 7.5 is contradictory about main's colour.
- Chosen: stash list `%gd%x00%H%x00%gs`; stash is re-stored with the new message on rename; `switch --track -c`, `--no-track` on create, `--no-guess` on switch, names starting with `-` refused; case-only rename uses `-M` after the name check; main cannot be renamed or recoloured; a branch with zero commits outside main is deleted without asking (nothing lost); an override naming a missing default branch is ignored; palette accepts hex colours only; remote-only branches get a hashed palette colour that is not stored; detached-HEAD parked changes are never auto-restored.
- Why: keeps parked changes and colours with their branch, works on macOS and Windows file systems, and protects the default branch.
- Impact for the user: main stays neutral grey/fixed; everything else behaves as in the plans.

## #14 (M4) Sync choices beyond the plans
- Plan said: error kinds listed in TP 3.2; a 60 s no-progress limit; conflicts start the conflict flow.
- Problem: offline use (DNS failure, connection refused) read badly under `unknown` or `timeout`; git is silent during long transfers so a silence limit would kill slow fetches; with nothing new to fetch, git prints a pull conflict only on stdout.
- Chosen: added error kind `network` and patterns for "repository not found" and "couldn't find remote ref"; `--progress` on every network command; conflicts are detected from the repository state (`MERGE_HEAD`) rather than from the error; "Show details" strips progress lines; a push also sets the upstream when the upstream has another name (after a rename); `core.sshCommand` is read once per repo and combined with BatchMode; `GCM_INTERACTIVE=never`.
- Why: makes "no progress for 60 s" mean what it says, and gives the user clear messages when offline.
- Impact for the user: friendlier offline messages; renamed branches repoint their upstream on first push.

## #15 (M5) Conflict flow choices beyond the plans
- Plan said: Finish = `git commit --no-edit`; banner replaces tab content with tabs reachable; Cancel returns to the pre-merge state.
- Problem: `--no-edit` keeps git's "# Conflicts:" lines in the commit message; cancelling a pull that had parked changes would leave them parked; a terminal merge that stops on conflicts does not move HEAD.
- Chosen: Finish uses `git commit --no-edit --cleanup=strip`; added `onCancelled` beside `onFinished`, so cancelling a park-and-pull also restores the parked changes; switching and pulling stay blocked while a parked-changes restore waits (otherwise a second park would stack on the first); window focus also compares whether a merge is in progress; the banner replaces the Changes tab and the other tabs show a slim "Show conflicts" strip; `parseConflicts` returns null for unparseable text and each conflict segment carries its raw text for lossless round trips.
- Why: clean commit messages, no lost parked changes, and terminal merges still show the banner.
- Impact for the user: none beyond the intended behaviour.

## #16 (M6) Merge flow choices beyond the plans
- Plan said: switch to main (parked changes of main restored on arrival, M3), merge, push, delete; a squash merge finishes like any merge.
- Problem: restoring main's parked changes first would make the merge run on staged changes (`git merge --no-ff` refuses them, and `reset --merge` on cancel would wipe them). A squash leaves no MERGE_HEAD. With a full remote ref git words the merge message as "Merge remote-tracking branch 'refs/remotes/origin/x'".
- Chosen: main's parked changes come back after the merge (also after failure or cancel), so the merge always runs on a clean tree; squash conflicts have their own context (Finish = `git commit -m`, Cancel = `git reset --merge`, SQUASH_MSG detected for terminal squashes); merge commit text is passed with `-m`; the branch is not deleted when "Push main" was chosen but the push failed; an extra opt-in checkbox deletes the shared copy too; a squash that nets to nothing reports "already up to date".
- Why: avoids refused merges and lost parked changes, and never throws away the only other copy of work.
- Impact for the user: parked changes on main reappear at the end of the merge rather than at the start.

## #17 (M7) Review choices beyond the plans
- Plan said: Approve runs MergeFlow with a remote source (default delete for squash); notes pushed as `<sha>:refs/heads/<branch>`; unmerged check with `rev-list --count`.
- Problem: a bare push of the note would re-create a branch someone deleted on the remote; MergeFlow's remote-source "delete branch" is `deleteBranch`, not `deleteRemoteBranch`; the author-side push only pushed HEAD; review notes would inflate commit counts and squash messages.
- Chosen: `pushOnto` checks the remote tip with `ls-remote` first (pushed, moved or gone), then fetch and retry once as planned; `MergeDefaults.deleteBranchWhenSquashing` drives the delete default; `SyncService.push` accepts a branch; an approved branch with new commits counts as Open again; review notes are left out of the merge preview; the list uses `for-each-ref --no-merged=<main>`; the Outgoing group is expanded by default; if an approval's merge is cancelled or fails, the notice says the branch stays marked as approved.
- Why: never resurrects deleted branches, keeps counts honest and keeps approvals meaningful.
- Impact for the user: small wording differences only.

## #18 (M8) Graph layout and log choices beyond the plans
- Plan said: lanes waiting for the same commit converge when it arrives (TP 3.7); log with `--all`.
- Problem: leaving two lanes waiting for the same commit until it arrives means the number of lanes in use cannot match `git log --graph` on any history where a branch forks; `--all` would list the stash (parked changes) as commits.
- Chosen: a commit's line runs into an existing lane at once, as git does, and the lowest lane stays; rows carry `kind` (`in`, `out`, `through`), `colourKey` and `width`; a commit pointed at by a branch of its own takes that branch's colour from there down, except on main's chain (neutral); the log uses `--exclude=refs/stash --all`, `--decorate=full` and `--no-show-signature`, and reads `pageSize + 1` commits to know the end; the tab reads nothing while hidden; reload only on tips, main, HEAD name, a detached HEAD's oid or manual Refresh (a Refresh button was added); notes made by Multi Git show a review icon and label instead of their subject.
- Why: structure matches git's own graph, parked changes never show as history, and hidden tabs cost nothing.
- Impact for the user: none beyond the intended behaviour.

## #19 (M9) Accessibility additions beyond the plans
- Plan said: accessibility pass (roles, labels, focus order).
- Problem: Obsidian notices are not reliably announced, dialogs let Tab escape, and the spinner only slowed under reduced motion.
- Chosen: every plugin notice also goes through a hidden polite live region (`Announcer`); long operations (over 1.5 s) are announced once; popovers carry an explicit `role`; dialogs trap Tab through `scope.register(null, 'Tab')` and return focus to the opener; the spinner stops under `prefers-reduced-motion`; the perf test lives in its own Vitest config (`*.perf.ts`) so `npm test` stays fast.
- Why: usable with a screen reader and the keyboard without slowing the gate.
- Impact for the user: none visible for sighted mouse users.

## #20 (final phase, fix round A) Safety fixes after final verification
- Plan said: delete confirm counts unmerged work on the local branch (FP 7.4); parked restore pops the latest stash for the branch (TP 3.5); push uses `git push <remote> <branch>`.
- Problem: the final safety verifier reproduced data loss: remote branch delete dropped commits that only exist on the shared copy (also during Approve when the author pushed late); "Park changes and merge" plus "Delete branch" stranded the parked work; a failed restore applied part of a stash; discard emptied an intent-to-add rename; a branch and a tag with the same name broke `symbolic-ref --short` and push.
- Chosen: before any `push --delete`, inspect the shared copy (`ls-remote`, one-branch fetch with `--no-write-fetch-head`), count commits not in main, show the number and require the same consent as for local work; keep the shared copy when it cannot be inspected or has newer work than what was merged; keep a branch that holds parked changes instead of deleting it; refuse a restore before touching anything when a stashed new file collides with a file in the tree, and clean up files a failed pop introduced; older parked entries for a branch are announced, not auto-restored (stacked restores would make a later Cancel wipe the first); discard skips unstaged renames and copies; the current branch is read as the full `symbolic-ref -q HEAD`; pushes use the full refspec `refs/heads/<b>:refs/heads/<b>` (never `+`).
- Why: removes every reproduced loss path while keeping the safety rules (no force, no lease).
- Impact for the user: deletes and restores ask or explain more in the rare risky cases.

## #21 (final phase, fix round B) Conflict and gap fixes after final verification
- Plan said: any conflict without MERGE_HEAD after a park is a parked-changes restore (TP 3.5, decision #15); the banner covers merges and parked restores; FP 4.3 says a vanished repo triggers an automatic rescan; FP 11.2 "Check out to test" switches to a local tracking branch; the safety check forbids the word `rebase` in `src/`.
- Problem: a terminal cherry-pick, revert or rebase was taken for a parked restore (Finish then dropped the stash) and, for a rebase, Mine and Theirs were inverted; the resolver save overwrote a file changed on disk; Cancel failed after a resolved file was edited again; a missing git identity gave a dead-end message; a vanished repo was not rescanned; a stale local copy was checked out for review.
- Chosen: new merge context `otherOperation` for cherry-pick, revert, rebase and any conflict that is not a merge or a Multi Git restore: the banner lists the files with a note and offers no actions; parkedRestore needs the conflicted files to be a subset of the stash's files and no operation state folder; `saveResolved` compares the loaded text with the file and refuses to overwrite, re-reads and keeps unchanged decisions; Cancel lists files edited after resolving and restores them from the index with consent; new error kind `identity` with a message naming `user.name` and `user.email`; a `notARepo` read or a delete or rename of a repo folder schedules one debounced rescan; "Check out to test" fast-forwards a strictly-behind copy on a clean tree and otherwise says it is behind or has diverged; wording "HEAD" became "You are here", "next commit" became "next save point"; `scripts/check-safety.mjs` allows exactly the tokens `rebase-merge` and `rebase-apply` (state folder detection only).
- Why: removes every reproduced wrong-side or lost-edit path and fills the two functional gaps.
- Impact for the user: rebase, cherry-pick and revert started in a terminal are shown but never handled by the plugin.

## #22 (final phase, round C) Leftovers from the re-verification
- Plan said: Finish of a parked restore drops the stash (TP 3.5); pull without an upstream is `git pull <remote> <branch>`; the delete dialog inspects the shared copy.
- Problem: a restore that was only detected after the fact (after a restart, or a terminal `stash pop` that overlaps a stranded entry) would drop a stash that Multi Git never applied; a branch named like a tag pulled the tag; renames in the stash made the files-subset check fail; opening the delete dialog could block the repo queue for up to 60 s against an unresponsive remote.
- Chosen: Finish drops the stash only when Multi Git started the restore in this session (otherwise the stash is kept and the notice says so); stash and conflicted files are compared with `--no-renames` plus the branch's rename targets; Cancel of a restore goes through the same "edited after resolving" confirmation as merges; pull uses `refs/heads/<name>`; the shared-copy inspection has an 8 second silence limit and falls back to "could not inspect, shared copy kept".
- Why: no stash is ever dropped without having been applied, and the delete dialog never hangs.
- Impact for the user: after an Obsidian restart in the middle of a restore, the parked copy stays in the list until restored again.

