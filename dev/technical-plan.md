# Multi Git: technical plan

This document describes **how** to build the features in [functional-plan.md](functional-plan.md). Milestones and way of working are in [development-instructions.md](development-instructions.md).

Where this document gives git commands, they are the intended behaviour. Verify exact flags and output formats against the installed git and the docs (context7) before relying on them, and cover them with tests.

---

## 1. Stack

| Concern | Choice |
|---|---|
| Language | TypeScript, `strict`, `noUncheckedIndexedAccess`, `verbatimModuleSyntax`, `isolatedModules` |
| Bundler | esbuild, `src/main.ts` → `main.js`, format `cjs`, target `es2021`, platform `browser`, sourcemap inline in dev only |
| Externals | `obsidian`, `electron`, all Node built-ins (`child_process`, `fs`, `path`, `os`, `node:*`), `@codemirror/*` (state, view, language, ...), `@lezer/*` |
| Git | `simple-git` driving the system `git` CLI (desktop only) |
| Diff view | `@codemirror/merge` (`MergeView`), bundled; it must use Obsidian's `@codemirror/state` and `@codemirror/view` instances, which the externals guarantee |
| Word diff | `diff` package (`diffWordsWithSpace`) for conflict cards |
| UI | Vanilla TypeScript with the Obsidian DOM API (`createDiv`, `createEl`, `createSvg`, `setIcon`, `Menu`, `Modal`, `Setting`, `Notice`). No UI framework. Never use `innerHTML`. |
| Styles | CSS modules in `src/style/`, concatenated by `scripts/build-css.mjs` into `styles.css` in the order listed in `src/style/index.css`. Prefix `.mgit-`, BEM-style modifiers (`.mgit-chip--active`). Obsidian CSS variables only. |
| Tests | Vitest (node environment; jsdom opt-in per file), `obsidian` aliased to `tests/stubs/obsidian.ts` |
| Lint | ESLint flat config: `typescript-eslint` recommended type-checked, `eslint-plugin-obsidianmd`, `simple-import-sort`, `no-console: error`, `--max-warnings=0` |
| Package manager | npm |

Manifest:

```json
{
  "id": "multi-git",
  "name": "Multi Git",
  "version": "0.1.0",
  "minAppVersion": "<current stable, verify via context7>",
  "description": "Manage multiple git repositories in one vault with a friendly sidebar.",
  "isDesktopOnly": true
}
```

Pin exact dependency versions (no `^`). Check current versions with `npm view <pkg> version` during M0.

---

## 2. Folder layout and boundaries

```
src/
  main.ts                 # Plugin class: wiring only (register views, commands, events, settings)
  constants.ts            # view types, ids, defaults
  core/                   # no imports from ui/ or settings/ui; no DOM
    git/                  # GitEnvironment, GitRunner, OperationQueue, errors, parsers
    discovery/            # RepoDiscovery
    repo/                 # RepoContext, RepoStore, events
    services/             # Status, Branch, ParkedChanges, Sync, Merge, Review, Diff, Conflict, Graph, BranchColour
    paths.ts              # vault-relative <-> repo-relative conversion
  settings/
    types.ts              # settings + persisted data schema, defaults, migrations
    SettingsTab.ts
  ui/
    sidebar/              # MultiGitView, header, tabs, panels
    views/                # DiffView, ConflictResolverView (main area ItemViews)
    modals/               # CreateBranch, SwitchGuard, Merge, ReviewNote, Confirm
    integration/          # status bar, file-explorer menus
  shared/                 # DOM helpers: ToolbarChip + Popover, Collapsible, IconButton, Badge, relative time
  style/                  # CSS modules + index.css
tests/
  stubs/obsidian.ts
  helpers/gitFixtures.ts
  unit/...                # mirrors src/
scripts/
  build-css.mjs
  make-test-vault.mjs
```

Rules:

- `core/` never imports from `ui/` and never touches the DOM. It can import `obsidian` types only where unavoidable (prefer passing plain values).
- `ui/` talks to core only through `RepoStore` and the services. UI never runs git directly.
- One owner per mutable state: `RepoStore` owns repo state, `PluginData` (settings module) owns persisted data.
- All user-facing strings are British English and live in `src/ui/strings.ts` (a single object), so wording can be reviewed in one place.

---

## 3. Core

### 3.1 GitEnvironment

