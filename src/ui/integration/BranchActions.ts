import type { App } from 'obsidian';

import type { RepoStore } from '../../core/repo/RepoStore';
import { countChangedFiles, headKey } from '../../core/repo/status';
import type { RemoteBranch } from '../../core/repo/types';
import type { BranchColourService } from '../../core/services/BranchColourService';
import type { BranchService } from '../../core/services/BranchService';
import type { ChangesApi } from '../../core/services/ChangesService';
import type { RestoreResult } from '../../core/services/ParkedChangesService';
import type { SwitchFlow, SwitchOutcome, SwitchTarget, SwitchUi } from '../../core/services/SwitchFlow';
import { describeBranchError, describeRestoreFailure, olderParkedNotice } from '../branchErrors';
import { BranchColourModal } from '../modals/BranchColourModal';
import type { ConfirmOptions, ConfirmResult } from '../modals/ConfirmModal';
import { CreateBranchModal } from '../modals/CreateBranchModal';
import { RenameBranchModal } from '../modals/RenameBranchModal';
import { SwitchGuardModal } from '../modals/SwitchGuardModal';
import type { BranchActionsApi, CreateBranchOptions, PendingKind, PendingSwitchApi } from '../sidebar/SidebarHost';
import { STRINGS } from '../strings';

const text = STRINGS.branches;

interface Pending {
  target: string;
  kind: PendingKind;
  startKey: string | null;
  resolve: (committed: boolean) => void;
}

/**
 * The switch (or pull) that waits for a commit ("Commit first", functional plan 7.3 and 8). It watches the
 * repository: once HEAD moves (a commit, also one made in a terminal) the waiting action continues; `cancel` gives it up.
 */
export class PendingSwitch implements PendingSwitchApi {
  private readonly waiting = new Map<string, Pending>();
  private readonly listeners = new Set<() => void>();
  private readonly stop: () => void;

  constructor(private readonly store: RepoStore) {
    this.stop = store.on('statusChanged', (repoId) => {
      this.check(repoId);
    });
  }

  get(repoId: string): { target: string; kind: PendingKind } | null {
    const pending = this.waiting.get(repoId);
    return pending ? { target: pending.target, kind: pending.kind } : null;
  }

  cancel(repoId: string): void {
    this.finish(repoId, false);
  }

  onChange(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  /** Starts waiting. Resolves true once HEAD moved, false when the wait was cancelled. An action that waited before is cancelled. */
  begin(repoId: string, target: string, kind: PendingKind = 'switch'): Promise<boolean> {
    this.finish(repoId, false);
    const status = this.store.getState(repoId)?.status ?? null;
    return new Promise<boolean>((resolve) => {
      this.waiting.set(repoId, { target, kind, startKey: status ? headKey(status.branch) : null, resolve });
      this.notify();
    });
  }

  destroy(): void {
    this.stop();
    for (const repoId of [...this.waiting.keys()]) this.finish(repoId, false);
    this.listeners.clear();
  }

  private check(repoId: string): void {
    const pending = this.waiting.get(repoId);
    const status = this.store.getState(repoId)?.status;
    if (!pending || !status) return;
    if (pending.startKey !== null && headKey(status.branch) !== pending.startKey) this.finish(repoId, true);
  }

  private finish(repoId: string, committed: boolean): void {
    const pending = this.waiting.get(repoId);
    if (!pending) return;
    this.waiting.delete(repoId);
    pending.resolve(committed);
    this.notify();
  }

  private notify(): void {
    for (const listener of [...this.listeners]) listener();
  }
}

/** What "Commit first" needs: stage everything, bring the commit box into view, and wait for the commit. */
export interface CommitFirstDeps {
  changes: Pick<ChangesApi, 'stageAll'>;
  pending: Pick<PendingSwitch, 'begin'>;
  /** Brings the Changes tab and its commit box into view and puts the cursor in the message field. */
  focusCommitBox: () => Promise<void>;
}

/**
 * "Commit first" of the dirty guard (a switch or a pull): stages everything so that the commit box can commit at
 * once, brings the box into view, and resolves true once a commit was made (false when the user gave up).
 */
export async function commitFirst(deps: CommitFirstDeps, repoId: string, target: string, kind: PendingKind): Promise<boolean> {
  await deps.changes.stageAll(repoId);
  const waiting = deps.pending.begin(repoId, target, kind);
  await deps.focusCommitBox();
  return waiting;
}

export interface BranchActionsDeps {
  app: App;
  store: RepoStore;
  branches: BranchService;
  switchFlow: SwitchFlow;
  colours: BranchColourService;
  pending: PendingSwitch;
  changes: Pick<ChangesApi, 'stageAll'>;
  getPalette: () => readonly string[];
  getRemoteName: () => string;
  notify: (message: string) => void;
  confirm: (options: ConfirmOptions) => Promise<ConfirmResult>;
  /** Brings the Changes tab and its commit box into view and puts the cursor in the message field. */
  focusCommitBox: () => Promise<void>;
}

/**
 * Everything the user can do with branches, with its dialogs and notices: switch (with the guard for
 * uncommitted changes), check out a remote branch, create, rename, recolour and delete. The sidebar, the
 * commands and the file explorer menu all call this one class.
 */
export class BranchActions implements BranchActionsApi {
  constructor(private readonly deps: BranchActionsDeps) {}

