import type { Plugin } from 'obsidian';

import { repoForVaultPath } from '../../core/paths';
import type { RepoStore } from '../../core/repo/RepoStore';

/**
 * Connects Obsidian's events to the status refresh of the selected repository (technical plan 3.9):
 *
 *   - a note or file of that repository is created, changed, deleted or renamed: a debounced refresh;
 *   - a folder that is a repository (or holds one) is deleted or renamed: the repositories are looked for again, which selects another
 *     one and tells the user when the selected repository was the one that went (functional plan 4.3);
 *   - the window gets the focus: a refresh when HEAD moved while the user was elsewhere (a terminal, say), and
 *     otherwise a new look at the branches (one made or deleted there does not move HEAD).
 *
 * Call it once Obsidian's layout is ready: before that Obsidian reports every existing file as "created".
 * The listeners are removed with the plugin.
 */
export function registerRefreshTriggers(plugin: Plugin, store: RepoStore): void {
  const touched = (vaultPath: string): void => {
    const repo = repoForVaultPath(store.repos, vaultPath);
    if (repo && repo.id === store.selectedRepoId) store.scheduleStatusRefresh(repo.id);
  };

  /** True when the path is a repository folder, or a folder that holds one: deleting or moving it takes the repository away. */
  const holdsRepo = (vaultPath: string): boolean => store.repos.some((repo) => repo.vaultPath === vaultPath || repo.vaultPath.startsWith(`${vaultPath}/`));
  const goneOrMoved = (vaultPath: string): void => {
    if (holdsRepo(vaultPath)) store.scheduleRescan();
  };

  const { vault } = plugin.app;
  plugin.registerEvent(
    vault.on('modify', (file) => {
      touched(file.path);
    }),
  );
  plugin.registerEvent(
    vault.on('create', (file) => {
      touched(file.path);
    }),
  );
  plugin.registerEvent(
    vault.on('delete', (file) => {
      touched(file.path);
      goneOrMoved(file.path);
    }),
  );
  plugin.registerEvent(
    vault.on('rename', (file, oldPath) => {
      touched(file.path);
      touched(oldPath);
      goneOrMoved(oldPath);
    }),
  );

  plugin.registerDomEvent(window, 'focus', () => {
    void store.refreshAfterAbsence();
  });
}