- Resolve the git binary: setting override if set; otherwise `git` on an enhanced PATH.
- Enhanced PATH on macOS/Linux: run `$SHELL -i -l -c 'printf "__MGIT__%s__MGIT__" "$PATH"'` once with a 10 s timeout, extract between markers, cache for the session, merge with `/opt/homebrew/bin`, `/usr/local/bin`, `/usr/bin`. On Windows use `process.env.PATH` plus `C:\Program Files\Git\cmd`.
- Verify with `git --version`; expose `{ ok, path, version, error }` for the settings tab and the "git not found" state.
- Environment for every git call:
  - `GIT_TERMINAL_PROMPT=0` (never hang on credentials)
  - `GIT_SSH_COMMAND="ssh -o BatchMode=yes"` only if the user has not set `GIT_SSH_COMMAND` (agent keys keep working, prompts are suppressed)
  - `LC_ALL=C` so error messages are matchable (all parsing uses machine formats anyway)
  - `GIT_OPTIONAL_LOCKS=0` for read-only status calls

### 3.2 GitRunner and OperationQueue

- `GitRunner` wraps one `simple-git` instance per repo: `simpleGit({ baseDir, binary, maxConcurrentProcesses: 4, timeout: { block: 60_000 } }).env(env)`.
- Prefer `git.raw([...args])` with explicit machine-readable formats over simple-git's high-level parsers, so parsing is under our control and tested. Always pass arguments as arrays, never as interpolated strings. Use `--` before paths.
- `OperationQueue` per repo: every command that mutates the index, working tree, refs or stash goes through `queue.run(label, fn)`. Read-only commands may run in parallel. The queue exposes `busy` and the current label for spinners.
- `GitError` with `kind`: `auth`, `nonFastForward`, `noUpstream`, `conflict`, `dirtyTree`, `notARepo`, `noRemote`, `timeout`, `gitMissing`, `unknown`. Mapping from stderr patterns lives in one function with unit tests. Every error keeps the raw stderr for a "Show details" modal.

### 3.3 RepoDiscovery

- Uses Node `fs.promises.readdir(dir, { withFileTypes: true })` from `FileSystemAdapter.getBasePath()`. The Obsidian vault API hides dot-folders, so `.git` cannot be found through it.
- A folder is a repo if it contains `.git` (directory, or file for worktrees/submodules).
- Multi mode: if the vault root has `.git`, return the `rootIsRepo` error state. Otherwise walk breadth-first, skip excluded names/paths and symlinks, stop at `maxDepth`, and do not descend into a folder once it is identified as a repo.
- Single mode: check the configured folder; resolve the actual repo root with `git rev-parse --show-toplevel` and require it to equal the configured folder.
- Result: `RepoInfo { id, name, vaultPath, absPath }`. `id` = vault-relative path (`""` for the vault root).

### 3.4 Paths

- Git outputs repo-relative paths. The UI and Obsidian use vault-relative paths. `paths.ts` converts both ways (`toVaultPath(repo, repoPath)`, `toRepoPath(repo, vaultPath)`, `repoForVaultPath(repos, vaultPath)` picks the deepest matching repo). Use `/` separators everywhere; normalise Windows paths.
- Use `-z` output wherever available so names with spaces, quotes and unicode are safe. Also pass `-c core.quotePath=false`.

### 3.5 Services

