import type { App } from 'obsidian';

import type { RepoStore } from '../../core/repo/RepoStore';
import { gitErrorKind } from '../../core/services/errorKind';
import type { MergeOutcome, MergeUi } from '../../core/services/MergeFlow';
import type { MergeSource } from '../../core/services/MergeService';
import type { ApproveOutcome, ReviewFlow } from '../../core/services/ReviewFlow';
import type { RequestReviewOutcome, ReviewService } from '../../core/services/ReviewService';
import { SyncBlockedError } from '../../core/services/SyncService';
import { ReviewNoteModal } from '../modals/ReviewNoteModal';
import { describeReviewProblem } from '../reviewErrors';
import type { ReviewsApi } from '../sidebar/SidebarHost';
import { STRINGS } from '../strings';

const text = STRINGS.reviews.notices;

export interface ReviewActionsDeps {
  app: App;
  store: RepoStore;
  reviews: Pick<ReviewService, 'list' | 'details' | 'requestReview' | 'requestChanges'>;
  flow: Pick<ReviewFlow, 'approve'>;
  /** The merge dialogs and notices that an approval shares with "Merge into main". */
  merge: { createUi(source: MergeSource): MergeUi; report(repoId: string, outcome: MergeOutcome): void };
  getRemoteName: () => string;
  notify: (message: string) => void;
  /** Tells the user that a network action failed, in plain words with "Show details" (and "Pull" when someone else pushed first). */
  reportSyncError: (repoId: string, error: unknown, options?: { pushedBranch?: string }) => void;
}

function firstLine(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  return message.split('\n', 1)[0]?.trim() ?? '';
}

/**
 * Reviews as the user meets them (functional plan 11): the dialogs for a request and for feedback, the approval with its merge
 * dialog, and the notices that say what happened. The git work is the ReviewService and the ReviewFlow. The sidebar (Reviews tab,
 * branch menus) and the "Request review" command call this one class. A second action on the same branch is not started while
 * the first one runs.
 */
export class ReviewActions implements ReviewsApi {
  private readonly running = new Set<string>();

  constructor(private readonly deps: ReviewActionsDeps) {}

  list(repoId: string): ReturnType<ReviewsApi['list']> {
    return this.deps.reviews.list(repoId);
  }

  details(repoId: string, branch: string): ReturnType<ReviewsApi['details']> {
    return this.deps.reviews.details(repoId, branch);
  }

  /** The command: shares the branch you are on. Explains when there is nothing to share (you are on main, or on no branch). */
  async requestCurrentBranchReview(): Promise<void> {
    const { store, notify } = this.deps;
    const id = store.selectedRepoId;
    if (id === null) {
      notify(text.noRepository);
      return;
    }
    await Promise.all([store.refreshStatus(id), store.refreshBranches(id)]);
    const state = store.getState(id);
    const head = state?.status?.branch.head ?? null;
    if (head === null) {
      notify(STRINGS.sync.errors.detached);
      return;
    }
    if (head === state?.defaultBranch) {
      notify(text.onMain(head));
      return;
    }
    await this.requestReview(id, head);
  }

  async requestReview(repoId: string, branch: string): Promise<void> {
    const { app, reviews } = this.deps;
    const remote = this.deps.getRemoteName();
    await this.once(repoId, branch, async () => {
      const description = await new ReviewNoteModal(app, { mode: 'request', branch, remote }).prompt();
      if (description === null) return;
      try {
        this.reportRequest(repoId, branch, await reviews.requestReview(repoId, branch, description));
      } catch (error) {
        this.reportFailure(repoId, branch, error, text.requestFailed);
      }
    });
  }

