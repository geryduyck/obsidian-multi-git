/** Plugin id, as declared in manifest.json. Obsidian prefixes command ids with it. */
export const PLUGIN_ID = 'multi-git';

/** View type of the right-sidebar view. Never rename after release: Obsidian stores it in the workspace layout. */
export const VIEW_TYPE_SIDEBAR = 'multi-git-sidebar';

/** View type of the side-by-side diff in the main area. Never rename after release. */
export const VIEW_TYPE_DIFF = 'multi-git-diff';

/** View type of the conflict resolver in the main area. Never rename after release. */
export const VIEW_TYPE_RESOLVER = 'multi-git-resolver';

/** Icon of the conflict resolver (lucide id). */
export const ICON_RESOLVER = 'git-merge';

/** Icon of the diff view (lucide id). */
export const ICON_DIFF = 'git-compare';

/** Icon used for the ribbon button and the sidebar tab (lucide id). */
export const ICON_SIDEBAR = 'git-branch';

/**
 * Command ids as passed to `addCommand`. Obsidian registers each one as `<plugin id>:<id>`,
 * so `open` becomes `multi-git:open`. Never rename after release.
 */
export const COMMAND_ID = {
  open: 'open',
  rescan: 'rescan',
  commit: 'commit',
  newBranch: 'new-branch',
  switchBranch: 'switch-branch',
  fetch: 'fetch',
  pull: 'pull',
  push: 'push',
  mergeIntoMain: 'merge-into-main',
  requestReview: 'request-review',
} as const;

/** Fully qualified command ids, as users see them in hotkey settings and as the tests assert them. */
export const FULL_COMMAND_ID = {
  open: `${PLUGIN_ID}:${COMMAND_ID.open}`,
  rescan: `${PLUGIN_ID}:${COMMAND_ID.rescan}`,
  commit: `${PLUGIN_ID}:${COMMAND_ID.commit}`,
  newBranch: `${PLUGIN_ID}:${COMMAND_ID.newBranch}`,
  switchBranch: `${PLUGIN_ID}:${COMMAND_ID.switchBranch}`,
  fetch: `${PLUGIN_ID}:${COMMAND_ID.fetch}`,
  pull: `${PLUGIN_ID}:${COMMAND_ID.pull}`,
  push: `${PLUGIN_ID}:${COMMAND_ID.push}`,
  mergeIntoMain: `${PLUGIN_ID}:${COMMAND_ID.mergeIntoMain}`,
  requestReview: `${PLUGIN_ID}:${COMMAND_ID.requestReview}`,
} as const;

/** The tabs of the sidebar, in display order. The ids are stored in the plugin data. */
export const TAB_IDS = ['changes', 'branches', 'history', 'reviews'] as const;

export type TabId = (typeof TAB_IDS)[number];

export const DEFAULT_TAB: TabId = 'changes';