| Service | Responsibility and git commands |
|---|---|
| `StatusService` | `git status --porcelain=v2 -z --branch --untracked-files=all`. Parse `# branch.*` headers (oid, head, upstream, ab), `1`/`2` entries (staged and unstaged XY), `u` entries (conflicts with XY in `DD, AU, UD, UA, DU, AA, UU`), `?` untracked. Merge in progress = `git rev-parse -q --verify MERGE_HEAD`. Returns `RepoStatus`. |
| `BranchService` | List: `git for-each-ref --format=%(refname)%00%(refname:short)%00%(objectname)%00%(upstream:short)%00%(upstream:track,nobracket)%00%(committerdate:unix)%00%(HEAD) refs/heads refs/remotes`. Ahead/behind vs main: `git rev-list --left-right --count main...<branch>`. Create: `git switch -c <name> <start>` (carries uncommitted changes). Switch: `git switch <name>`; remote checkout: `git switch --track <remote>/<name>`. Rename: `git branch -m`. Delete: `git branch -d` (or `-D` after explicit confirmation of unmerged work); remote delete: `git push <remote> --delete <name>`. Validate names with `git check-ref-format --branch <name>`. |
| Default branch detection | Settings override → `git symbolic-ref --short refs/remotes/<remote>/HEAD` (strip remote prefix) → local `main` → local `master` → current branch. Cache per repo; recompute after fetch. |
| `ParkedChangesService` | Park: `git stash push --include-untracked -m "multi-git:park:<branch>"`. Find: `git stash list -z --format=%gd%x00%s` and match the exact message (latest wins). Restore after arriving on a branch: `git stash pop --index <ref>`, falling back to `git stash pop <ref>` if the index cannot be restored. On conflict: the stash stays in the list; start the conflict flow with `context = 'parkedRestore'`. |
| `SyncService` | Fetch: `git fetch --prune <remote>`. Pull: `git pull --no-rebase --no-edit <remote> <branch>` (or just `git pull --no-rebase --no-edit` when an upstream exists). Push: `git push <remote> <branch>`; first push `git push -u <remote> <branch>`. Never `--force`. Record `lastFetchedAt` per repo. |
| `MergeService` | Merge commit: `git merge --no-ff --no-edit <source>`. Squash: `git merge --squash <source>` then `git commit -m <message>`. Abort: `git merge --abort`. Finish: `git commit --no-edit` (or with the edited message). The full "merge into main" flow (save editors → dirty guard → switch to main → optional pull → merge → conflicts → push → delete) is a small state machine in `MergeFlow` so it can resume after the conflict flow finishes. |
| `ReviewService` | See section 3.6. |
| `DiffService` | File at a revision: `git show <rev>:<repoPath>` (empty for added files). Working copy: read file from disk. Index version: `git show :<repoPath>`. Files of a branch vs main: `git diff --name-status -z -M <main>...<branch>`. Files of a commit: `git diff-tree --no-commit-id --name-status -z -r -M --root <sha>`. Binary detection: `git diff --numstat` shows `-` for binary. |
| `ConflictService` | List from `StatusService` `u` entries mapped to cases (both modified, deleted by us, deleted by them, both added, binary). Whole file: `git checkout --ours -- <p>` or `git checkout --theirs -- <p>`, then `git add -- <p>`. Delete choice: `git rm -- <p>`. Keep the changed side of a delete/modify: `git checkout --ours|--theirs -- <p>` then `git add`. Per-section: parse markers, build the result text, write the file through the vault adapter, then `git add -- <p>`. |
| `GraphService` | See section 3.7. |
| `BranchColourService` | Assigns the next unused palette colour, main gets the fixed neutral colour, stores overrides in plugin data under the repo id, cleans up colours of deleted branches lazily. Remote branches `origin/x` reuse the colour of local `x` when present. |

#### Conflict marker parser

- Pure function `parseConflicts(text) → Segment[]` where a segment is either `{ kind: 'text', text }` or `{ kind: 'conflict', mine, base?, theirs, mineLabel, theirsLabel }`. Supports `<<<<<<<`, optional `|||||||` (diff3), `=======`, `>>>>>>>`. Preserves the original line endings.
- Pure function `buildResolved(segments, decisions) → string`.
- Unit tests cover: multiple blocks, diff3, CRLF, markers at file start/end, nested-looking text, missing end marker (treat as unparseable and fall back to whole-file choices).

#### "Mine" and "theirs" per context

| Context | Mine (`--ours`) | Theirs (`--theirs`) |
|---|---|---|
| Pull | current branch | upstream branch |
| Merge into main / Approve | main | the merged branch |
| Restore parked changes | the branch as committed | the parked changes |

Labels in the UI are generated from this table, never hard-coded.

#### Finishing and cancelling a parked-changes restore

- Finish: once every file is resolved, unstage the resolved files (`git restore --staged -- <paths>`) so they become normal uncommitted changes again, then `git stash drop <ref>`.
- Cancel: the working tree was clean before the restore (restore happens right after a clean switch), so return to that state: `git reset --merge`, then remove untracked files that the stash introduced (list them with `git ls-tree -r --name-only <ref>^3`, only if they did not exist before). The stash stays parked. Cover this with tests.

### 3.6 ReviewService (git-native reviews)