  async requestChanges(repoId: string, branch: string): Promise<void> {
    const { app, reviews, notify } = this.deps;
    await this.once(repoId, branch, async () => {
      const feedback = await new ReviewNoteModal(app, { mode: 'changes', branch, remote: this.deps.getRemoteName() }).prompt();
      if (feedback === null) return;
      try {
        const outcome = await reviews.requestChanges(repoId, branch, feedback);
        if (outcome.status === 'cancelled') notify(text.cancelled);
        else notify(outcome.retried ? text.changesRequestedAgain(branch) : text.changesRequested(branch));
      } catch (error) {
        this.reportFailure(repoId, branch, error, text.changesFailed);
      }
    });
  }

  async approve(repoId: string, branch: string): Promise<void> {
    const { flow, merge } = this.deps;
    await this.once(repoId, branch, async () => {
      try {
        const outcome = await flow.approve(repoId, branch, (source) => merge.createUi(source));
        this.reportApproval(repoId, branch, outcome);
      } catch (error) {
        this.reportFailure(repoId, branch, error, text.approveFailed);
      }
    });
  }

  // -- notices ---------------------------------------------------------------------------------

  private reportRequest(repoId: string, branch: string, outcome: RequestReviewOutcome): void {
    const { notify, store } = this.deps;
    switch (outcome.status) {
      case 'requested':
        notify(outcome.noteAdded ? text.requestedWithNote(outcome.branch, outcome.remote) : text.requested(outcome.branch, outcome.remote));
        return;
      case 'cancelled':
        notify(text.cancelled);
        return;
      case 'blocked':
        notify(this.describeBlocked(outcome, branch, store.getState(repoId)?.defaultBranch ?? 'main'));
        return;
    }
  }

  private describeBlocked(outcome: Extract<RequestReviewOutcome, { status: 'blocked' }>, branch: string, main: string): string {
    switch (outcome.reason) {
      case 'isMain':
        return text.isMain(outcome.main ?? main);
      case 'missing':
        return text.missing(branch);
      case 'nothingToReview':
        return text.nothingToReview(branch, outcome.main ?? main);
      case 'noRemote':
        return text.noRemote;
    }
  }

  private reportApproval(repoId: string, branch: string, outcome: ApproveOutcome): void {
    const { notify, merge } = this.deps;
    switch (outcome.status) {
      case 'cancelled':
        notify(text.cancelled);
        return;
      case 'blocked':
        notify(this.describeApproveBlocked(repoId, branch, outcome.reason));
        return;
      case 'merge':
        // The merge notices are the ones of "Merge into main"; a merge that did not happen says that the note stays.
        merge.report(repoId, outcome.merge);
        return;
    }
  }

  private describeApproveBlocked(repoId: string, branch: string, reason: Extract<ApproveOutcome, { status: 'blocked' }>['reason']): string {
    const main = this.deps.store.getState(repoId)?.defaultBranch ?? 'main';
    switch (reason) {
      case 'waiting':
        return text.approveWaiting;
      case 'noRemote':
        return text.noRemote;
      case 'gone':
        return text.approveGone(branch);
      case 'alreadyMerged':
        return text.approveMerged(branch, main);
    }
  }

  /** A problem only reviews have gets its own sentence; a failed network action is told as a failed push is; the rest as a first line. */
  private reportFailure(repoId: string, branch: string, error: unknown, wrap: (detail: string) => string): void {
    const problem = describeReviewProblem(error);
    if (problem !== null) {
      this.deps.notify(problem);
    } else if (gitErrorKind(error) !== null || error instanceof SyncBlockedError) {
      // The push that failed was about this branch: "Pull" would bring in the current branch, which may be another one.
      this.deps.reportSyncError(repoId, error, { pushedBranch: branch });
    } else {
      this.deps.notify(wrap(firstLine(error)));
    }
  }

  private async once(repoId: string, branch: string, work: () => Promise<void>): Promise<void> {
    const key = `${repoId}\n${branch}`;
    if (this.running.has(key)) {
      this.deps.notify(text.busy);
      return;
    }
    this.running.add(key);
    try {
      await work();
    } finally {
      this.running.delete(key);
    }
  }
}
