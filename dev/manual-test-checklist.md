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

