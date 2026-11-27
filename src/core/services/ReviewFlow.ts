import type { RepoStore } from '../repo/RepoStore';
import { waitsForDecisions } from '../repo/status';
import type { MergeDefaults, MergeFlow, MergeOutcome, MergeUi } from './MergeFlow';
import type { MergeSource } from './MergeService';
import type { ReviewService } from './ReviewService';
import type { SyncService } from './SyncService';

/**
 * How approving a review went:
 *
 *   merge      the work was approved on the shared copy and the merge flow ran: `merge` says how that ended. When it did not end
 *              in a merge (the user closed the dialog, the conflicts were cancelled) the approval note simply stays on the branch
 *   blocked    nothing was done: `waiting` (a merge or a conflict waits for the user), `noRemote`, `gone` (the branch is not on
 *              the shared copy any more), `alreadyMerged` (its work is part of main already)
 *   cancelled  the user stopped the fetch
 */
export type ApproveOutcome =
  | { status: 'merge'; merge: MergeOutcome; /** True when this approval added the note; false when the branch was approved before. */ noteWritten: boolean }
  | { status: 'blocked'; reason: 'waiting' | 'noRemote' | 'gone' | 'alreadyMerged' }
  | { status: 'cancelled' };

export interface ReviewFlowOptions {
  store: RepoStore;
  reviews: Pick<ReviewService, 'list' | 'markApproved' | 'existsOnRemote'>;
  sync: Pick<SyncService, 'fetch'>;
  merge: Pick<MergeFlow, 'start'>;
  getRemoteName: () => string;
}

/**
 * Approving a review (functional plan 11.2): look at the shared copy again (the preview and "pull main first" rely on the last
 * fetch), write an "approved" note on the branch, look again so the note is part of what is merged, and merge the branch from the
 * shared copy into main with the usual merge flow, pushing main afterwards. For a squash the branch never looks merged, so
 * "delete the branch" starts ticked when the user picks a squash.
 */
export class ReviewFlow {
  constructor(private readonly options: ReviewFlowOptions) {}

  async approve(repoId: string, branch: string, ui: (source: MergeSource) => MergeUi): Promise<ApproveOutcome> {
    const { store, reviews, sync } = this.options;
    const remote = this.options.getRemoteName();

    const status = await store.refreshStatus(repoId);
    await store.refreshRemotes(repoId);
    const state = store.getState(repoId);
    if (state?.remotes != null && !state.remotes.includes(remote)) return { status: 'blocked', reason: 'noRemote' };
    if (status && waitsForDecisions(status, state)) return { status: 'blocked', reason: 'waiting' };

    if ((await sync.fetch(repoId)).status === 'cancelled') return { status: 'cancelled' };

    const list = await reviews.list(repoId);
    if (list.status !== 'ok') return { status: 'blocked', reason: 'noRemote' };
    const entry = list.branches.find((candidate) => candidate.name === branch);
    if (!entry) return { status: 'blocked', reason: (await reviews.existsOnRemote(repoId, branch)) ? 'alreadyMerged' : 'gone' };

    // A branch that was approved before (the merge was not finished) keeps its note: a second one would say the same.
    let noteWritten = false;
    if (entry.status !== 'approved') {
      const note = await reviews.markApproved(repoId, branch);
      if (note.status === 'cancelled') return { status: 'cancelled' };
      noteWritten = true;
      // The note is part of the branch on the shared copy: look again, so what is merged is exactly what was approved.
      // A failure here is not the end: the push already updated the branch as this computer knows it.
      await sync.fetch(repoId).catch(() => undefined);
    }

    const source: MergeSource = { ref: `${remote}/${branch}`, label: branch, kind: 'remote' };
    const defaults: MergeDefaults = { push: true, deleteBranch: false, deleteRemoteBranch: false, deleteBranchWhenSquashing: true };
    const merge = await this.options.merge.start({ repoId, source, defaults, variant: 'approve' }, ui(source));
    return { status: 'merge', merge, noteWritten };
  }
}
