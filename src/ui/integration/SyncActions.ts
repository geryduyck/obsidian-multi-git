import type { App } from 'obsidian';

import type { RepoStore } from '../../core/repo/RepoStore';
import { hasRemote } from '../../core/repo/types';
import type { ChangesApi } from '../../core/services/ChangesService';
import type { RestoreResult } from '../../core/services/ParkedChangesService';
import type { PullFlow, PullOutcome, PullUi } from '../../core/services/PullFlow';
import type { SyncActivity, SyncService } from '../../core/services/SyncService';
import { describeRestoreFailure, olderParkedNotice } from '../branchErrors';
import { ErrorDetailsModal } from '../modals/ErrorDetailsModal';
import { SwitchGuardModal } from '../modals/SwitchGuardModal';
import type { SyncApi } from '../sidebar/SidebarHost';
import { STRINGS } from '../strings';
import { describeSyncError } from '../syncErrors';
import { commitFirst, type PendingSwitch } from './BranchActions';

const text = STRINGS.sync;

/** A button in a notice. */
export interface NoticeAction {
  label: string;
  onClick: () => void;
}

export interface SyncActionsDeps {
  app: App;
  store: RepoStore;
  sync: Pick<SyncService, 'fetch' | 'push' | 'cancel' | 'activity' | 'onActivityChange'>;
  pullFlow: Pick<PullFlow, 'run'>;
  pending: PendingSwitch;
  changes: Pick<ChangesApi, 'stageAll'>;
  getRemoteName: () => string;
  notify: (message: string) => void;
  /** Shows a notice with buttons (Show details, Pull). */
  notifyWithActions: (message: string, actions: NoticeAction[]) => void;
  /** Brings the Changes tab and its commit box into view and puts the cursor in the message field. */
  focusCommitBox: () => Promise<void>;
}

/**
 * Fetch, pull and push as the user meets them (functional plan 8): the button and command entry points, the dialog for
 * unfinished changes, and the notices that say what happened. Failures are told in plain language with a "Show details"
 * button that opens what git actually said. The git work itself is the SyncService and the PullFlow.
 */
export class SyncActions implements SyncApi {
  constructor(private readonly deps: SyncActionsDeps) {}

  cancel(repoId: string): void {
    this.deps.sync.cancel(repoId);
  }

  activity(repoId: string): SyncActivity | null {
    return this.deps.sync.activity(repoId);
  }

  onActivityChange(listener: () => void): () => void {
    return this.deps.sync.onActivityChange(() => {
      listener();
    });
  }

  async fetch(repoId?: string): Promise<void> {
    const id = await this.start(repoId);
    if (id === null) return;
    try {
      const result = await this.deps.sync.fetch(id);
      if (result.status === 'cancelled') {
        this.deps.notify(text.notices.cancelled.fetch);
        return;
      }
      const remote = this.deps.getRemoteName();
      const behind = this.deps.store.getState(id)?.status?.branch.behind ?? 0;
      this.deps.notify(behind > 0 ? text.notices.fetchedNews(remote, behind) : text.notices.fetched(remote));
    } catch (error) {
      this.reportError(id, error);
    }
  }

  async pull(repoId?: string): Promise<void> {
    const id = await this.start(repoId);
    if (id === null) return;
    try {
      this.report(id, await this.deps.pullFlow.run(id, this.pullUi()));
    } catch (error) {
      this.reportError(id, error);
    }
  }

  async push(repoId?: string): Promise<void> {
    const id = await this.start(repoId);
    if (id === null) return;
    try {
      const result = await this.deps.sync.push(id);
      if (result.status === 'cancelled') {
        this.deps.notify(text.notices.cancelled.push);
      } else if (result.ahead === 0 && !result.setUpstream) {
        this.deps.notify(text.notices.nothingToPush);
      } else {
        this.deps.notify(
          result.setUpstream ? text.notices.pushedFirst(result.branch, result.remote) : text.notices.pushed(result.branch, result.remote),
        );
      }
    } catch (error) {
      this.reportError(id, error);
    }
  }

