import type { App } from 'obsidian';

import type { RepoStore } from '../../core/repo/RepoStore';
import { gitErrorKind } from '../../core/services/errorKind';
import type { MergeDefaults, MergeFlow, MergeOutcome, MergeUi, MergeVariant } from '../../core/services/MergeFlow';
import { type MergeSource, MissingBranchError } from '../../core/services/MergeService';
import type { RestoreResult } from '../../core/services/ParkedChangesService';
import { describeBranchError, describeIdentityProblem, describeRestoreFailure, olderParkedNotice } from '../branchErrors';
import type { ConfirmOptions, ConfirmResult } from '../modals/ConfirmModal';
import { MergeModal } from '../modals/MergeModal';
import { SwitchGuardModal } from '../modals/SwitchGuardModal';
import type { MergeApi } from '../sidebar/SidebarHost';
import { STRINGS } from '../strings';
import { describeSyncError } from '../syncErrors';
import { commitFirst, type CommitFirstDeps } from './BranchActions';

const text = STRINGS.merge.notices;

/** What the dialog starts with: push main, keep the branch. */
export const DEFAULT_MERGE_DEFAULTS: MergeDefaults = { push: true, deleteBranch: false, deleteRemoteBranch: false };

export interface MergeActionsDeps extends CommitFirstDeps {
  app: App;
  store: RepoStore;
  flow: Pick<MergeFlow, 'start'>;
  getRemoteName: () => string;
  notify: (message: string) => void;
  confirm: (options: ConfirmOptions) => Promise<ConfirmResult>;
  /** Tells the user that sending main failed, in the words and with the buttons ("Pull") of a failed push. */
  reportSyncError: (repoId: string, error: unknown) => void;
}

function firstLine(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  return message.split('\n', 1)[0]?.trim() ?? '';
}

/**
 * Merging a branch into main as the user meets it (functional plan 9): the dialog, the question about uncommitted changes, the
 * question "pull main first?", and the notices that say what happened. The steps themselves are the MergeFlow. The branch row menu,
 * the branch chip and the command call this one class; a review that is approved calls `mergeSource` with a branch from the remote.
 */
export class MergeActions implements MergeApi {
  constructor(private readonly deps: MergeActionsDeps) {}

  async mergeIntoMain(repoId: string, branch: string): Promise<void> {
    await this.mergeSource(repoId, { ref: branch, label: branch, kind: 'local' });
  }

  /** The command: merges the branch you are on. Explains when there is nothing to merge (you are on main, or on no branch). */
  async mergeCurrentIntoMain(): Promise<void> {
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
    await this.mergeIntoMain(id, head);
  }

  /** Runs the whole flow for any branch (a local one, or one from the remote) and tells the user how it ended. */
  async mergeSource(repoId: string, source: MergeSource, defaults: MergeDefaults = DEFAULT_MERGE_DEFAULTS, variant?: MergeVariant): Promise<MergeOutcome | null> {
    try {
      const outcome = await this.deps.flow.start({ repoId, source, defaults, ...(variant === undefined ? {} : { variant }) }, this.createUi(source));
      this.report(repoId, outcome);
      return outcome;
    } catch (error) {
      this.deps.notify(text.failed(describeBranchError(error)));
      return null;
    }
  }

  // -- notices ---------------------------------------------------------------------------------

  /** Says how a merge ended. Also called when the merge went on after the conflicts were settled (it then ended in the conflict banner). */
  report(repoId: string, outcome: MergeOutcome): void {
    const { notify } = this.deps;
    switch (outcome.status) {
      case 'merged':
        this.reportMerged(repoId, outcome);
        return;
      case 'upToDate':
        notify(text.upToDate(outcome.source.label, outcome.main));
        this.reportEnding(outcome);
        return;
      case 'conflict':
        notify(outcome.stage === 'pull' ? text.conflictPull(outcome.main) : text.conflict(outcome.source.label, outcome.main));
        this.reportParkedElsewhere(outcome.parkedFrom);
        return;
      case 'cancelled':
        if (outcome.stage === 'pull') notify(text.cancelledAtPull(outcome.main));
        else if (outcome.stage === 'conflict') notify(text.cancelledConflict(outcome.source.label, outcome.main));
        if (outcome.stage !== 'dialog' && outcome.stage !== 'guard') this.reportEnding(outcome);
        this.reportApprovalStays(outcome);
        return;
      case 'blocked':
        notify(this.describeBlocked(outcome));
        return;
      case 'failed':
        this.reportFailed(outcome);
        this.reportApprovalStays(outcome);
        return;
    }
  }

  /** A branch from the remote is only merged when a review is approved: the note "approved" was written first, and it stays. */
  private reportApprovalStays(outcome: { source: MergeSource }): void {
    if (outcome.source.kind === 'remote') this.deps.notify(text.approvedStays(outcome.source.label));
  }

