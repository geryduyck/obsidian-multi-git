# Multi Git: manual test checklist

Everything here needs a human in Obsidian. The automated suite (1568 tests) covers the git behaviour, so this list is about look and feel, real Obsidian behaviour and wording for non-technical users. Work through it in order, about 45 minutes.

## 0. Setup

1. The test vault already exists at `obsidian-multi-git/test-vault` (remotes and a colleague clone in `obsidian-multi-git/test-vault-remotes/`), with the built plugin installed. To recreate it: `node scripts/make-test-vault.mjs <dir>`, then `MGIT_TEST_VAULT=<dir> npm run dev`; to rebuild a vault made earlier (this removes its `.obsidian`, so run `npm run dev` again afterwards) add `--force-recreate`. The vault root holds `MGIT-TEST-CASES.md`: a short list of what to try per repository and branch.
2. In Obsidian choose "Open folder as vault", pick `test-vault`, turn off restricted mode and enable Multi Git.

What the vault contains:

| Repository | Ready-made situation |
|---|---|
| `project-alpha` | One local commit that conflicts with the colleague's pushed change, so a Pull conflicts. Branch `budget-update`: a second pull conflict with a CSV file, a picture and a note the colleague deleted. Also holds a nested repo that must be ignored. |
| `clients/project-beta` | News on main on the remote, plus a review branch from the colleague that you have not fetched yet. |
| `archive/2024/project-gamma` | One modified and one untracked file. |
| `clients/project-delta` | Reviews. After a Fetch: three incoming requests (`colleague/meeting-templates` big, `colleague/fix-glossary-typos` small, `colleague/earlier-launch` conflicts with main on Approve), your `vera/launch-plan` with feedback and your approved `vera/faq-update`. |

## 1. Load and repository selection

- The `git-branch` ribbon icon opens "Multi Git" in the right sidebar. Running "Open Multi Git" again reuses the same tab. The view returns after restarting Obsidian.
- The repo dropdown lists four repos (not the nested one), each with a colour dot, name, muted path, branch and a dirty dot on gamma. The popover is opaque, works with the keyboard (arrows, Home, End, Enter, Escape) and focus returns to the chip.
- Start Obsidian from the Dock, not a terminal: git is still found. Set a wrong git path in Settings and press Test: a clear message appears.
- Try each state: git missing, a `git init` in the vault root ("Switch to single mode"), a single-mode path that is not a repo, all repos excluded ("No repositories found"), and deleting or renaming the selected repo folder in the file explorer (within about a second the sidebar switches to another repo with a notice).
- Overflow menu: Rescan, Open repository folder in the file manager, Settings. The command "Rescan repositories" shows "Found N repositories".

## 2. Changes (use project-gamma)

- Row hover and focus actions look right. Stage, Unstage and Open file work. Clicking a row opens a side-by-side diff in the main area (read-only, readable, long unchanged stretches folded); the next click reuses the same tab.
- Commit with Cmd/Ctrl+Enter. "Stage all and commit" asks once. On main the warning "You are about to commit directly on main" shows with "Create a branch instead".
- Discard a modified note and an untracked note: open notes are saved first, Obsidian shows the restored content or the removed file without a reload.
- A commit or branch switch made in a terminal shows up when the window regains focus. Editing and saving a note updates the list after about half a second.

## 3. Branches and parked changes

- Create a branch from the Branches tab, the chip, "Create a branch instead", the command palette and the folder menu "Multi Git: new branch here". Your uncommitted changes move along, as the dialog says.
- Make uncommitted changes, switch branch: the dialog offers Commit first, Park changes and switch, Cancel. After parking, switching back restores them with a notice. "Commit first" shows "After you commit, Multi Git switches to ..." and continues by itself.
- Open notes follow a branch switch: notes on both branches change in place, notes only on the other branch disappear, and an unsaved note is saved first.
- Rename, change colour (applies everywhere), delete (warns about save points not in main; main and the current branch cannot be deleted).
- Status bar item follows the active note's repo with a coloured branch name; click opens the sidebar.

## 4. Sync (use project-beta)

- Fetch shows incoming counts and "fetched N minutes ago" in the tooltip; Pull brings in main; Push sets the upstream on a first push. Spinners turn and look right in both themes.
- A black-hole remote address: after 60 seconds of silence the button becomes "Cancel" and works.
- A private HTTPS remote without stored credentials gives the friendly message and no password window. A rejected push shows "Someone else pushed first" with a Pull button (only when the pushed branch is the current one).
- Pull with unsaved edits in an open note: the dialog, then the note updates after "Park changes and pull".

