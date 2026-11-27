# Multi Git: functional plan

This document describes **what** the plugin does and **why**. The technical design is in [technical-plan.md](technical-plan.md), the way of working and milestones in [development-instructions.md](development-instructions.md). The original request is in [assignment.md](assignment.md).

Every decision in this document was agreed with the product owner. Do not deviate unless a decision proves unworkable; then log the deviation in `dev/decisions.md` (see the development instructions).

---

## 1. Purpose

An Obsidian vault often represents one client. Each sub-folder is a project with its own independent git repository, but the projects are related and edited side by side. Existing git plugins handle one repository per vault and expose git in technical terms.

Multi Git is a desktop-only Obsidian plugin that:

- finds every git repository in the vault and lets the user pick one from a prominent dropdown;
- offers all common git features in a friendly, graphical sidebar on the right (inspired by the Claudian plugin's look and feel);
- supports two collaboration flows: merging work into `main` locally, and a git-native review flow through the shared remote;
- makes merge conflicts manageable for people who are not technical.

### 1.1 Guiding principles

1. **Plain git only.** Repositories and remotes are created and linked outside Obsidian. The plugin uses the installed `git` and its existing credentials. It never talks to hosting platform APIs (GitHub, Azure DevOps, GitLab) and never asks for tokens.
2. **Plain language.** The UI explains git concepts in everyday words ("Park changes", "Keep mine", "Use theirs"). Technical terms appear only as secondary hints.
3. **Safe by default.** Nothing destructive happens without confirmation. No force push, no hard reset, no rebase.
4. **Always compare with main.** Any comparison of a branch is made against the repository's default branch (called "main" in this document, whatever its real name).
5. **One repo at a time.** Every action applies to the repository selected in the dropdown.

---

## 2. Personas

| Persona | Goal | Needs |
|---|---|---|
| Author | Works on notes in a project folder and bundles that work into a branch | Quick branch creation, clear list of changes, easy commit, push for review |
| Reviewer | Checks a colleague's work before it lands on main | List of incoming review branches, diff against main, test locally, approve or ask for changes |
| Non-technical collaborator | Edits the same repo as others | Never sees raw conflict markers, gets simple "Keep mine / Use theirs" choices |

---

## 3. Glossary (as used in the UI)

| UI term | Git meaning | Plain explanation shown in tooltips |
|---|---|---|
| Repository (repo) | git repository | A project folder whose history is tracked |
| Main | default branch (`main`, `master`, ...) | The shared, approved version of the project |
| Branch | local branch | A separate line of work, so you can bundle related changes |
| Changes | unstaged and untracked files | Files you changed since the last save point |
| Staged | index | Changes selected to go into the next save point |
| Commit | commit | A save point with a short description |
| Park changes | `git stash` (per branch) | Put unfinished changes aside, they come back when you return to this branch |
| Fetch | `git fetch` | Check the shared copy for news without changing your files |
| Pull | `git pull --no-rebase` | Bring colleagues' changes into your branch |
| Push | `git push` | Send your save points to the shared copy |
| Review branch | remote branch not merged into main | Work a colleague shared and wants reviewed |
| Request review | push branch (+ optional note) | Share your branch so a colleague can review it |
| Approve | merge into main + push | Accept the work into the shared version |
| Conflict | merge conflict | You and someone else changed the same part of a file |
| Mine | the branch you are on (ours) | Your version |
| Theirs | the branch or changes coming in (theirs) | The incoming version |

---

## 4. Repository discovery and selection

### 4.1 Modes (setting "Repository mode")

| Mode | Rule |
|---|---|
| Single repository | The plugin works with exactly one repo. Its location is a setting: the vault root (default) or any sub-folder. The repo dropdown shows one entry. |
| Multiple repositories (default) | The vault root must **not** be a git repo. All sub-folders are scanned. Every folder that contains a `.git` folder (or `.git` file) is a repo. Scanning does not descend into a found repo, so nested repos are ignored. |

### 4.2 Scan rules

- Always skip `.obsidian`, `.trash`, `node_modules` and any folder in the user exclusion list (setting, one path per line, vault-relative).
- Maximum scan depth is a setting (default 4 levels below the vault root).
- Scan on plugin load, on "Rescan repositories" (overflow menu and command) and when the mode or exclusions change.
- Display name of a repo: folder name. Secondary text: vault-relative path. If two repos share a folder name, the path disambiguates.

### 4.3 Error and empty states

| Situation | Behaviour |
|---|---|
| `git` binary not found | Full-panel message: "Git was not found on this computer", button "Open settings" (git path), link-style text explaining how to install git |
| Multi mode but vault root is a repo | Full-panel warning: "Your vault itself is a git repository. Switch to Single repository mode or remove the root repository." Button "Switch to single mode" |
| Single mode, configured path is not a repo | Message with the path and button "Open settings" |
| Multi mode, no repos found | Message "No repositories found in this vault" with "Rescan" and an explanation of exclusions and depth |
| Selected repo disappeared (folder moved/deleted) | Rescan automatically, select the first available repo, show a notice |
| Repo has no commits yet | Changes tab works, other tabs show "No commits yet, make your first commit" |
| Repo has no remote | Fetch/Pull/Push and Reviews are disabled with tooltip "This repository has no remote" |

### 4.4 Repo dropdown

- Prominent at the top of the sidebar, full width of the header row.
- Each entry: colour dot of its current branch, repo name, vault-relative path (muted), current branch name (muted), a dot marker when the repo has uncommitted changes.
- Type-to-filter when there are more than 7 repos.
- The selected repo is remembered and restored on next start. If it no longer exists, fall back to the first repo.

---

## 5. Sidebar layout

The view opens in the **right sidebar** (ribbon icon `git-branch`, command "Open Multi Git").

```
┌──────────────────────────────────┐
│ [▾ project-a  · clients/proj-a ] │  repo dropdown
│ ● feature/intro   ↓2 ↑1          │  branch chip, behind/ahead
│ [Fetch] [Pull] [Push]   ⟳   ⋯    │  sync buttons, refresh, overflow
├──────────────────────────────────┤
│ Changes │ Branches │ History │ Reviews │  icon tab strip with counts
├──────────────────────────────────┤
│ (active tab content)             │
└──────────────────────────────────┘
```

- The **branch chip** shows the branch colour and name. Clicking it opens a branch switcher popover (search, recent branches, "New branch…").
- Behind/ahead counters refer to the upstream of the current branch, known since the last fetch. Tooltip: "2 incoming, 1 outgoing since last fetch (fetched 10 minutes ago)".
- Tabs show a count badge: Changes = number of changed files, Reviews = number of incoming review branches.
- Overflow menu: Rescan repositories, Open repository folder in system file manager, Settings.
- Diffs and the conflict resolver open in the **main editor area**, not in the sidebar.
- The last active tab is remembered per view.

---

## 6. Changes tab (local commits)

### 6.1 Content

- Two collapsible groups: **Staged** and **Changes** (unstaged + untracked), each with a count.
- Toggle between flat list and folder tree.
- Each file row: status letter with colour (A added, M modified, D deleted, R renamed, U conflict), file name, muted folder path, hover actions.
- Row hover actions: Stage (`+`) / Unstage (`−`), Discard changes (only on unstaged, confirm), Open file.
- Group actions: Stage all, Unstage all, Discard all (confirm, lists the files).
- Click a row: open a side-by-side diff (last commit vs working copy, or vs staged version for staged rows) in the main area.

### 6.2 Commit box

- Multi-line message field at the bottom, placeholder "Describe what you changed".
- Commit button shows the target branch with its colour: "Commit to feature/intro".
- Ctrl/Cmd+Enter commits.
- If nothing is staged but there are changes: button reads "Stage all and commit" (asks once, setting to remember).
- Empty message is not allowed.
- **On main warning**: when the current branch is main, show an inline hint above the commit box: "You are about to commit directly on main." with a button "Create a branch instead" that opens the Create branch dialog (uncommitted changes move along).

### 6.3 Acceptance criteria

- Given changed files, when the user clicks `+` on a file, then it moves to Staged and git's index reflects it.
- Given staged files and a message, when the user presses Ctrl/Cmd+Enter, then a commit is created on the current branch, both lists refresh and the History tab shows the new commit.
- Given an unstaged file, when the user chooses Discard and confirms, then the file returns to its last committed state (untracked files are deleted) and Obsidian shows the restored content.
- Given the current branch is main, then the warning and "Create a branch instead" are visible.

---

## 7. Branches

### 7.1 Branches tab

- **Local branches** list. Each row: colour dot, name, "current" marker, ahead/behind versus main ("3 ahead of main, 1 behind"), ahead/behind versus its upstream, a parked-changes icon when parked changes exist for that branch, last commit date.
- Main is pinned at the top with its neutral colour.
- Row click: switch to branch. Row menu: Switch, Merge into main, Request review, Rename, Change colour, Delete.
- Collapsible **Remote branches** section (read-only list, "Check out" action creates a local tracking branch).
- Button "New branch" at the top.

### 7.2 Create branch

Purpose: "I am working in this folder and want to bundle this work."

- Dialog fields: name (live validation, invalid characters explained), start from (Main (default) / Current branch / any branch), colour (auto-picked next palette colour, editable with swatches).
- Uncommitted changes are carried along to the new branch (no stash needed). The dialog says so: "Your 3 uncommitted changes will move to this branch."
- After creation the new branch is current, the chip updates, and a notice confirms.
- Entry points: Branches tab, branch chip popover, Changes tab "Create a branch instead", command palette, and the file-explorer folder context menu "Multi Git: new branch here" (selects the repo containing that folder first).

### 7.3 Switch branch (dirty guard)

When the working tree has uncommitted changes and the user switches branch, show a dialog:

| Option | Effect |
|---|---|
| Commit first | Opens/focuses the commit box with the changes pre-staged. After commit, the switch continues. |
| Park changes and switch | Changes (including untracked files) are parked for the current branch, then the switch happens. |
| Cancel | Nothing happens. |

**Parked changes are per branch.** When the user later switches back to a branch that has parked changes, they are restored automatically and a notice says "Restored your parked changes on feature/intro". If restoring causes a conflict, the conflict flow (section 10) starts and the parked changes are kept until resolved.

After any switch, the files on disk change. Obsidian's own file watcher updates the file tree and open notes. Before switching, the plugin makes sure open notes in that repo are saved.

### 7.4 Rename, recolour, delete

- Rename: validated name, upstream is not renamed (notice explains).
- Change colour: swatch picker, applies immediately everywhere (dropdown, chip, graph).
- Delete: not allowed for main or the current branch. If the branch is not merged into main, the confirm dialog warns "This branch has 4 save points that are not in main. They will be lost." Deleting the remote branch is a separate opt-in checkbox.

### 7.5 Branch colours

- Main always uses a fixed neutral colour.
- Each new branch gets the next unused colour from the palette (setting, sensible default of about 10 accessible colours that work in light and dark themes).
- Existing branches without a stored colour get one on first display.
- The user can override any branch colour. Colours are stored per repo and reused in the dropdown, branch chip, Branches tab, Reviews tab and History graph.

---

## 8. Sync (Fetch, Pull, Push)

- **Fetch**: updates remote information (all branches, prunes deleted ones). Never changes files. Updates ahead/behind and Reviews.
- **Pull**: fetch and merge the upstream into the current branch. Never rebases. Conflicts start the conflict flow. Requires saved open notes. Dirty working tree: git's own rule applies; if git refuses, show "Commit or park your changes first" with the dirty guard options.
- **Push**: pushes the current branch. First push sets the upstream automatically. If rejected because the remote has newer work: "Someone else pushed first. Pull, then push again." with a Pull button. Never force push.
- Authentication failures: "Git could not log in to the remote. Check your git credentials outside Obsidian." The plugin never prompts for passwords; git runs non-interactively (no hanging prompts).
- Every network action shows a spinner on its button and is cancellable after 60 seconds of no progress.
- No background or automatic fetch.

---

## 9. Merge into main (local flow)

Entry points: Branches tab row menu, branch chip popover, command.

1. Dialog shows: "Merge feature/intro into main", number of commits and changed files, options:
   - Merge style: **Merge commit** (default, keeps the branch visible in the graph) or **Squash into one commit** (asks for a commit message, prefilled with the branch's commit subjects).
   - After merging: "Push main" (checked when a remote exists), "Delete branch" (unchecked).
2. Dirty guard applies (section 7.3) before switching to main.
3. The plugin switches to main, (if a remote exists) offers to pull main first when main is behind, then merges.
4. Conflicts: conflict flow starts (section 10). When finished, the remaining steps (push, delete) continue.
5. Success: notice "feature/intro merged into main", the user stays on main.

Acceptance: Given a branch with 2 commits and a clean tree, when the user merges with defaults, then main has a merge commit with both commits as history, the graph shows the branch joining main, and main is pushed.

---

## 10. Conflict resolution (key feature)

Conflicts can occur during Pull, Merge into main, Approve (review) and restoring parked changes.

### 10.1 Conflict banner

When a merge is in progress, a banner replaces the tab content (tabs stay reachable):

> **Merging feature/intro into main.** 3 files need your decision.

- List of conflicted files with per-file quick actions: **Keep mine**, **Use theirs**, **Decide per section**.
- Tooltips spell out the sides: "Keep mine = the version on main (your current branch)", "Use theirs = the version from feature/intro".
- Progress: "1 of 3 files resolved".
- Buttons: **Finish merge** (enabled when all files are resolved, prefilled commit message editable) and **Cancel merge** (confirm: "Undo the merge and return to how things were before").

### 10.2 Resolver view (main area)

- Opens for one file. Shows the file split into normal text and conflict sections.
- Each conflict section is a card with two columns, "Mine" and "Theirs", with word-level highlighting of differences, and buttons **Keep mine**, **Use theirs**, **Keep both** (mine first, then theirs) and **Edit** (free text editing of the result).
- Header: "2 of 5 sections decided", buttons "Keep mine for all", "Use theirs for all", "Save and mark resolved" (enabled when all sections are decided).
- Saving writes the file without markers and marks it resolved. The banner updates.
- If the user opens a conflicted note in the normal editor, a notice offers "Resolve with Multi Git".

### 10.3 Special cases

| Case | Choices |
|---|---|
| Deleted on one side, changed on the other | "Keep the file (changed version)" / "Delete the file" |
| Both added the same file differently | Normal section-by-section resolution |
| Binary file (images, PDFs) | Whole file only: "Keep mine" / "Use theirs", with previews where Obsidian can show them |
| Conflict while restoring parked changes | Same UI, banner reads "Restoring your parked changes on feature/intro". "Mine" = the branch, "Theirs" = your parked changes. Cancelling keeps the parked changes safely parked. |

### 10.4 Acceptance criteria

- Given two clones that changed the same line, when the second user pulls, then the banner appears, no raw markers are needed to resolve, and choosing "Use theirs" + Finish merge produces a merge commit with the remote line.
- Given a resolver view with three sections, when the user decides each and saves, then the file has no conflict markers and is staged.
- Given a merge in progress, when the user chooses Cancel merge and confirms, then the repo returns to its pre-merge state.

---

## 11. Reviews (remote flow, git-native "pull requests")

Pull requests are a hosting-platform feature, not a git feature. Multi Git implements a **git-native equivalent** that works with any remote.

### 11.1 Concepts

- **Request review** = push your branch to the remote, optionally with a description note.
- **Incoming review** = a remote branch that is not merged into main and whose work was made by someone else.
- **Outgoing review** = a remote branch made by you that is not merged into main.
- "You" = the `user.email` from git config for that repo.
- Author of a review branch = author of the most recent commit on the branch that is not in main (review note commits excluded).
- **Review notes** (request, changes requested, approved) are stored in git itself as empty commits on the review branch with a small structured footer. They travel with fetch and push. This keeps notes out of main's files while staying pure git (final decision).

### 11.2 Reviews tab

- Header: "Last fetched 5 minutes ago" + Fetch button (the list is only as fresh as the last fetch).
- Two sections: **Incoming** (default expanded) and **Outgoing**.
- Card per branch: colour dot, branch name, author, last updated, "4 commits ahead of main", "6 files changed", status badge:

| Status | Meaning |
|---|---|
| Open | Pushed, no review note yet, or a review was requested |
| Changes requested | Latest review note asks for changes |
| Updated | New commits after a "changes requested" note |
| Approved | Merged into main (normally disappears from the list after fetch) |

- Card actions:
  - **View changes**: opens a file list of the branch versus main (three-dot comparison: only what the branch added), each file opens a side-by-side diff. Also shows the branch's commits and review notes in order.
  - **Check out to test**: switches to a local tracking branch (dirty guard applies) so the reviewer can open the notes in Obsidian.
  - **Request changes**: dialog with feedback text, stored as a review note and pushed. Allowed without checking out.
  - **Approve**: runs Merge into main (section 9) for the remote branch, pushes main, and offers to delete the remote branch (unchecked by default, confirm).

### 11.3 Request review (author side)

- From the Branches tab row menu or the branch chip popover: "Request review".
- Dialog: optional description ("What should the reviewer look at?"). Pushing sets the upstream. If a description is given, a review note with status "requested" is added.
- The branch appears in the author's Outgoing list.
- When an author sees "Changes requested", the card shows the feedback text. After new commits are pushed, the status becomes "Updated".

### 11.4 Acceptance criteria

- Given user B pushed `feature/x`, when user A fetches, then `feature/x` appears under Incoming with B as author and correct counts versus main.
- Given A requests changes with feedback "Please fix the title", when B fetches, then B's Outgoing card shows "Changes requested" and the feedback, and main is unchanged.
- Given A approves, then main contains `feature/x`'s work, main is pushed, and after the next fetch the branch no longer appears as Incoming.

---

## 12. History tab (git graph)

- Visual graph of commits across all branches (local and remote), newest first, loaded in pages of about 200 commits with lazy loading on scroll.
- Lanes are coloured with branch colours. Merge and fork lines are drawn between lanes.
- Each row: graph cell, commit subject, ref chips (branch names in their colour, remote branches muted, tags), author, relative date ("2 hours ago").
- Filter: "All branches" (default) / "Current branch only".
- Click a row: commit details panel (full message, author, date, hash with copy button, changed files; a file opens a diff of that commit).
- Row context menu: Create branch from here, Copy commit hash.
- Review notes appear as commits with a distinctive review icon.

---

## 13. Obsidian integration

- **Status bar item**: repo name and coloured branch name for the repo that contains the active note (or the selected repo when the note is outside any repo). Click opens the sidebar.
- **File explorer folder context menu**: "Multi Git: new branch here" (selects that folder's repo and opens Create branch), "Multi Git: show in Multi Git" (selects the repo).
- **Commands**: Open Multi Git, Rescan repositories, Commit, New branch, Switch branch, Fetch, Pull, Push, Merge current branch into main, Request review.
- Vault refresh after git changes files: rely on Obsidian's file watcher. Before any action that rewrites files, open notes in that repo are saved first.

---

## 14. Settings

| Setting | Default | Notes |
|---|---|---|
| Repository mode | Multiple | Single / Multiple |
| Single repository path | (vault root) | Only in single mode, folder picker |
| Excluded folders | empty | One vault-relative path per line |
| Maximum scan depth | 4 | 1 to 10 |
| Git binary path | (auto-detect) | Shows detected path and version, "Test" button |
| Remote name | `origin` | Used for sync and reviews |
| Default branch per repo | (auto-detect) | Per-repo override list |
| Branch colour palette | built-in palette | Editable list of colours |
| Confirm before discarding | on | |
| Ask before "Stage all and commit" | on | |
| History page size | 200 | |

Plugin data also stores (not visible as settings): last selected repo, branch colours per repo, last active tab.

---

## 15. Edge cases to handle

- Detached HEAD (after checking out a commit externally): chip shows "Detached at abc1234", creating a branch is offered.
- Branch switched or committed outside Obsidian (terminal): detected on window focus and manual refresh.
- File names with spaces, unicode or quotes.
- Very large repos: status and history stay responsive (paging, debouncing).
- Repo with no upstream for the current branch: ahead/behind hidden, Push sets upstream.
- Remote branch deleted by someone else: pruned on fetch, removed from Reviews.
- Merge or stash conflict started outside Obsidian: banner appears anyway.
- Line ending differences (CRLF) do not show as false conflicts in the resolver.
- An operation already running in a repo: other mutating actions are queued or disabled with a spinner.

---

## 16. Out of scope (v1)

Hosting-platform APIs (real PRs, comments, votes), mobile, rebase, cherry-pick, interactive history editing, force push, submodule management, git LFS management, tags management (tags are displayed only), creating repos or adding remotes, credential management, automatic or scheduled fetch/commit.