  // -- internals -------------------------------------------------------------------------------

  /**
   * The repository to work on, or null (with a notice) when there is none or it has no remote. A running action is
   * not started twice. The remotes are read again first: a command may run before the sidebar ever looked.
   */
  private async start(repoId?: string): Promise<string | null> {
    const { store, notify } = this.deps;
    const id = repoId ?? store.selectedRepoId;
    if (id === null) {
      notify(text.notices.noRepository);
      return null;
    }
    await store.refreshRemotes(id);
    const state = store.getState(id);
    if (state && hasRemote(state, this.deps.getRemoteName()) === false) {
      notify(text.notices.noRemote);
      return null;
    }
    if (this.deps.sync.activity(id) !== null) return null;
    return id;
  }

  private pullUi(): PullUi {
    const { app } = this.deps;
    return {
      guard: (request) => new SwitchGuardModal(app, request, STRINGS.pullGuard).prompt(),
      commitFirst: (repoId, request) => commitFirst(this.deps, repoId, request.to, 'pull'),
    };
  }

  private report(repoId: string, outcome: PullOutcome): void {
    const { notify } = this.deps;
    const branch = this.deps.store.getState(repoId)?.status?.branch.head ?? '';
    switch (outcome.status) {
      case 'declined':
        return;
      case 'cancelled':
        notify(text.notices.cancelled.pull);
        return;
      case 'conflict':
        if (outcome.alreadyPending) notify(text.notices.mergePending);
        else notify(outcome.parkedFrom === null ? text.notices.conflict : text.notices.conflictParked(outcome.parkedFrom));
        return;
      case 'upToDate':
        notify(text.notices.upToDate);
        return;
      case 'updated':
        if (outcome.restore?.status === 'restored') notify(text.notices.pulledAndRestored(branch));
        else notify(text.notices.pulled(branch));
        if (outcome.restore !== null) this.reportRestore(outcome.parkedFrom ?? branch, outcome.restore);
        return;
    }
  }

  /** What happened to the parked changes that came back after the pull (the notices of the branch switch say the same). */
  private reportRestore(branch: string, restore: RestoreResult): void {
    const { notify } = this.deps;
    const notices = STRINGS.branches.notices;
    if (restore.status === 'conflict') notify(notices.restoreConflict(branch));
    else if (restore.status === 'failed') notify(notices.restoreFailed(branch, describeRestoreFailure(restore)));
    const older = olderParkedNotice(branch, restore);
    if (older !== null) notify(older);
  }

  /**
   * Tells the user that a network action failed, in plain language, with "Pull" when someone else pushed first and "Show details".
   * `pushedBranch` names the branch a rejected push was about when it may not be the one you are on (a review branch): Pull works on
   * the current branch, so it is only offered when that is the branch that was pushed.
   */
  reportError(repoId: string, error: unknown, options: { pushedBranch?: string } = {}): void {
    const { app, notifyWithActions } = this.deps;
    const description = describeSyncError(error, { remote: this.deps.getRemoteName() });
    const actions: NoticeAction[] = [];
    const current = this.deps.store.getState(repoId)?.status?.branch.head ?? null;
    const pullFits = options.pushedBranch === undefined || options.pushedBranch === current;
    if (description.nonFastForward && pullFits) {
      actions.push({
        label: text.pullAction,
        onClick: () => {
          void this.pull(repoId);
        },
      });
    }
    const { details } = description;
    if (details !== null) {
      actions.push({
        label: text.showDetails,
        onClick: () => {
          new ErrorDetailsModal(app, details).open();
        },
      });
    }
    // A push that was rejected because someone else pushed first has an obvious next step: the Pull button.
    if (actions.length > 0) notifyWithActions(description.message, actions);
    else this.deps.notify(description.message);
  }
}