## 5. Conflicts (use project-alpha, judge the wording as a non-technical user)

- Press Pull in alpha. The banner appears by itself with plain wording ("... files need your decision"), a progress line and the quick actions Keep mine, Use theirs, Decide per section, each with a tooltip that spells out which side is which. Other tabs show a slim "Show conflicts" strip.
- Open the resolver: two columns per section with word highlighting, Keep mine, Use theirs, Keep both, Edit, bulk buttons, "Save and mark resolved" enabled only when all sections are decided. Opening the conflicted note in the normal editor offers "Resolve with Multi Git".
- Finish merge with an edited message, and in another run Cancel merge (the confirmation lists the files and the repo returns to how it was).
- Edit the note in the editor while the resolver is open, then Save in the resolver: nothing is overwritten and a note explains.
- Image conflict shows both pictures. Deleted on one side offers "Keep the file" or "Delete the file". Ready-made: in alpha switch to `budget-update`, Fetch, Pull (CSV text, `assets/logo.png`, deleted `notes/old-risks.md`).
- A parked-changes restore that conflicts: Finish (changes come back as normal changes) and Cancel (new files removed, changes stay parked).
- Merge started in a terminal: the banner appears after the window regains focus. A rebase or cherry-pick started in a terminal lists the files with a note and no buttons.

## 6. Merge into main

- Merge dialog (row menu, chip, command "Merge current branch into main"): counts, merge commit or squash with a prefilled message, "Push main", "Delete branch". Check light and dark themes, focus order, Enter and Escape.
- "Pull main first?" appears when main is behind. A merge conflict resumes with push and delete after Finish. A rejected push keeps the local merge and offers Pull.
- "Park changes and merge" with "Delete branch" keeps the branch and says why. The several notices after one merge are not too noisy.

## 7. Reviews (use project-delta, with project-beta as a plain branch without a note)

- Ready-made in delta after a Fetch: Incoming `colleague/meeting-templates` (note, 3 commits, 6 files including a rename and a delete) and `colleague/fix-glossary-typos` (small): try View changes, Check out to test, Request changes, Approve. Outgoing `vera/launch-plan` shows the feedback block; `vera/faq-update` sits in the collapsed Approved group.
- Approve `colleague/earlier-launch`: the merge conflicts in `notes/roadmap.md`; resolve it, or cancel and see that the approval stays.
- After a fetch the colleague's branch appears under Incoming with author, counts and a status badge; the tab badge counts incoming branches. Outgoing and a collapsed Approved group work. "Last fetched" ages by itself after a minute.
- View changes: commits and notes in order, each file opens a diff (left where the branch started, right the branch), including a renamed and a deleted file.
- Check out to test with a dirty tree (guard dialog) and on a copy that is behind (fast-forwarded or a clear message).
- Request changes without a checkout; the author sees the feedback and "Changes requested" after a fetch, then "Updated" after a push. Request review from the row menu, the chip and the command palette (staged files never end up in the note).
- Approve: dialog wording ("Approve and merge"), squash ticks "Delete branch", cancelling afterwards says the approval stays.

## 8. History

- Graph lanes, colours, merge and fork lines, ref chips (local in colour, remote muted, tags, HEAD marker) and the review icon look right in light and dark themes. Check a repo with thousands of commits: smooth scrolling, next page loads before the end, "start of the history" footer, scroll position kept when the tab is hidden and shown.
- Filter All branches or Current branch only. Details panel (Escape closes, focus returns, files open diffs). "Create branch from here" and "Copy commit hash" (reaches the real clipboard).
- A fetch, commit or switch outside Obsidian refreshes the list and keeps the selected commit.

## 9. Accessibility, themes and settings

- VoiceOver: tabs, popovers and dialogs (arrows, Escape, focus return, Tab stays inside a dialog); notices are read once; a pull or fetch over 1.5 seconds is announced once; panel failures are read as alerts.
- Light and dark themes: muted text contrast and visible focus rings (including the status bar item). Sidebar width 200 to 300 px: no horizontal scroll, labels collapse to icons. Reduced motion (macOS setting): the sync icon does not rotate. A pop-out window still works.
- Settings: mode, single path, exclusions, depth, git path with Test, remote name, main branch per repository, palette, the two confirmation toggles and history page size all save and take effect.

## 10. Release install

- `npm run release`, copy `release/multi-git/` (`main.js`, `manifest.json`, `styles.css`) into a real vault at `.obsidian/plugins/multi-git/`, enable it and repeat section 1.
