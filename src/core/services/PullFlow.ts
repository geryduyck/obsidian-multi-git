import type { MergeContinuation } from '../conflicts/mergeContext';
import type { RepoStore } from '../repo/RepoStore';
import { countChangedFiles, hasChanges } from '../repo/status';
import type { RepoStatus } from '../repo/types';
import { gitErrorKind } from './errorKind';
import { detachedParkKey, type ParkedChangesService, type RestoreResult } from './ParkedChangesService';
import type { GuardChoice, GuardRequest } from './SwitchFlow';
import type { SyncService } from './SyncService';

/** The two things the flow needs from the user interface (the same dirty guard as a branch switch, functional plan 8). */
export interface PullUi {
  /** Asks what to do with the uncommitted changes that stand in the way. */
  guard(request: GuardRequest): Promise<GuardChoice>;
  /** "Commit first": stage the changes, bring the commit box into view and wait for the commit. Resolves true once a commit was made. */
  commitFirst(repoId: string, request: GuardRequest): Promise<boolean>;
}

/**
 * How a pull ended:
 *
 *   upToDate / updated  done. `parkedFrom` names the branch whose changes were parked on the way, and `restore`
 *                       says what happened to them afterwards (null when nothing was parked).
 *   conflict            the merge needs the user's decision. Parked changes stay parked until the merge is done: the store is
 *                       told, so finishing the merge brings them back (and cancelling it does too).
 *   cancelled           the user stopped git while it waited for the remote. Parked changes were put back.
 *   declined            the user chose Cancel in the dialog about uncommitted changes. Nothing happened.
 */
export type PullOutcome =
  | { status: 'upToDate' | 'updated' | 'cancelled'; parkedFrom: string | null; restore: RestoreResult | null }
  | { status: 'conflict'; files: string[]; alreadyPending: boolean; parkedFrom: string | null }
  | { status: 'declined' };

export interface PullFlowOptions {
  store: RepoStore;
  sync: Pick<SyncService, 'pull'>;
  parked: Pick<ParkedChangesService, 'park' | 'restore'>;
  getRemoteName: () => string;
}

/** How often the guard may come back after "Commit first" left something uncommitted. */
const MAX_GUARD_ROUNDS = 5;

/**
 * Pulling when uncommitted changes may stand in the way (functional plan 8): pull, and if git refuses because local
 * changes would be overwritten, ask what to do (commit first, park the changes and pull, cancel). "Park changes and
 * pull" parks the changes of the current branch, pulls, and brings the parked changes of the same branch back. The
 * user interface is a pair of callbacks, so the flow can be tested without it.
 */
export class PullFlow {
  constructor(private readonly options: PullFlowOptions) {}

  async run(repoId: string, ui: PullUi): Promise<PullOutcome> {
    const { store, sync, parked } = this.options;
    let parkedFrom: string | null = null;

    for (let round = 0; ; round++) {
      let result: Awaited<ReturnType<typeof sync.pull>>;
      try {
        result = await sync.pull(repoId);
      } catch (error) {
        const refusedByChanges = gitErrorKind(error) === 'dirtyTree' && parkedFrom === null && round < MAX_GUARD_ROUNDS;
        const status = refusedByChanges ? await store.refreshStatus(repoId) : null;
        if (!status || !hasChanges(status)) {
          await this.putBack(repoId, parkedFrom);
          throw error;
        }

        const request: GuardRequest = { repoId, from: status.branch.head, to: this.options.getRemoteName(), changeCount: countChangedFiles(status) };
        const choice = await ui.guard(request);
        if (choice === 'cancel') return { status: 'declined' };
        if (choice === 'park') {
          parkedFrom = this.parkKey(status);
          await parked.park(repoId, parkedFrom);
        } else if (!(await ui.commitFirst(repoId, request))) {
          return { status: 'declined' };
        }
        continue;
      }

      // A merge in progress keeps the working tree as it is: the parked changes come back after the merge is done.
      if (result.status === 'conflict') {
        if (!result.alreadyPending) this.announceConflict(repoId, parkedFrom);
        return { ...result, parkedFrom };
      }
      const restore = parkedFrom === null ? null : await parked.restore(repoId, parkedFrom);
      return { status: result.status, parkedFrom, restore };
    }
  }

  /**
   * Tells the store that the pull stopped on conflicts: where they come from, what the sides are called, and what happens
   * when the user finishes or cancels the merge. Parked changes of this pull come back then, so the user's own work is
   * where they left it (a conflict while bringing them back starts the restore flow).
   */
  private announceConflict(repoId: string, parkedFrom: string | null): void {
    const { store, parked, getRemoteName } = this.options;
    const status = store.getState(repoId)?.status;
    const branch = status?.branch.head ?? null;
    const upstream = status?.branch.upstream ?? (branch === null ? null : `${getRemoteName()}/${branch}`);
    const bringBack: MergeContinuation | undefined =
      parkedFrom === null ? undefined : async (id) => ({ restore: { branch: parkedFrom, result: await parked.restore(id, parkedFrom) } });
    store.setMergeContext(repoId, { context: 'pull', mineLabel: branch, theirsLabel: upstream, onFinished: bringBack, onCancelled: bringBack });
  }

  /** Puts parked changes back after a pull that failed, so the user does not find the working tree emptied. */
  private async putBack(repoId: string, parkedFrom: string | null): Promise<void> {
    if (parkedFrom === null) return;
    await this.options.parked.restore(repoId, parkedFrom).catch(() => undefined);
  }

  /** The name the parked changes of the current state are filed under. */
  private parkKey(status: RepoStatus): string {
    const { head, oid } = status.branch;
    return head ?? detachedParkKey(oid ? oid.slice(0, 7) : 'unknown');
  }
}
