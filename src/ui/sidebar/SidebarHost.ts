import type { TabId } from '../../constants';
import type { RepoStore } from '../../core/repo/RepoStore';
import type { RepoInfo } from '../../core/repo/types';
import type { ChangesApi } from '../../core/services/ChangesService';
import type { DiffRequest } from '../../core/services/DiffService';
import type { ConfirmOptions, ConfirmResult } from '../modals/ConfirmModal';

/** The two settings the Changes tab asks about while it works. */
export interface ChangesSettings {
  confirmDiscard: boolean;
  askStageAllOnCommit: boolean;
}

/**
 * What the sidebar needs from the plugin besides the repository store. The plugin implements it, and
 * tests supply a small fake, so the sidebar never reaches for settings, the app or the file system itself.
 */
export interface SidebarHost {
  readonly store: RepoStore;
  /** Stage, unstage, discard and commit. */
  readonly changes: ChangesApi;
  /** The tab that was active last time. */
  getActiveTab(): TabId;
  setActiveTab(tab: TabId): void;
  /** Search settings, mentioned in the "no repositories found" message. */
  getScanSettings(): { maxDepth: number };
  /** Looks for repositories again (the "Rescan" button and menu entry). */
  rescan(): void;
  openSettings(): void;
  openRepoFolder(repo: RepoInfo): void;
  /** The "Switch to single mode" button of the "vault is a repository" message. */
  switchToSingleMode(): void;

  getChangesSettings(): ChangesSettings;
  /** The "do not ask again" choice of the "Stage all and commit" question. */
  setAskStageAllOnCommit(ask: boolean): void;
  /** Asks the user to confirm something and resolves once the dialog is closed. */
  confirm(options: ConfirmOptions): Promise<ConfirmResult>;
  /** Shows a short message. */
  notify(message: string): void;
  /** Opens a side-by-side comparison of one file in the main area. */
  openDiff(request: DiffRequest): void;
  /** Opens a file of a repository in Obsidian. `repoPath` is relative to the repository. */
  openFile(repo: RepoInfo, repoPath: string): void;
  /** Opens the "create a branch" dialog. Null until the branch features exist: the commit box then switches its button off. */
  createBranch: (() => void) | null;
}
