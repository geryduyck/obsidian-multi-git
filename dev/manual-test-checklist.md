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