  async switchTo(repoId: string, branch: string): Promise<void> {
    await this.runSwitch(repoId, { type: 'local', name: branch });
  }

  async checkoutRemote(repoId: string, branch: RemoteBranch): Promise<void> {
    const { colours, store } = this.deps;
    // The local branch keeps the colour the remote branch showed.
    const colour = colours.colourOfRemote(repoId, `${branch.remote}/${branch.name}`);
    const exists = store.getState(repoId)?.branches?.local.some((local) => local.name === branch.name) === true;
    const done = await this.runSwitch(repoId, { type: 'remote', remote: branch.remote, name: branch.name });
    if (done && !exists && colour !== null) colours.setColour(repoId, branch.name, colour);
  }

  async createBranch(repoId?: string, options: CreateBranchOptions = {}): Promise<void> {
    const { app, store, branches, colours, notify } = this.deps;
    const id = repoId ?? store.selectedRepoId;
    if (id === null) {
      notify(text.notices.noRepository);
      return;
    }

    // The dialog needs the real state of the repository, not what was drawn a while ago.
    await Promise.all([store.refreshStatus(id), store.refreshBranches(id)]);
    const state = store.getState(id);
    const listing = state?.branches;
    const status = state?.status;
    if (!state || !listing || !status) return;
    if (status.branch.noCommits) {
      notify(STRINGS.panels.noCommits);
      return;
    }

    const { defaultBranch } = state;
    const current = status.branch.head;
    const localNames = listing.local.map((branch) => branch.name);
    const result = await new CreateBranchModal(app, {
      existing: localNames,
      defaultBranch: defaultBranch !== null && localNames.includes(defaultBranch) ? defaultBranch : null,
      currentBranch: current,
      detachedAt: status.branch.detached && status.branch.oid ? status.branch.oid.slice(0, 7) : null,
      otherBranches: localNames.filter((name) => name !== defaultBranch && name !== current),
      remoteBranches: listing.remote.filter((branch) => branch.remote === this.deps.getRemoteName()).map(({ remote, name }) => ({ remote, name })),
      ...(options.from ? { commit: options.from } : {}),
      changeCount: countChangedFiles(status),
      palette: this.deps.getPalette(),
      colour: colours.nextColour(id),
    }).prompt();
    if (!result) return;

    try {
      const created = await branches.create(id, result.name, result.start);
      if (result.colour !== null) colours.setColour(id, created.name, result.colour);
      notify(text.notices.created(created.name));
    } catch (error) {
      notify(text.notices.createFailed(describeBranchError(error)));
    }
  }

  async renameBranch(repoId: string, branch: string): Promise<void> {
    const { app, store, branches, notify } = this.deps;
    const local = store.getState(repoId)?.branches?.local ?? [];
    const target = local.find((entry) => entry.name === branch);
    const to = await new RenameBranchModal(app, {
      name: branch,
      existing: local.map((entry) => entry.name).filter((name) => name !== branch),
      hasUpstream: (target?.upstream ?? null) !== null,
    }).prompt();
    if (to === null || to === branch) return;

    try {
      await branches.rename(repoId, branch, to);
      notify(text.notices.renamed(branch, to, (target?.upstream ?? null) !== null));
    } catch (error) {
      notify(text.notices.renameFailed(describeBranchError(error)));
    }
  }

  async changeColour(repoId: string, branch: string): Promise<void> {
    const { app, colours } = this.deps;
    const colour = await new BranchColourModal(app, {
      name: branch,
      palette: this.deps.getPalette(),
      current: colours.colourOf(repoId, branch),
    }).prompt();
    if (colour !== null) colours.setColour(repoId, branch, colour);
  }

