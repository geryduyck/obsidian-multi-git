import type { TabId } from '../../constants';
import type { RepoStore } from '../../core/repo/RepoStore';
import type { RepoInfo } from '../../core/repo/types';

/**
 * What the sidebar needs from the plugin besides the repository store. The plugin implements it, and
 * tests supply a small fake, so the sidebar never reaches for settings, the app or the file system itself.
 */
export interface SidebarHost {
  readonly store: RepoStore;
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
}
