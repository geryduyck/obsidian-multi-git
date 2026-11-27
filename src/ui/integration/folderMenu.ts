import { type Plugin, TFolder } from 'obsidian';

import { repoForVaultPath } from '../../core/paths';
import type { RepoStore } from '../../core/repo/RepoStore';
import { STRINGS } from '../strings';

export interface FolderMenuHandlers {
  /** Selects the repository, then opens the "new branch" dialog for it. */
  newBranch: (repoId: string) => void;
  /** Selects the repository and shows the sidebar. */
  show: (repoId: string) => void;
}

/**
 * Adds "Multi Git: new branch here" and "Multi Git: show in Multi Git" to the context menu of a folder in the
 * file explorer, for folders that lie inside a repository (functional plan 13). The listener is removed with the plugin.
 */
export function registerFolderMenu(plugin: Plugin, store: RepoStore, handlers: FolderMenuHandlers): void {
  plugin.registerEvent(
    plugin.app.workspace.on('file-menu', (menu, file) => {
      if (!(file instanceof TFolder) || store.phase !== 'ready') return;
      const repo = repoForVaultPath(store.repos, file.path);
      if (!repo) return;

      menu.addItem((item) => {
        item
          .setTitle(STRINGS.folderMenu.newBranch)
          .setIcon('git-branch')
          .onClick(() => {
            handlers.newBranch(repo.id);
          });
      });
      menu.addItem((item) => {
        item
          .setTitle(STRINGS.folderMenu.show)
          .setIcon('git-commit-horizontal')
          .onClick(() => {
            handlers.show(repo.id);
          });
      });
    }),
  );
}
