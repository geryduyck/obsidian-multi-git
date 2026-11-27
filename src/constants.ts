/** Plugin id, as declared in manifest.json. Obsidian prefixes command ids with it. */
export const PLUGIN_ID = 'multi-git';

/** View type of the right-sidebar view. Never rename after release: Obsidian stores it in the workspace layout. */
export const VIEW_TYPE_SIDEBAR = 'multi-git-sidebar';

/** Icon used for the ribbon button and the sidebar tab (lucide id). */
export const ICON_SIDEBAR = 'git-branch';

/**
 * Command ids as passed to `addCommand`. Obsidian registers each one as `<plugin id>:<id>`,
 * so `open` becomes `multi-git:open`. Never rename after release.
 */
export const COMMAND_ID = {
  open: 'open',
} as const;

/** Fully qualified command ids, as users see them in hotkey settings and as the tests assert them. */
export const FULL_COMMAND_ID = {
  open: `${PLUGIN_ID}:${COMMAND_ID.open}`,
} as const;
