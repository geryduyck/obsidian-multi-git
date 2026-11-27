import { type App, Notice } from 'obsidian';

import { VIEW_TYPE_DIFF } from '../../constants';
import { toVaultPath } from '../../core/paths';
import type { RepoInfo } from '../../core/repo/types';
import type { DiffRequest } from '../../core/services/DiffService';
import { STRINGS } from '../strings';

/** Opens a file of a repository in the main area. `repoPath` is relative to the repository. */
export async function openRepoFile(app: App, repo: RepoInfo, repoPath: string): Promise<void> {
  const file = app.vault.getFileByPath(toVaultPath(repo, repoPath));
  if (!file) {
    new Notice(STRINGS.changes.notices.cannotOpen);
    return;
  }
  await app.workspace.getLeaf(false).openFile(file);
}

/**
 * Shows a comparison in the diff view. One diff tab is reused, so clicking through the changed files does
 * not fill the workspace with tabs; the first one opens as a new tab in the main area.
 */
export async function openDiff(app: App, request: DiffRequest): Promise<void> {
  const { workspace } = app;
  const leaf = workspace.getLeavesOfType(VIEW_TYPE_DIFF)[0] ?? workspace.getLeaf('tab');
  await leaf.setViewState({ type: VIEW_TYPE_DIFF, active: true, state: { ...request } });
  await workspace.revealLeaf(leaf);
}
