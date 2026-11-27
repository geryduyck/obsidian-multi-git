import type { TabId } from '../../constants';
import type { RepoStore } from '../../core/repo/RepoStore';
import type { RemoteBranch, RepoInfo } from '../../core/repo/types';
import type { ChangesApi } from '../../core/services/ChangesService';
import type { ConflictFileInfo } from '../../core/services/ConflictService';
import type { DiffRequest } from '../../core/services/DiffService';
import type { CommitDetails, CommitFiles, GraphScope, GraphSession } from '../../core/services/GraphService';
import type { ReviewDetails, ReviewList } from '../../core/services/ReviewService';
import type { SyncActivity } from '../../core/services/SyncService';
import type { ConfirmOptions, ConfirmResult } from '../modals/ConfirmModal';

/** Where a new branch may start from instead of main: one commit of the history (the History tab). */
export interface CreateBranchOptions {
  from?: { sha: string; subject: string };
}

/** Everything the user can do with branches. The plugin implements it with dialogs and the branch services; tests supply a recorder. */
export interface BranchActionsApi {
  /** Switches to a local branch, asking what to do with uncommitted changes first. */
  switchTo(repoId: string, branch: string): Promise<void>;
  /** Checks out a branch of the remote (creates a local branch that tracks it, or switches to the one that exists). */
  checkoutRemote(repoId: string, branch: RemoteBranch): Promise<void>;
  /** Opens the "new branch" dialog for a repository (the selected one by default), with the commit in `options.from` preselected as the start. */
  createBranch(repoId?: string, options?: CreateBranchOptions): Promise<void>;
  renameBranch(repoId: string, branch: string): Promise<void>;
  changeColour(repoId: string, branch: string): Promise<void>;
  deleteBranch(repoId: string, branch: string): Promise<void>;
}

/** Merging a branch into main, with the dialog and the notices that go with it. The plugin implements it; tests supply a recorder. */
export interface MergeApi {
  /** Starts the merge of a local branch into main (the dialog first). Resolves once it ended or is waiting for the conflict banner. */
  mergeIntoMain(repoId: string, branch: string): Promise<void>;
}

/**
 * Reviews as the Reviews tab and the branch menus need them (functional plan 11). The plugin implements it with the review service,
 * the dialogs and the notices; tests supply a recorder. Every method that changes something tells the user itself how it ended.
 */
export interface ReviewsApi {
  /** The branches on the shared copy that wait for a review, as the last fetch left them. */
  list(repoId: string): Promise<ReviewList>;
  /** The commits, the notes and the changed files of one branch of the list ("View changes"). */
  details(repoId: string, branch: string): Promise<ReviewDetails>;
  /** Asks for a review of a local branch: the dialog (an optional description), then the push. */
  requestReview(repoId: string, branch: string): Promise<void>;
  /** The dialog for feedback, then a note on the branch on the shared copy. No checkout is needed. */
  requestChanges(repoId: string, branch: string): Promise<void>;
  /** Writes the approval and runs the merge into main for a branch of the shared copy. */
  approve(repoId: string, branch: string): Promise<void>;
}

/**
 * The History tab (functional plan 12). The plugin implements it with the graph service; tests supply a fake that serves a made-up
 * history. Everything here only reads.
 */
export interface HistoryApi {
  /** Starts reading the history of a repository from its newest commit, a page at a time (the page size is a setting). */
  open(repoId: string, options: { scope: GraphScope }): GraphSession;
  /** The full message, author and date of one commit. */
  details(repoId: string, sha: string): Promise<CommitDetails>;
  /** The files one commit changed, and what they are compared with. */
  files(repoId: string, commit: { sha: string; parents: readonly string[] }): Promise<CommitFiles>;
}

/** Branch colours as the screens need them. `null` is main's neutral colour. */
export interface BranchColoursApi {
  /** The colour of a local branch. */
  colourOf(repoId: string, branch: string | null): string | null;
  /** The colour of a remote branch (`origin/feature/x`): the one of the local branch with the same name. */
  colourOfRemote(repoId: string, remoteRef: string): string | null;
}

/** What waits for the user to commit: a branch switch, a pull or a merge into main. */
export type PendingKind = 'switch' | 'pull' | 'merge';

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

/**
 * What the conflict banner can do (functional plan 10.1). The plugin implements it with the conflict service, the dialogs and
 * the notices; tests supply a recorder. Every method that changes a file or the merge tells the user itself when it fails.
 */
export interface ConflictsApi {
  /** The files that are in conflict, each with what kind of conflict it is. */
  list(repoId: string): Promise<ConflictFileInfo[]>;
  /** Opens the resolver for one file in the main area. */
  open(repoId: string, path: string): void;
  /** Settles a file with mine / with theirs. Resolves true when it worked. */
  keepMine(repoId: string, path: string): Promise<boolean>;
  useTheirs(repoId: string, path: string): Promise<boolean>;
  /** The commit message a finished merge starts with. */
  defaultMessage(repoId: string): Promise<string>;
  /** Finishes the merge or the restore of parked changes. Resolves true when it is finished. */
  finish(repoId: string, message: string): Promise<boolean>;
  /** Asks for confirmation, then takes the merge or restore back. Resolves true when it was cancelled. */
  cancel(repoId: string): Promise<boolean>;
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
  /** Merge a branch into main. */
  readonly merge: MergeApi;
  /** The Reviews tab: the list, "View changes", request a review, request changes, approve. */
  readonly reviews: ReviewsApi;
  readonly colours: BranchColoursApi;
  readonly pendingSwitch: PendingSwitchApi;
  /** Fetch, pull, push and cancel. */
  readonly sync: SyncApi;
  /** The conflict banner: settle a file, finish or cancel the merge. */
  readonly conflicts: ConflictsApi;
  /** The History tab: pages of the log, the details of a commit and its files. */
  readonly history: HistoryApi;
  /** Puts text on the clipboard. Rejects when that is not possible. */
  copyText(text: string): Promise<void>;
  /** The name of the remote ("origin"), a setting. */
  getRemoteName(): string;
  /**
   * Calls `callback` every `ms` milliseconds until the returned function is called (the plugin also stops it when it unloads). Used to
   * keep "Last fetched 5 minutes ago" true. A host without it never redraws on a timer.
   */
  every?: (ms: number, callback: () => void) => () => void;
  /**
   * Says something to screen readers, politely (an `aria-live` region). Used for an operation that takes long. A host without it
   * announces nothing.
   */
  announce?: (message: string) => void;
}