  async deleteBranch(repoId: string, branch: string): Promise<void> {
    const { branches, confirm, notify, store } = this.deps;
    try {
      const plan = await branches.describeDelete(repoId, branch);
      if (plan.isDefault) {
        notify(text.notices.protectedDefault(branch));
        return;
      }
      if (plan.isCurrent) {
        notify(text.notices.protectedCurrent(branch));
        return;
      }

      const question = STRINGS.deleteBranch;
      const main = store.getState(repoId)?.defaultBranch ?? 'main';
      const sentences = [question.message(branch)];
      const loses = plan.notInDefault === null || plan.notInDefault > 0;
      if (plan.notInDefault !== null && plan.notInDefault > 0) sentences.push(question.unmerged(plan.notInDefault, main));
      else if (plan.notInDefault === null) sentences.push(question.unmergedUnknown(main));
      if (plan.hasParked) sentences.push(question.parked);
      // What the shared copy holds that main does not: deleting it there would lose that. Unknown: it is not offered for deletion.
      const shared = plan.remoteBranch;
      const sharedCount = shared?.notInDefault ?? null;
      const sharedLoses = sharedCount !== null && sharedCount > 0;
      const sharedUnreadable = shared !== null && sharedCount === null;
      if (shared !== null && sharedLoses) sentences.push(question.sharedUnmerged(sharedCount, main, shared.remote));
      if (shared !== null && sharedUnreadable) sentences.push(question.sharedUnreadable(shared.remote));

      const answer = await confirm({
        title: question.title(branch),
        message: sentences.join(' '),
        confirmLabel: question.confirm,
        cancelLabel: question.cancel,
        destructive: true,
        rememberLabel: shared !== null && !sharedUnreadable ? question.remote(shared.remote) : undefined,
      });
      if (!answer.confirmed) return;

      const alsoShared = answer.remember && shared !== null && !sharedUnreadable;
      const result = await branches.delete(repoId, branch, {
        // Ticking the shared copy while the dialog says it holds save points that are not in main is the consent to lose them.
        discardUnmerged: loses || (alsoShared && sharedLoses),
        deleteRemote: alsoShared,
      });
      const remote = plan.remoteBranch?.remote ?? this.deps.getRemoteName();
      if (result.remoteDeleted) notify(text.notices.deletedRemote(branch, remote));
      else if (result.remoteKept !== null) notify(text.notices.deleteRemoteKept(branch, remote));
      else if (result.remoteError !== null) notify(text.notices.deleteRemoteFailed(branch, remote, result.remoteError));
      else notify(text.notices.deleted(branch));
    } catch (error) {
      notify(text.notices.deleteFailed(describeBranchError(error)));
    }
  }

  // -- switching -------------------------------------------------------------------------------

  /** Runs the switch flow and tells the user what happened. Returns true when the branch changed. */
  private async runSwitch(repoId: string, target: SwitchTarget): Promise<boolean> {
    const { switchFlow, notify } = this.deps;
    try {
      const outcome = await switchFlow.run(repoId, target, this.ui());
      this.report(outcome);
      return outcome.status === 'switched';
    } catch (error) {
      notify(text.notices.switchFailed(describeBranchError(error)));
      return false;
    }
  }

  private ui(): SwitchUi {
    const { app } = this.deps;
    return {
      guard: (request) => new SwitchGuardModal(app, request).prompt(),
      commitFirst: (repoId, request) => commitFirst(this.deps, repoId, request.to, 'switch'),
    };
  }

  private report(outcome: SwitchOutcome): void {
    const { notify } = this.deps;
    if (outcome.status !== 'switched') return;
    notify(outcome.parkedFrom === null ? text.notices.switched(outcome.branch) : this.parkedNotice(outcome.parkedFrom, outcome.branch));
    const { catchUp } = outcome;
    if (catchUp?.status === 'fastForwarded') notify(text.notices.caughtUp(outcome.branch, catchUp.behind));
    else if (catchUp?.status === 'behind') notify(text.notices.copyBehind(outcome.branch, catchUp.behind));
    else if (catchUp?.status === 'diverged') notify(text.notices.copyDiverged(outcome.branch));
    this.reportRestore(outcome.branch, outcome.restore);
  }

  private parkedNotice(from: string, to: string): string {
    return from.startsWith('(') ? text.notices.parkedDetached : text.notices.parkedAndSwitched(from, to);
  }

  private reportRestore(branch: string, restore: RestoreResult): void {
    const { notify } = this.deps;
    if (restore.status === 'restored') notify(text.notices.restored(branch));
    else if (restore.status === 'conflict') notify(text.notices.restoreConflict(branch));
    else if (restore.status === 'failed') notify(text.notices.restoreFailed(branch, describeRestoreFailure(restore)));
    const older = olderParkedNotice(branch, restore);
    if (older !== null) notify(older);
  }
}
