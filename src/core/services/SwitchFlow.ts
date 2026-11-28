import type { RepoStore } from '../repo/RepoStore';
import { countChangedFiles, hasChanges, waitsForDecisions } from '../repo/status';
import type { RepoInfo, RepoStatus } from '../repo/types';
import type { BranchService, CatchUp } from './BranchService';
import { detachedParkKey, type ParkedChangesService, type RestoreResult } from './ParkedChangesService';

/** What the user decides when there are uncommitted changes (functional plan 7.3). */
export type GuardChoice = 'commit' | 'park' | 'cancel';

/** What the dialog is told about the situation. */
export interface GuardRequest {
  repoId: string;
  /** The branch you are on, or null on a detached HEAD. */
  from: string | null;
  /** The branch you want to go to. */
  to: string;
  /** Number of files with changes. */
  changeCount: number;
}

/** The two things the flow needs from the user interface. Tests supply fakes. */
export interface SwitchUi {
  /** Asks what to do with the uncommitted changes. */
  guard(request: GuardRequest): Promise<GuardChoice>;
  /**
   * "Commit first": stage the changes, bring the commit box into view and wait for the commit. Resolves
   * true once a commit was made, false when the user gave up.
   */
  commitFirst(repoId: string, request: GuardRequest): Promise<boolean>;
}

/** Where to go: a local branch, or a branch of the remote (a local branch that tracks it is created). */
export type SwitchTarget = { type: 'local'; name: string } | { type: 'remote'; remote: string; name: string };

export type SwitchOutcome =
  | { status: 'unchanged' }
  | { status: 'cancelled' }
  | {
      status: 'switched';
      branch: string;
      /** The branch (or detached HEAD) whose changes were parked on the way, or null. */
      parkedFrom: string | null;
      /** What happened to the parked changes of the target branch. */
      restore: RestoreResult;
      /** For a branch checked out from the remote: what happened to the copy on this computer (see `CatchUp`). */
      catchUp?: CatchUp;
    };

/** The switch cannot start because a merge or a conflict is waiting for a decision. */
export class SwitchBlockedError extends Error {
  constructor() {
    super('A merge or a conflict has to be finished before the branch can change.');
    this.name = 'SwitchBlockedError';
  }
}

/** How a switch differs from the plain one. The merge flow switches to main and brings the parked changes back itself, later. */
export interface SwitchRunOptions {
  /** Bring back the parked changes of the branch you arrive on. Default true. */
  restoreOnArrival?: boolean;
  /**
   * When you are on the target branch already, still ask about uncommitted changes (and park them if the user wants) instead of
   * doing nothing. The outcome is then `switched` with `parkedFrom` set, or `unchanged` when there was nothing to ask about.
   */
  guardWhenAlreadyThere?: boolean;
}

export interface SwitchFlowOptions {
  store: RepoStore;
  branches: Pick<BranchService, 'switchTo' | 'checkoutRemote'>;
  parked: Pick<ParkedChangesService, 'park' | 'restore'>;
  /** Runs first: the plugin saves the open notes there, so git sees what the user sees. */
  beforeWorkingTreeChange?: (repo: RepoInfo) => Promise<void>;
}

/** How often the guard may come back after "Commit first" left something uncommitted. */
const MAX_GUARD_ROUNDS = 5;

/**
 * Switching branches with uncommitted changes (functional plan 7.3): save the open notes, ask what to do
 * when the tree is dirty (commit first, park, cancel), switch, and bring back the parked changes of the
 * branch you arrive on. The user interface is a pair of callbacks, so the flow can be tested without it.
 */
export class SwitchFlow {
  constructor(private readonly options: SwitchFlowOptions) {}

  async run(repoId: string, target: SwitchTarget, ui: SwitchUi, runOptions: SwitchRunOptions = {}): Promise<SwitchOutcome> {
    const { store, branches, parked } = this.options;
    const repo = store.getRepo(repoId);
    if (!repo) throw new Error(`Unknown repository "${repoId}".`);
    const targetName = target.name;

    await this.options.beforeWorkingTreeChange?.(repo);
    let status = await store.refreshStatus(repoId);
    if (!status) throw new Error('The status of the repository could not be read.');
    if (this.waitsForDecisions(repoId, status)) throw new SwitchBlockedError();
    const alreadyThere = target.type === 'local' && status.branch.head === targetName;
    if (alreadyThere && runOptions.guardWhenAlreadyThere !== true) return { status: 'unchanged' };

    let parkedFrom: string | null = null;
    for (let round = 0; hasChanges(status); round++) {
      if (round >= MAX_GUARD_ROUNDS) return { status: 'cancelled' };
      const request: GuardRequest = { repoId, from: status.branch.head, to: targetName, changeCount: countChangedFiles(status) };
      const choice = await ui.guard(request);
      if (choice === 'cancel') return { status: 'cancelled' };

      if (choice === 'park') {
        parkedFrom = this.parkKey(status);
        await parked.park(repoId, parkedFrom);
        break;
      }

      if (!(await ui.commitFirst(repoId, request))) return { status: 'cancelled' };
      const fresh = await store.refreshStatus(repoId);
      if (!fresh) throw new Error('The status of the repository could not be read.');
      status = fresh;
      if (this.waitsForDecisions(repoId, status)) throw new SwitchBlockedError();
    }

    if (alreadyThere) {
      return parkedFrom === null ? { status: 'unchanged' } : { status: 'switched', branch: targetName, parkedFrom, restore: { status: 'none' } };
    }

    let catchUp: CatchUp | undefined;
    try {
      if (target.type === 'local') await branches.switchTo(repoId, targetName);
      else catchUp = await branches.checkoutRemote(repoId, target.remote, targetName);
    } catch (error) {
      // Nothing moved: put the parked changes back where they were taken from.
      if (parkedFrom !== null) await parked.restore(repoId, parkedFrom).catch(() => undefined);
      throw error;
    }

    const restore: RestoreResult = runOptions.restoreOnArrival === false ? { status: 'none' } : await parked.restore(repoId, targetName);
    return { status: 'switched', branch: targetName, parkedFrom, restore, ...(catchUp ? { catchUp } : {}) };
  }

  /** A merge, a conflict or the restore of parked changes waits for the user: the branch must not change under it. */
  private waitsForDecisions(repoId: string, status: RepoStatus): boolean {
    return waitsForDecisions(status, this.options.store.getState(repoId));
  }

  /** The name the parked changes of the current state are filed under. */
  private parkKey(status: RepoStatus): string {
    const { head, oid } = status.branch;
    return head ?? detachedParkKey(oid ? oid.slice(0, 7) : 'unknown');
  }
}
