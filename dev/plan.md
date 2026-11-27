# Plan: functional and technical plans for the "Multi Git" Obsidian plugin

## Context

`obsidian-multi-git` is an empty project (only [CLAUDE.md](CLAUDE.md) and [dev/assignment.md](dev/assignment.md)). The user wants an Obsidian plugin that manages several independent git repositories that live in sub-folders of one vault (vault = client, sub-folder = project repo), with a Claudian-like sidebar UI.

This session does **not** build the plugin. It produces the instruction set that a later session, run by **Claude Sonnet 5.5**, will follow to build it. The output is three documents in `dev/` plus an updated `CLAUDE.md` that points to them. All documents in British English, no em dashes, blank line before every list and around every table.

## Decisions taken with the user

| Topic | Decision |
|---|---|
| Platform | Desktop only (`isDesktopOnly: true`), system git CLI via `simple-git` |
| Remote/auth | Plain git only. Repos and remotes are set up outside Obsidian. Push/pull use the system git credential helper. No hosting APIs, no tokens |
| "Pull request" | Git-native **review branches**: "Request review" = push the branch; "Incoming reviews" = remote branches not merged into main |
| Reviewer actions | Browse diff vs main, check out to test, Approve = merge into main + push, Request changes = feedback note stored in git |
| Comparison base | Always the default branch (`main`), three-dot diff (merge-base) |
| Repo modes | **Single**: one repo at the vault root or a configured sub-folder. **Multi**: vault root must not be a repo; sub-folders are scanned; nested repos inside a found repo are ignored |
| Dirty branch switch | Dialog: Commit first / Park changes (stash) / Cancel. Parked changes are per branch and restored automatically when returning to that branch |
| Vault refresh | Rely on Obsidian's own file watcher (no forced reload), but flush open editors before any working-tree change |
| Branch colours | Auto from palette, main gets fixed neutral colour, user can override; stored per repo; reused in dropdown, chips and graph |
| Merge into main | Merge commit (`--no-ff`) by default, squash optional; afterwards offer push and branch deletion |
| Pull/push | Separate Fetch, Pull, Push buttons; no background fetch; pull = fetch + merge (never rebase) |
| Layout | Header (repo dropdown, coloured branch chip, Fetch/Pull/Push, overflow menu) + icon tab strip: Changes, Branches, History, Reviews. Conflict banner takes over during a merge. Diffs and conflict resolver open in the main editor area |
| UI tech | Vanilla TypeScript + Obsidian DOM API (`createDiv`, `setIcon`, `Menu`, `Modal`), Claudian-style chips/popovers, no framework |

### Decision made by me (later confirmed as final)

"Request changes" and "Request review" notes are stored as **empty commits** on the review branch (`git commit-tree` + push, no checkout needed) with trailers `Multi-Git-Review: requested|changes-requested|approved` and `Multi-Git-Reviewer: name <email>`. This keeps notes out of main's files while staying pure git and visible in history.

## Deliverables (to write after approval)

### 0. `dev/plan.md`

First action after approval: save this plan verbatim as `dev/plan.md` (plan mode only allows writing to the plan file, so this happens immediately on exit).

### 1. `dev/functional-plan.md` (what and why)

Sections:

1. **Purpose and personas**: author (creates branch, commits, requests review), reviewer (reviews incoming branches, approves/requests changes), non-tech collaborator (needs plain-language conflict handling).
2. **Glossary in plain language**: repo, branch, commit, stage, park (stash), review branch, main, incoming/outgoing, conflict, "mine" vs "theirs".
3. **Repo discovery and selection**: single vs multi mode rules, exclusions (`.obsidian`, `.trash`, user list), max depth, rescan button, error states (git missing, root is a repo in multi mode, no repos found). Dropdown shows name, relative path, branch colour dot, dirty marker. Last selected repo remembered.
4. **Header**: repo dropdown, branch chip (colour + name, click = branch switcher popover), ahead/behind counters, Fetch/Pull/Push, refresh, overflow menu (rescan, settings, open repo folder).
5. **Changes tab**: staged and unstaged groups, list/tree toggle, per-file stage/unstage/discard (confirm), stage all/unstage all, click = diff vs HEAD in main area, commit box (Ctrl/Cmd+Enter), warning when committing on main with "Create branch instead" action.
6. **Branches tab and flows**: create branch (name validated, base = main by default or current, colour auto with picker, uncommitted work is carried along so the user can "bundle what they are working on"), switch (dirty guard dialog, per-branch parked changes with indicator), rename, recolour, delete (protect current and main, warn if unmerged), remote branches section, "Merge into main" entry point.
7. **Sync**: Fetch, Pull (merge only), Push (sets upstream on first push), never force push, clear messages for auth failures and "behind remote".
8. **Merge into main (local flow)**: dialog (merge commit vs squash, delete branch after, push main after), dirty guard, conflicts hand off to resolver, success summary.
9. **Reviews tab (remote flow)**: Outgoing (my pushed unmerged branches + status) and Incoming (others' branches, author = last unique commit author vs `user.email`). Card: branch, author, updated, commits ahead, files changed, status badge. Actions: View changes (file list + diff vs main), Check out to test, Request changes (note modal), Approve (merge into main + push, optional delete remote branch with confirm). "Request review" from Branches tab pushes and adds optional description note.
10. **Conflict resolution (key for non-tech users)**: banner "Merging X into Y: N files need your decision", per-file quick actions "Keep mine" / "Use theirs", "Decide per section" opens resolver view with side-by-side cards per conflict block, word-level highlights, Keep mine / Use theirs / Keep both / edit manually, progress counter, "Finish merge" (prefilled commit message), "Cancel merge" (confirm). Special cases: deleted vs modified ("Keep file" / "Delete file"), binary files (whole file only), conflicts after restoring parked changes. Tooltips always say whose version is whose.
11. **History tab**: git graph (lanes coloured by branch colour), commit rows with message, author, relative date, ref chips, lazy load; click = commit details (files, diff); context menu: create branch here, copy hash.
12. **Integration**: status bar item (repo + coloured branch for the active note's repo), file-explorer folder context menu "New branch in this repo", commands for main actions.
13. **Settings**: mode, single-repo path, scan exclusions and depth, git binary path, remote name (default `origin`), default branch override per repo, palette, confirmations.
14. **Acceptance criteria** per feature (Given/When/Then), **edge cases**, **out of scope** (hosting APIs, mobile, rebase, submodule management, force push, LFS management, cherry-pick, interactive history editing).

### 2. `dev/technical-plan.md` (how)

1. **Stack**: TypeScript strict (`noUncheckedIndexedAccess`), esbuild (CJS, externals `obsidian`, `electron`, Node built-ins, `@codemirror/*`, `@lezer/*`), `simple-git`, `@codemirror/merge` for diff views (bundled; state/view stay external), Vitest, ESLint flat config with `eslint-plugin-obsidianmd` and `simple-import-sort`, CSS modules concatenated by a `scripts/build-css.mjs` into `styles.css`. Manifest: `id: "multi-git"`, `name: "Multi Git"`, `isDesktopOnly: true`, `minAppVersion` = current stable (check via context7). Pin exact versions verified with context7/npm.
2. **Folder layout and boundaries** (Claudian-inspired): `src/main.ts` (wiring only), `src/core/` (git, discovery, services, no UI imports), `src/ui/` (view, tabs, modals, main-area views), `src/shared/` (DOM helpers, toolbar chip/popover, collapsible), `src/settings/`, `src/style/`. One owner per mutable state; core never imports ui.
3. **Core modules**:

   | Module | Responsibility |
   |---|---|
   | `GitEnvironment` | Resolve git binary: setting override, else login-shell PATH (`$SHELL -i -l -c 'printenv PATH'`, cached, timeout) merged with `/opt/homebrew/bin`, `/usr/local/bin`; verify `git --version` |
   | `RepoDiscovery` | Node `fs.promises.readdir` from `FileSystemAdapter.getBasePath()` (vault index hides `.git`); `.git` dir or file marks a repo; stop descending inside a repo; enforce mode rules |
   | `RepoContext` | One per repo: absolute path, vault-relative path, own `simple-git` instance, own `OperationQueue` (serialise every index/working-tree mutation) |
   | `StatusService` | `git status --porcelain=v2 -z --branch` parsing: staged, unstaged, untracked, conflicted, ahead/behind, merge-in-progress (`MERGE_HEAD`) |
   | `BranchService` | list (`for-each-ref` with upstream track), create (`switch -c`), switch, rename, delete, `check-ref-format --branch` validation, default branch detection (`symbolic-ref refs/remotes/<remote>/HEAD` → `main` → `master` → setting) |
   | `ParkedChangesService` | `stash push -u -m "multi-git:park:<branch>"` on leave; on arrival find matching stash via `stash list --format=%gd%x00%s` and `stash pop`; keep stash and open resolver on conflict |
   | `SyncService` | fetch, pull (`pull --no-rebase`), push (`-u` first time), friendly error mapping (auth, non-fast-forward, no upstream) |
   | `MergeService` | `merge --no-ff` / `merge --squash` + commit, abort, finish; branch-deletion follow-up |
   | `ReviewService` | `for-each-ref refs/remotes/<remote>` + `rev-list --count`, unmerged check vs `<remote>/<main>`, author detection, review notes via `commit-tree <tip>^{tree} -p <tip>` + `push <remote> <sha>:refs/heads/<branch>`, trailer parsing with `%(trailers:key=...)` |
   | `DiffService` | file content at revisions (`show <rev>:<path>`), three-dot file list (`diff --name-status main...branch`) |
   | `ConflictService` | list conflicts (porcelain v2 `u` entries incl. stage types), marker parser (`<<<<<<<`, `|||||||`, `=======`, `>>>>>>>`), whole-file `checkout --ours/--theirs`, `rm` for delete choice, `add` when resolved |
   | `GraphService` | `log --all --topo-order -z --format=%H%x00%P%x00%an%x00%at%x00%D%x00%s`, paged; lane-assignment algorithm producing rows with lanes and edges; lane colour from branch colour of the ref that first claims it |
   | `BranchColourService` | palette assignment, overrides, persistence per repo |
   | `RepoStore` + events | cached state per repo, typed event emitter consumed by UI |

4. **UI**: `MultiGitView` (ItemView, right leaf, `getState/setState`), header components (`RepoSelector` popover, `BranchChip`, sync buttons), `TabBar`, `ChangesPanel`, `BranchesPanel`, `HistoryPanel` (SVG graph + virtualised/lazy list), `ReviewsPanel`, `ConflictBanner`; main-area views `DiffView` (MergeView read-only) and `ConflictResolverView`; modals `CreateBranchModal`, `SwitchGuardModal`, `MergeModal`, `ReviewNoteModal`, `ConfirmModal`. CSS prefix `.mgit-`, Obsidian variables only, light/dark tested.
5. **Refresh strategy**: vault `modify/create/delete/rename` events → map path to repo → debounced status refresh; refresh after own operations, on view show, on window focus (detect external HEAD changes); manual refresh. Before checkout/pull/merge/stash: save open `MarkdownView`s whose file is inside the repo (`await view.save()`).
6. **Persistence**: `loadData/saveData` with a versioned schema (`settings`, `lastSelectedRepo`, `repos[path].branchColours`, `repos[path].defaultBranchOverride`) and a migration function.
7. **Safety rules**: never force push, never `reset --hard`, confirm every destructive action, protect main and current branch, all paths vault-relative at the boundary, no shell string interpolation (argument arrays only), no network except git itself.
8. **Testing**: Vitest node environment; `obsidian` aliased to a stub; core services tested against real temporary repos created per test with a bare "remote" and two clones (author + reviewer) to simulate collaboration, merges, conflicts, parked changes and review notes; graph layout tested as a pure function; jsdom for a few UI components. Script `scripts/make-test-vault.mjs` builds a manual-test vault with several repos + bare remotes, and `npm run dev` copies/symlinks the build into that vault's `.obsidian/plugins/multi-git`.
9. **Pitfalls**: GUI PATH on macOS, `.git` hidden from vault API, `ours/theirs` meaning during merge vs stash pop, Obsidian writing a file while git rewrites it, huge vaults (depth limit), CRLF, filenames with spaces/unicode (`-z`), detached HEAD, repos without commits or without remote.

### 3. `dev/development-instructions.md` (how Sonnet should work)

1. **Read order**: `CLAUDE.md` → functional plan → technical plan → this file. Reference plugins (`../obsidian-git`, `../claudian`, `../obsidian-git-merger`) are inspiration only, never copy code.
2. **Working rules**: use skilldex context7 for Obsidian API, simple-git, CodeMirror merge, esbuild/vitest docs; work one milestone at a time; each milestone ends with typecheck + lint + tests green + manual check in the test vault; never run git commands against the user's real vault repos; British English UI text; ask the user before deviating from a documented decision.
3. **Milestones** (each with scope, files, acceptance criteria, tests):

   | # | Milestone |
   |---|---|
   | M0 | Scaffolding: `git init`, package.json, esbuild, tsconfig, eslint, vitest, CSS build, manifest, empty sidebar view + ribbon + settings tab, test-vault script |
   | M1 | Git environment, repo discovery (both modes), repo dropdown, last-selected persistence, header shell, tab strip |
   | M2 | Changes tab: status, stage/unstage/discard, diff view vs HEAD, commit, "on main" warning |
   | M3 | Branches: list, create, switch with guard, parked changes per branch, colours, rename, delete, status bar, folder context menu |
   | M4 | Sync: fetch, pull (merge), push with upstream, ahead/behind, error mapping |
   | M5 | Conflict resolution: banner, whole-file choices, resolver view, finish/abort, special cases; wired to pull and parked-changes restore |
   | M6 | Merge into main: dialog, merge commit/squash, post-merge push and delete |
   | M7 | Reviews: request review, incoming/outgoing lists, diff vs main, check out, request changes note, approve |
   | M8 | History graph: layout algorithm, SVG rendering, commit details, paging |
   | M9 | Polish: accessibility, empty/error states, performance on large vaults, README, release build |

4. **Definition of done** and a ready-to-paste **kick-off prompt** for the new session ("Read CLAUDE.md and the three dev plans, then start M0 ...").

### 4. Update `CLAUDE.md`

Replace the two-line placeholder with: project summary, pointers to the three plan files, commands (to be filled in M0), conventions (British English, no em dash, `.mgit-` CSS prefix, layer boundaries), and "current milestone" line for Sonnet to keep up to date. (Modifies an existing file: covered by approving this plan.)

## Verification

- All four files exist, are internally consistent (every functional feature maps to a technical module and a milestone; every decision in the table above appears in the functional plan).
- Markdown rules checked: no em dash characters (grep), blank lines around lists/tables, British spelling.
- No code is written in this session; development starts in a new session with the kick-off prompt.

## Hard stop

After approval this session only writes `dev/plan.md`, `dev/functional-plan.md`, `dev/technical-plan.md`, `dev/development-instructions.md` and the updated `CLAUDE.md`, then **stops**. No scaffolding, no `git init`, no `npm install`, no M0. It ends by giving the user the kick-off prompt for the new Sonnet 5.5 session.

## Update after planning

- The review-note storage (empty commits with `Multi-Git-Review` trailers) is now final; no confirmation step in M7.
- The development session no longer stops after each milestone. It runs as an orchestrator: a fresh implementer subagent and an independent verifier subagent per milestone, gates run by the orchestrator, one commit per milestone, progress tracked in `dev/progress.md`, and a final verification phase. See `dev/development-instructions.md`.
- The git repository was initialised by the user (branch `main`, no remote); M0 does not run `git init`.
