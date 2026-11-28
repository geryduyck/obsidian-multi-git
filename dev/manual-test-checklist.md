# Multi Git: manual test checklist

Checks that only a human can do in Obsidian. Items are appended per milestone during the build and ordered and finalised in the final phase.

## Collected per milestone

### M0

- Create a test vault with `node scripts/make-test-vault.mjs <dir>`, open it in Obsidian ("Open folder as vault") and switch off restricted mode (community plugins).
- Run `MGIT_TEST_VAULT=<dir> npm run dev`, enable Multi Git, check the `git-branch` ribbon icon appears.
- Click the icon: "Multi Git" opens in the right sidebar with the placeholder text. Running "Open Multi Git" from the command palette again reuses the same tab.
- The view returns after restarting Obsidian; disabling the plugin does not break the layout.
- Settings, Community plugins, Multi Git shows the placeholder row.
- Light and dark themes: the placeholder text is muted and legible.

### M1

- Open a vault with several repos: repo dropdown shows colour dot, name, muted path, branch and dirty dot; opaque popover over the tabs; light and dark themes.
- Resize the sidebar below 300 px: tab and sync labels become icon-only, names on hover.
- Keyboard only: Tab to the chip, Down opens, arrows/Home/End move, Enter picks, Escape returns focus. With more than 7 repos the filter field takes focus.
- Start Obsidian from the Dock (not a terminal): git is still found. Set a wrong git path in Settings and press Test.
- Settings: folder row only in single mode, exclusions text area, depth validation, git row with status line.
- States: git missing, vault root is a repo ("Switch to single mode"), single path not a repo, no repos found (Rescan), selected repo folder deleted then Rescan shows a notice.
- Overflow menu: Rescan, Open repository folder in the file manager, Settings. Command palette "Rescan repositories" shows "Found N repositories". Last selected repo and tab survive a restart.

### M2

- Changes tab: row hover and focus actions in light and dark themes; commit box stays pinned while the list scrolls in a narrow sidebar.
- Click a row: diff opens in a main-area tab (height, scrolling, read-only, readable in both themes, collapsed unchanged lines); the next click reuses the same tab.
- Discard a modified note and an untracked note: open notes are saved first, Obsidian shows the restored content or the removed file without a reload.
- Commit (Cmd/Ctrl+Enter), check the lists refresh. "Stage all and commit" asks once.
- Commit or switch branch in a terminal, then focus the Obsidian window: the lists and chip update. Edit and save a note: the Changes list updates after about half a second.
- Settings toggles (confirm before discarding, ask before stage all and commit) work. Confirm dialog: focus starts on Cancel for destructive actions, Escape and Enter behave.
- "Open file" on non-note files (PDF, image).

### M3

- Open notes follow a branch switch: after switching, parking or restoring, notes that exist on both branches change in place; notes that exist only on the other branch disappear; an open note with unsaved typing is saved before the switch.
- Branch chip popover in light and dark themes (opaque, search, arrows, Escape, colour dot). Disabled "Merge into main" and "Request review" show tooltips (the tooltip relies on `MenuItem.dom`, not in the public typings).
- Row menu on the ellipsis button and on right click; colour swatches and name-validation messages in the dialogs.
- "Commit first" flow: changes pre-staged, commit box focused, banner "After you commit, Multi Git switches to ...", then the switch continues. "Cancel the switch" works.
- Status bar item follows the active note's repository, shows the coloured branch, click opens the sidebar.
- File explorer folder menu: "Multi Git: new branch here" selects that folder's repo first; "Multi Git: show in Multi Git".
- Command palette: Commit, New branch, Switch branch (search modal).
- Settings: palette textarea, "main branch per repository" lines.
- A parked-changes restore that conflicts shows the notice, the Conflicts group in the Changes tab and the parked icon on the branch.
- With a real remote: "Check out" a remote branch, delete the remote branch, rename a branch that has an upstream.
- A branch created or switched in a terminal shows up when the window regains focus.

### M4

- Spinner on the sync button turns; after 60 s of silence (use a black-hole remote address) the button turns into "Cancel" and cancelling works. Buttons look right in light and dark themes, branch chip and counters share one row at a narrow sidebar width.
- Notices with buttons (Pull, Show details) display and dismiss; the details dialog selects and copies.
- Real credentials: a private HTTPS remote with no stored credentials gives the friendly message and no window. Check Git Credential Manager and an ssh key via `core.sshCommand`.
- Pull with unsaved edits in an open note: the guard dialog, then the note updates after "Park changes and pull".
- Pull conflict: the Conflicts group appears and Pull stays disabled until it is resolved.
- Fetch, Pull and Push commands in the command palette. Ahead/behind tooltip shows "fetched N minutes ago", also after a fetch made in a terminal.

### M5 (judge the wording as a non-technical user)

- Pull conflict in the test vault: banner wording and progress, light and dark themes. The Changes tab shows the banner by itself; the other tabs show a slim strip with "Show conflicts".
- Resolver: card columns (stacked below about 520 px), word highlighting, folding of long unchanged text, Edit text area, bulk buttons, "Save and mark resolved". An open note updates in the editor after a per-section save.
- Open a conflicted note in the normal editor: notice with "Resolve with Multi Git".
- Image conflict: both pictures show. Deleted on one side: "Keep the file" / "Delete the file".
- Finish with an edited message. Cancel merge: the confirmation lists the files and the repo returns to how it was.
- Parked-changes restore conflict: Finish (changes come back as normal changes), Cancel (new files removed, changes stay parked).
- Merge started in a terminal: the banner appears after the window regains focus.
- Cancel of a park-and-pull brings the parked changes back.