  private reportMerged(repoId: string, outcome: Extract<MergeOutcome, { status: 'merged' }>): void {
    const { notify } = this.deps;
    const { source, main } = outcome;
    const remote = this.deps.getRemoteName();

    const notPushed = outcome.push.status === 'failed' || outcome.push.status === 'cancelled';
    notify(notPushed ? text.mergedNotPushed(source.label, main) : text.merged(source.label, main));
    if (outcome.push.status === 'pushed') notify(text.pushedMain(main, remote));
    else if (outcome.push.status === 'cancelled') notify(text.pushCancelled);
    else if (outcome.push.status === 'failed') this.deps.reportSyncError(repoId, outcome.push.error);

    const removal = outcome.branchDelete;
    if (removal.status === 'deleted') {
      if (removal.where === 'remote') notify(text.deletedRemote(source.label, remote));
      else if (removal.remoteDeleted) notify(text.deletedBoth(source.label, remote));
      else if (removal.remoteKept === 'newerWork') notify(text.keptNewer(source.label, remote, true));
      else if (removal.remoteKept === 'unreadable') notify(text.keptUnreadable(source.label, remote, true));
      else if (removal.remoteError !== null) notify(text.deleteRemoteFailed(source.label, remote, removal.remoteError));
      else notify(text.deleted(source.label));
    } else if (removal.status === 'failed') {
      notify(text.deleteFailed(source.label, describeBranchError(removal.error)));
    } else if (removal.reason === 'pushNotDone') {
      notify(text.deleteKept(source.label));
    } else if (removal.reason === 'parkedHere') {
      notify(text.deleteKeptParked(source.label));
    } else if (removal.reason === 'newerWork') {
      notify(text.keptNewer(source.label, remote, false));
    } else if (removal.reason === 'unreadable') {
      notify(text.keptUnreadable(source.label, remote, false));
    }
    this.reportEnding(outcome);
  }

  private reportFailed(outcome: Extract<MergeOutcome, { status: 'failed' }>): void {
    const { notify } = this.deps;
    if (outcome.step === 'switch') {
      notify(text.failedSwitch(describeBranchError(outcome.error)));
      return;
    }
    if (outcome.step === 'pull') {
      notify(text.failedPull(outcome.main, describeSyncError(outcome.error, { remote: this.deps.getRemoteName() }).message));
    } else {
      const detail =
        describeIdentityProblem(outcome.error) ??
        (gitErrorKind(outcome.error) === 'dirtyTree' ? text.clashes : outcome.error instanceof MissingBranchError ? text.sourceMissing(outcome.source.label) : firstLine(outcome.error));
      notify(text.failedOnMain(outcome.main, detail));
    }
    this.reportEnding(outcome);
  }

  /** What is left to say after every ending: the changes of the branch that were parked, and the parked changes of main that came back. */
  private reportEnding(ending: { main: string; parkedFrom: string | null; restore: RestoreResult | null }): void {
    this.reportParkedElsewhere(ending.parkedFrom);
    const { notify } = this.deps;
    const notices = STRINGS.branches.notices;
    const { restore } = ending;
    if (restore === null) return;
    if (restore.status === 'restored') notify(notices.restored(ending.main));
    else if (restore.status === 'conflict') notify(notices.restoreConflict(ending.main));
    else if (restore.status === 'failed') notify(notices.restoreFailed(ending.main, describeRestoreFailure(restore)));
    const older = olderParkedNotice(ending.main, restore);
    if (older !== null) notify(older);
  }

  private reportParkedElsewhere(parkedFrom: string | null): void {
    if (parkedFrom !== null && !parkedFrom.startsWith('(')) this.deps.notify(text.parkedOther(parkedFrom));
  }

  private describeBlocked(outcome: Extract<MergeOutcome, { status: 'blocked' }>): string {
    switch (outcome.reason) {
      case 'busy':
        return text.busy;
      case 'waiting':
        return text.waiting;
      case 'noMain':
        return text.noMain;
      case 'sourceIsMain':
        return text.sourceIsMain(outcome.main ?? outcome.source.label);
      case 'sourceMissing':
        return text.sourceMissing(outcome.source.label);
    }
  }

  // -- the questions ---------------------------------------------------------------------------

  /** The questions of a merge as dialogs: the choices, the unfinished changes, "commit first" and "pull main first?". */
  createUi(source: MergeSource): MergeUi {
    const { app, confirm } = this.deps;
    const question = STRINGS.merge.pullFirst;
    return {
      choose: (request) => new MergeModal(app, request).prompt(),
      guard: (request) => new SwitchGuardModal(app, request, STRINGS.mergeGuard).prompt(),
      commitFirst: (repoId) => commitFirst(this.deps, repoId, source.label, 'merge'),
      askPullFirst: async (request) =>
        (
          await confirm({
            title: question.title(request.main),
            message: question.message(request.main, request.upstream, request.behind),
            confirmLabel: question.confirm,
            cancelLabel: question.skip,
          })
        ).confirmed,
    };
  }
}