- Data source: `git for-each-ref --format=... refs/remotes/<remote>` excluding `<remote>/HEAD` and main.
- Unmerged check: `git rev-list --count <remote>/<main>..<remote>/<branch>` > 0 (excluding review-note commits).
- Author: `git log --no-merges --format=%H%x00%an%x00%ae%x00%at%x00%(trailers:key=Multi-Git-Review,valueonly,separator=%x2C) <remote>/<main>..<remote>/<branch>`; the newest entry without a review trailer gives the author. Incoming if author email ≠ `git config user.email`, otherwise outgoing.
- Counts: commits ahead (non-note), files changed via `git diff --name-only -z <remote>/<main>...<remote>/<branch>`.
- Review notes (final decision): empty commit created without checkout:
  1. `git commit-tree <remote>/<branch>^{tree} -p <remote>/<branch> -m "<subject>" -m "<feedback>" -m "Multi-Git-Review: changes-requested\nMulti-Git-Reviewer: <name> <email>"` returns a sha.
  2. `git push <remote> <sha>:refs/heads/<branch>` (fast-forward only; if rejected, fetch and retry once, then report).
  3. Status values: `requested`, `changes-requested`, `approved`.
- Status: latest note wins; "Updated" when non-note commits exist after a `changes-requested` note.
- Approve: write an `approved` note, then run `MergeFlow` with `source = <remote>/<branch>`. For squash approvals the branch never looks merged, so "Delete remote branch" defaults to checked and an approved-but-not-deleted branch is shown under a collapsed "Approved" group.
- "Request review" on the author side: push with upstream, then if a description is given, add a `requested` note the same way (on the local branch: `git commit --allow-empty` is acceptable here because the author is on the branch, then push).

### 3.7 GraphService and layout

- Data: `git log --all --topo-order -z --format=%H%x00%P%x00%an%x00%ae%x00%at%x00%D%x00%s%x00%(trailers:key=Multi-Git-Review,valueonly) --skip=<n> -n <pageSize>`. "Current branch only": replace `--all` with `HEAD`.
- Layout is a **pure, incremental** function `layoutPage(state, commits) → { state, rows }`, so pages continue the previous lane state:
  - `state.lanes: (sha | null)[]` = which commit each lane is waiting for.
  - For each commit: its lane = first lane waiting for it, otherwise the first free lane (or a new one). Other lanes waiting for the same commit converge into it and are freed.
  - The commit's lane now waits for its first parent. Each further parent reuses a lane already waiting for it, or takes a free lane.
  - Each row returns `{ commit, lane, edges: { from, to, colourKey }[], activeLanes }`.
- Lane colour: a lane started by a commit carrying a branch ref gets that branch's colour; main's first-parent chain keeps the neutral main colour; otherwise inherit from the child lane.
- Rendering: fixed row height (28 px), one inline SVG per row (`createSvg`), lane width 14 px, list virtualised or windowed (render visible rows ± buffer) with an `IntersectionObserver` sentinel to load the next page.
- Reset state on any refs change (fetch, commit, branch create/delete).
- Unit-test the layout with hand-built histories: linear, single branch + merge, two parallel branches, octopus merge, root commits, paging boundary in the middle of a branch.

### 3.8 RepoStore and events

- Holds `repos: RepoInfo[]`, `selectedRepoId`, and per repo `{ status, branches, defaultBranch, mergeState, lastFetchedAt, busyLabel }`.
- Typed emitter (small custom class, unsubscribe function returned, registered with `plugin.register` for cleanup). Events: `reposChanged`, `selectionChanged`, `statusChanged(repoId)`, `branchesChanged(repoId)`, `mergeStateChanged(repoId)`, `busyChanged(repoId)`.
- Only the selected repo is fully refreshed. The dropdown requests a light summary (current branch + dirty flag via `git status --porcelain=v2 --branch -uno`) for other repos when it opens, with a short cache.

### 3.9 Refresh strategy

- Vault events `modify`, `create`, `delete`, `rename` → `repoForVaultPath` → debounced (500 ms) status refresh for that repo if it is the selected repo or the status bar repo.
- After every own operation: refresh status and branches of that repo.
- On sidebar view becoming visible and on window `focus`: compare `HEAD` (`git rev-parse HEAD` + symbolic ref) with the cached value; refresh when changed (catches terminal use).
- Manual refresh button.
- **Before any working-tree change** (switch, pull, merge, park, restore, discard, resolve): for every open `MarkdownView` whose file is inside the repo, `await view.save()`. Implement as `EditorFlush.saveOpenFilesIn(repo)`.
- Do not force Obsidian to reload files; its file watcher picks up the changes (agreed with the product owner). Add "open notes follow a branch switch" to `dev/manual-test-checklist.md`; do not add reload workarounds unless a later instruction asks for it.