### M6

- Merge dialog in light and dark themes: radios, squash message toggling, checkbox layout, focus order, Enter and Escape.
- Merge from the row menu of a branch you are not on: file tree and open notes follow the switch to main.
- "Commit first" path: the commit box line "After you commit, Multi Git merges X into the main branch." and the automatic continuation after the commit.
- Squash conflict in the banner: editable message box, Finish and Cancel, notices that follow. Merge-commit conflict that resumes with push and delete.
- Rejected push shows "Someone else pushed first" with a Pull button. "Pull main first?" appears with a real fetched remote.
- Remote branch delete with real credentials.
- Command "Merge current branch into main" on main, on a detached HEAD and on a feature branch.
- Wording of the several notices after one merge (merged, pushed, deleted, restored): is it too noisy?

### M7

- Reviews tab with a real remote and a second clone: Incoming, Outgoing and collapsed Approved groups, status badges, tab badge count; light and dark themes; width below 300 px. "Last fetched" text and the Fetch spinner.
- "View changes" inline: each file opens the diff in the main area (left = where the branch started, right = the branch on the shared copy), including a renamed and a deleted file.
- "Check out to test" with a dirty working tree (guard dialog); the file tree follows the switch.
- "Request changes" without a checkout; the author sees the feedback after a fetch and the status becomes Updated after a push.
- Approve dialog wording ("Approve ..." and "Approve and merge"); squash ticks "Delete branch" automatically; unticking keeps the branch under Approved. Cancelling the dialog or the conflict banner after approving: check the "stays approved" notice wording.
- "Request review" from the row menu (also for a branch you are not on), the chip and the command palette; with staged files confirm they are not in the note.
- Missing `user.email` message; no-remote state; real credentials when pushing a note over HTTPS or ssh.

### M8

- History tab in light and dark themes: lane lines and neutral main, chip colours, HEAD marker, review ring. The 28 px row height and the lane alignment of the graph cell look right.
- Narrow sidebar: author hides below 380 px container width; long branch names and many chips fold to "+n".
- Scroll a real repo with thousands of commits: smooth scrolling, the next page loads before the end, "start of the history" footer. A tab hidden and shown again keeps its scroll position.
- Details panel docking (55% max height), Escape and focus return, the keyboard menu key opens the context menu.
- "Create branch from here": commit preselected, uncommitted changes carry along, a clash shows the failure notice. "Copy commit hash" reaches the real clipboard.
- A file in the details opens the diff tab (merge, root, rename, binary commits).
- Review notes from a second clone show the icon and label.
- A fetch, commit or switch outside Obsidian refreshes the list and keeps the selected commit. Tags created in a terminal appear after the next reload.
- Settings: History page size row.

### M9

- Screen reader (VoiceOver): tabs, popovers and dialogs (arrow keys, Escape, focus return, Tab and Shift+Tab stay inside a dialog); notices are read once; a pull or fetch over 1.5 s is announced once; panel failures are read as alerts.
- Light and dark themes: muted text contrast and visible focus rings, including the status bar item.
- Narrow sidebar (about 200 to 300 px): no horizontal scroll, labels collapse to icons.
- Reduced motion (OS setting): the sync button icon does not rotate.
- Reviews tab: "Last fetched" ages by itself after a minute. A rejected push of a review branch shows no "Pull" button when you are on another branch.
- Pop-out window: popovers and announcements still work.
- Release: `npm run release`, copy `release/multi-git/` into a real vault and enable it.

### Fix round A (final phase)

- Delete a branch whose shared copy has colleague commits: the dialog names the count; ticking the shared-copy box is the consent. Offline: no shared-copy tick box, with a sentence explaining why.
- Merge with "Delete branch" plus "Also delete from the shared copy" while a colleague pushes during the dialog: branch deleted locally, shared copy kept, notice. Same for Approve with a late fix by the author.
- "Park changes and merge" plus "Delete branch": the branch stays; switching back restores the parked work.
- Park an untracked file, then get a same-named file on the branch (pull or commit): the notice names the files; move them, switch away and back, it restores.
- Restore with a local edit overlapping a stashed file: no stray new files remain and the notice quotes git. Two parked sets for one branch: the notice mentions the earlier one.
- A branch and a tag with the same name: push, merge and the status head all work.

### Fix round B (final phase)

- Start a rebase with a conflict in a terminal: the banner lists the files with a note and no buttons; an open resolver shows only the message; opening the note does not offer "Resolve with Multi Git".
- Park changes on main, cherry-pick a conflicting commit in a terminal: no "Restoring your parked changes" banner, and the parked entry is still on the Branches tab afterwards.
- With the resolver open, edit and save the same note in the editor, then press Save: nothing is overwritten, and a note and notice explain, with unchanged decisions kept.
- Resolve a file, edit it again, press Cancel merge (merge commit and squash): the confirmation lists the file; after confirming the merge is undone.
- On a machine without a git identity: commit, Finish, merge, squash and pull-merge messages tell you to set your name and email.
- Move or delete the selected repo folder in Finder, and rename it in the file explorer: within about a second the sidebar switches to the first repo with a notice.
- "Check out to test" on a behind, a diverged and an up-to-date local copy: check the notices.
- Wording: "You are here" chip, merge dialog, Staged tooltips.

