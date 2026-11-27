import type { TabId } from '../../constants';
import type { RepoStore } from '../../core/repo/RepoStore';
import type { RemoteBranch, RepoInfo } from '../../core/repo/types';
import type { ChangesApi } from '../../core/services/ChangesService';
import type { DiffRequest } from '../../core/services/DiffService';
import type { SyncActivity } from '../../core/services/SyncService';
import type { ConfirmOptions, ConfirmResult } from '../modals/ConfirmModal';

/** Everything the user can do with branches. The plugin implements it with dialogs and the branch services; tests supply a recorder. */
export interface BranchActionsApi {
  /** Switches to a local branch, asking what to do with uncommitted changes first. */
  switchTo(repoId: string, branch: string): Promise<void>;
  /** Checks out a branch of the remote (creates a local branch that tracks it, or switches to the one that exists). */
  checkoutRemote(repoId: string, branch: RemoteBranch): Promise<void>;
  /** Opens the "new branch" dialog for a repository (the selected one by default). */
  createBranch(repoId?: string): Promise<void>;
  renameBranch(repoId: string, branch: string): Promise<void>;
  changeColour(repoId: string, branch: string): Promise<void>;
  deleteBranch(repoId: string, branch: string): Promise<void>;
}

/** Branch colours as the screens need them. `null` is main's neutral colour. */
export interface BranchColoursApi {
  /** The colour of a local branch. */
  colourOf(repoId: string, branch: string | null): string | null;
  /** The colour of a remote branch (`origin/feature/x`): the one of the local branch with the same name. */
  colourOfRemote(repoId: string, remoteRef: string): string | null;
}

/** What waits for the user to commit: a branch switch or a pull. */
export type PendingKind = 'switch' | 'pull';

/** A switch or a pull that waits for the user to commit ("Commit first"). */
export interface PendingSwitchApi {
  /** The action that waits in this repository, or null. `kind` is 'switch' when it is left out. */
  get(repoId: string): { target: string; kind?: PendingKind } | null;
  /** Gives the wait up. The branch stays as it is, nothing is pulled. */
  cancel(repoId: string): void;
  /** Calls `listener` when an action starts or ends waiting. Returns the function that stops listening. */
  onChange(listener: () => void): () => void;
}

/** What the header buttons and the commands need to fetch, pull and push, with the dialogs and notices that go with them. */
export interface SyncApi {
  /** Each action works on the given repository, or on the selected one. */
  fetch(repoId?: string): Promise<void>;
  pull(repoId?: string): Promise<void>;
  push(repoId?: string): Promise<void>;
  /** Stops the network action that runs in a repository (the button offers this after 60 seconds without progress). */
  cancel(repoId: string): void;
  /** The network action that runs in a repository now, or null. */
  activity(repoId: string): SyncActivity | null;
  /** Calls `listener` when an action starts, stalls or ends. Returns the function that stops listening. */
  onActivityChange(listener: () => void): () => void;
}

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
  /** Opens the "create a branch" dialog for the selected repository. Null switches the commit box button off. */
  createBranch: (() => void) | null;

  /** Switch, create, rename, recolour, delete. */
  readonly branchActions: BranchActionsApi;
  readonly colours: BranchColoursApi;
  readonly pendingSwitch: PendingSwitchApi;
  /** Fetch, pull, push and cancel. */
  readonly sync: SyncApi;
  /** The name of the remote ("origin"), a setting. */
  getRemoteName(): string;
}