---

## 4. UI

### 4.1 Views

| View type | Class | Location |
|---|---|---|
| `multi-git-sidebar` | `MultiGitView` | right sidebar (`workspace.getRightLeaf(false)`, reuse existing leaf, `revealLeaf`) |
| `multi-git-diff` | `DiffView` | main area tab; state `{ repoId, path, left: Rev, right: Rev }` |
| `multi-git-resolver` | `ConflictResolverView` | main area tab; state `{ repoId, path }` |

All views implement `getState/setState` so Obsidian restores them. Detach nothing in `onunload` (Obsidian guideline).

### 4.2 Sidebar components (Claudian-inspired)

- `RepoSelector`: full-width chip button with colour dot, name and muted path; opens an anchored popover (opaque background, keyboard navigation with arrows/Home/End/Enter/Escape, type-to-filter, `role="listbox"`). One popover open at a time (`PopoverGroup`).
- `BranchChip`: colour dot + name; popover with search, recent branches, "New branch…", "Merge into main", "Request review".
- `SyncButtons`: icon buttons with labels (Fetch, Pull, Push), spinner while running, disabled without remote.
- `TabBar`: compact icon + label tabs with count badges, `role="tablist"`; label hides below 300 px container width (container query).
- Panels: `ChangesPanel`, `BranchesPanel`, `HistoryPanel`, `ReviewsPanel`; `ConflictBanner` overlays the panel area while a merge or parked restore is in progress.
- Shared building blocks in `src/shared/`: `ToolbarChip`, `Popover`, `PopoverGroup`, `Collapsible` (keyboard accessible, `aria-expanded`), `IconButton` (native `<button type="button">`, `aria-label`), `Badge`, `ColourDot`, `relativeTime()`.
- Icons via `setIcon` (lucide): `git-branch`, `git-commit-horizontal`, `git-merge`, `git-pull-request`, `history`, `refresh-cw`, `download`, `upload`, `arrow-down-up`, `plus`, `minus`, `undo-2`, `more-horizontal`, `alert-triangle`, `check`, `x`, `message-square`.

### 4.3 Main-area views

- `DiffView`: `MergeView` (from `@codemirror/merge`) with both sides read-only, line wrapping on, `EditorView.theme` using Obsidian variables, header with file path and revision labels ("main" / "feature/intro"). Binary files: show "Binary file changed" and, for images, both versions side by side via blob URLs.
- `ConflictResolverView`: renders segments from the parser. Text segments are muted read-only blocks. Conflict cards show Mine/Theirs columns with word-level highlights (`diffWordsWithSpace`), decision buttons, and an editable result area for Edit. Header progress and bulk actions. Saving writes through `app.vault.adapter.write` (vault-relative path) and calls `ConflictService.markResolved`.

### 4.4 Modals

`CreateBranchModal`, `SwitchGuardModal` (Commit first / Park changes and switch / Cancel), `MergeModal`, `ReviewNoteModal` (request review description or request-changes feedback), `ConfirmModal` (destructive actions, lists affected items), `ErrorDetailsModal`. All extend one `BaseModal` that sets focus, handles Escape and Enter, and uses native buttons.

### 4.5 Integration

- Status bar item via `addStatusBarItem`, updated on `active-leaf-change` and store events.
- File-explorer menu via `workspace.on('file-menu')` for `TFolder` items.
- Commands via `addCommand` with stable ids (`multi-git:open`, `multi-git:rescan`, `multi-git:commit`, `multi-git:new-branch`, `multi-git:switch-branch`, `multi-git:fetch`, `multi-git:pull`, `multi-git:push`, `multi-git:merge-into-main`, `multi-git:request-review`). Never rename ids after release.

### 4.6 Styling

- Use only Obsidian variables (`--background-primary/secondary`, `--background-modifier-hover`, `--background-modifier-border`, `--text-normal/muted/faint`, `--interactive-accent`, `--color-red/green/orange`, `--radius-s/m`, `--font-ui-small`).
- Branch colours are applied through a CSS custom property on the element (`el.style.setProperty('--mgit-branch-colour', colour)`), never through static style assignment of other properties (obsidianmd lint rule).
- Keep `min-height: 0` along flex parents so lists scroll; popovers have opaque backgrounds; test in light and dark themes.

