import { type App, Notice } from 'obsidian';

import { VIEW_TYPE_DIFF, VIEW_TYPE_RESOLVER } from '../../constants';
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

/**
 * Shows one conflicted file in the resolver. One resolver tab is reused, so settling several files one after the other
 * does not fill the workspace with tabs.
 */
export async function openResolver(app: App, repoId: string, path: string): Promise<void> {
  const { workspace } = app;
  const leaf = workspace.getLeavesOfType(VIEW_TYPE_RESOLVER)[0] ?? workspace.getLeaf('tab');
  await leaf.setViewState({ type: VIEW_TYPE_RESOLVER, active: true, state: { repoId, path } });
  await workspace.revealLeaf(leaf);
}
