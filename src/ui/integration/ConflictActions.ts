import type { RepoStore } from '../../core/repo/RepoStore';
import {
  type CancelResult,
  type ConflictFileInfo,
  type ConflictService,
  ConflictsRemainError,
  EditedAfterResolvingError,
  type FinishResult,
  NothingWaitingError,
  OutsideOperationError,
} from '../../core/services/ConflictService';
import type { MergeOutcome } from '../../core/services/MergeFlow';
import { describeIdentityProblem, describeRestoreFailure, olderParkedNotice } from '../branchErrors';
import { describeMerge } from '../conflicts/mergeLabels';
import type { ConfirmOptions, ConfirmResult } from '../modals/ConfirmModal';
import type { ConflictsApi } from '../sidebar/SidebarHost';
import { STRINGS } from '../strings';

const text = STRINGS.conflicts;

export interface ConflictActionsDeps {
  store: RepoStore;
  conflicts: Pick<ConflictService, 'list' | 'resolveWhole' | 'defaultMessage' | 'finish' | 'cancel' | 'editedAfterResolving'>;
  notify: (message: string) => void;
  confirm: (options: ConfirmOptions) => Promise<ConfirmResult>;
  /** Opens the resolver for one file in the main area. */
  openResolver: (repoId: string, path: string) => void;
  /** Tells the user how a "merge into main" ended, when it went on (or was cancelled) after the conflicts. */
  reportMerge?: (repoId: string, outcome: MergeOutcome) => void;
}

function firstLine(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  return message.split('\n', 1)[0]?.trim() ?? '';
}

/**
 * What the user can do about a conflict, with its dialogs and notices (functional plan 10): settle a file with one version,
 * open the resolver, finish the merge, or cancel it after a confirmation. The git work is the ConflictService.
 */
export class ConflictActions implements ConflictsApi {
  constructor(private readonly deps: ConflictActionsDeps) {}

  list(repoId: string): Promise<ConflictFileInfo[]> {
    return this.deps.conflicts.list(repoId);
  }

  open(repoId: string, path: string): void {
    this.deps.openResolver(repoId, path);
  }

  keepMine(repoId: string, path: string): Promise<boolean> {
    return this.settle(repoId, path, 'mine');
  }

  useTheirs(repoId: string, path: string): Promise<boolean> {
    return this.settle(repoId, path, 'theirs');
  }

  defaultMessage(repoId: string): Promise<string> {
    return this.deps.conflicts.defaultMessage(repoId);
  }

  async finish(repoId: string, message: string): Promise<boolean> {
    try {
      this.reportFinish(repoId, await this.deps.conflicts.finish(repoId, { message }));
      return true;
    } catch (error) {
      this.deps.notify(text.notices.finishFailed(this.describe(error)));
      return false;
    }
  }

  async cancel(repoId: string): Promise<boolean> {
    const { store, conflicts, notify, confirm } = this.deps;
    const state = store.getMergeState(repoId);
    const labels = describeMerge(state, store.getState(repoId)?.status?.branch.head ?? null);
    const question = labels.cancelConfirm(state?.restoresParked ?? state?.onCancelled !== undefined);
    // Settled files that were edited again: git cannot take a merge or a restore back until those edits are undone, so the user is told before it happens.
    const edited = await conflicts.editedAfterResolving(repoId).catch(() => []);
    const answer = await confirm({
      title: question.title,
      message: edited.length > 0 ? question.message + text.cancelConfirm.edited(edited) : question.message,
      items: state?.files,
      confirmLabel: question.confirmLabel,
      cancelLabel: question.cancelLabel,
      destructive: true,
    });
    if (!answer.confirmed) return false;

    try {
      this.reportCancel(repoId, await conflicts.cancel(repoId, { discardEdits: edited.length > 0 }));
      return true;
    } catch (error) {
      notify(text.notices.cancelFailed(this.describe(error)));
      return false;
    }
  }

  // -- internals -------------------------------------------------------------------------------

  private async settle(repoId: string, path: string, side: 'mine' | 'theirs'): Promise<boolean> {
    try {
      await this.deps.conflicts.resolveWhole(repoId, path, side);
      return true;
    } catch (error) {
      this.deps.notify(text.notices.resolveFailed(this.describe(error)));
      return false;
    }
  }

  private describe(error: unknown): string {
    if (error instanceof ConflictsRemainError) return text.notices.conflictsRemain;
    if (error instanceof NothingWaitingError) return text.notices.notWaiting;
    if (error instanceof OutsideOperationError) return text.notices.outside;
    if (error instanceof EditedAfterResolvingError) return text.notices.editedAfterResolving(error.files);
    return describeIdentityProblem(error) ?? firstLine(error);
  }

  /** What happened when a merge was finished, including the parked changes that came back afterwards. */
  private reportFinish(repoId: string, result: FinishResult): void {
    const { notify } = this.deps;
    if (result.kind === 'parkedRestore') {
      notify(result.stashKept ? text.notices.restoreFinishedKept(result.branch) : text.notices.restoreFinished(result.branch));
      return;
    }
    // A merge into main goes on by itself (push, delete): its own report says how it ended.
    if (result.followUp?.merge && this.deps.reportMerge) {
      this.deps.reportMerge(repoId, result.followUp.merge);
      return;
    }
    if (result.followUpError !== null) {
      notify(text.notices.finishedFollowUpFailed(result.followUpError));
      return;
    }
    const restore = result.followUp?.restore;
    if (restore?.result.status === 'restored') notify(text.notices.finishedRestored(restore.branch));
    else if (restore?.result.status === 'conflict') notify(text.notices.finishedRestoreConflict(restore.branch));
    else if (restore?.result.status === 'failed') notify(text.notices.finishedRestoreFailed(restore.branch, describeRestoreFailure(restore.result)));
    else notify(text.notices.finished(result.sha));
    const older = olderParkedNotice(restore?.branch ?? '', restore?.result);
    if (older !== null) notify(older);
  }

  private reportCancel(repoId: string, result: CancelResult): void {
    const { notify } = this.deps;
    if (result.kind === 'parkedRestore') {
      notify(result.removed.length > 0 ? text.notices.cancelledRestoreLeft(result.branch, result.removed.length) : text.notices.cancelledRestore(result.branch));
      return;
    }
    if (result.followUp?.merge && this.deps.reportMerge) {
      this.deps.reportMerge(repoId, result.followUp.merge);
      return;
    }
    const restore = result.followUp?.restore;
    if (result.followUpError !== null) notify(text.notices.cancelledFollowUpFailed(result.followUpError));
    else if (restore?.result.status === 'restored') notify(text.notices.cancelledRestored(restore.branch));
    else if (restore?.result.status === 'conflict') notify(text.notices.cancelledRestoreConflict(restore.branch));
    else if (restore?.result.status === 'failed') notify(STRINGS.branches.notices.restoreFailed(restore.branch, describeRestoreFailure(restore.result)));
    else notify(text.notices.cancelled);
    const older = olderParkedNotice(restore?.branch ?? '', restore?.result);
    if (older !== null) notify(older);
  }
}