---

## 5. Persistence

`loadData/saveData` with a versioned schema:

```ts
interface PluginData {
  version: 1;
  settings: {
    mode: 'single' | 'multi';
    singleRepoPath: string;          // vault-relative, '' = root
    excludedFolders: string[];
    maxScanDepth: number;
    gitBinaryPath: string;           // '' = auto
    remoteName: string;              // 'origin'
    palette: string[];
    confirmDiscard: boolean;
    askStageAllOnCommit: boolean;
    historyPageSize: number;
  };
  lastSelectedRepoId: string | null;
  lastActiveTab: 'changes' | 'branches' | 'history' | 'reviews';
  repos: Record<string, {           // key = repo id (vault-relative path)
    branchColours: Record<string, string>;
    defaultBranchOverride?: string;
  }>;
}
```

- `migrate(raw: unknown): PluginData` fills defaults and upgrades older versions. Unit-tested.
- Writes are debounced (300 ms) through one `DataStore` owner.

---

## 6. Safety rules (non-negotiable)

1. Never `push --force` (or `--force-with-lease`), never `reset --hard`, never `clean -fd` on the whole tree, never rebase.
2. Every destructive action (discard, delete branch, delete remote branch, cancel merge) needs a confirm dialog listing what is affected.
3. Main and the current branch cannot be deleted.
4. Mutations are serialised per repo through `OperationQueue`.
5. Arguments are always passed as arrays; user input (branch names, messages, paths) is never interpolated into a shell string.
6. Git runs non-interactively; no credential prompts.
7. The plugin makes no network calls of its own.
8. Paths at module boundaries are vault-relative; never read or write outside the vault or the repo.

---

## 7. Testing strategy

- **Unit tests (node)**: parsers (status v2, for-each-ref, log, stash list, trailers), conflict marker parser and builder, graph layout, path conversion, error mapping, colour assignment, data migration.
- **Integration tests against real git** (`tests/helpers/gitFixtures.ts`):
  - Create a temp dir per test; isolate git config with `HOME=<tmp>`, `GIT_CONFIG_NOSYSTEM=1`, `GIT_CONFIG_GLOBAL=<tmp>/.gitconfig` containing `init.defaultBranch=main` and a user per clone.
  - `createCollaboration()` returns a bare remote plus two clones (`author`, `reviewer`) with an initial commit on main.
  - Scenarios: discovery (multi, nested ignored, root-is-repo error, single mode, exclusions, depth), stage/commit, create/switch with carried changes, park and restore per branch, restore with conflict (finish and cancel), pull without and with conflicts, merge commit and squash, review request, incoming/outgoing detection, request-changes note round-trip, approve, graph data paging.
  - Run with `pool: 'forks'` and generous timeouts.
- **UI tests (jsdom, few)**: popover keyboard navigation, conflict card decisions update the result, tab bar.
- **Manual test vault**: `node scripts/make-test-vault.mjs <dir>` creates a vault with three repos at different depths (one nested repo inside another to prove it is ignored), each with a bare remote in `<dir>-remotes/` and a second clone to simulate a colleague, plus a ready-made conflict scenario. `npm run dev` builds in watch mode and copies `main.js`, `manifest.json`, `styles.css` into `<test-vault>/.obsidian/plugins/multi-git/` (path from env var `MGIT_TEST_VAULT`).

---

## 8. Known pitfalls

| Pitfall | Mitigation |
|---|---|
| Obsidian launched from the Dock has a minimal PATH, git or helpers (credential managers, gpg) not found | Login-shell PATH resolution, settings override, clear error |
| `.git` is invisible to the vault API | Discovery uses Node `fs` |
| Obsidian saves an open note while git rewrites it | Save open editors before mutations; serialise operations |
| `ours/theirs` differ per context | Label table in 3.5, generated labels |
| Squash merges never look merged | Review "Approved" group, default delete-branch on squash |
| Big vaults | Depth limit, exclusions, debounce, paging, only selected repo fully refreshed |
| Unicode/space file names | `-z` output, `core.quotePath=false` |
| CRLF | Parser preserves line endings; compare with normalised endings |
| Detached HEAD, repo without commits, without remote, without upstream | Explicit states in `RepoStatus`, UI handles each |
| Stash pop partially applied | Cancel path in 3.5, tested |
| simple-git high-level parsers hide edge cases | Use `raw()` with explicit formats and own parsers |
