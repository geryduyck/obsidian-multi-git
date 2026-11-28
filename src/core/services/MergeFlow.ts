import type { MergeFollowUp } from '../conflicts/mergeContext';
import type { RepoStore } from '../repo/RepoStore';
import { waitsForDecisions } from '../repo/status';
import { hasRemote, type RepoInfo, type RepoState } from '../repo/types';
import type { BranchService, SharedKept } from './BranchService';
import { type MergeResult, type MergeService, type MergeSource, type MergeStyle, MissingBranchError } from './MergeService';
import type { ParkedChangesService, RestoreResult } from './ParkedChangesService';
import { type GuardChoice, type GuardRequest, SwitchBlockedError, type SwitchFlow, type SwitchOutcome } from './SwitchFlow';
import type { SyncService } from './SyncService';

export type { MergeSource, MergeStyle } from './MergeService';

/** What the dialog starts with. A caller that merges for someone else (an approved review) passes other defaults. */
export interface MergeDefaults {
  /** Push main afterwards. Only has an effect when the repository has the remote. */
  push: boolean;
  /** Delete the merged branch afterwards: the local branch, or for a source from the remote, the branch on the remote. */
  deleteBranch: boolean;
  /** For a local branch that also exists on the remote: delete that copy too. */
  deleteRemoteBranch: boolean;
  /**
   * Where the delete choice starts when the user picks a squash (until they touch the checkbox themselves). A squash merge never
   * makes the branch look merged, so an approved review starts with it ticked. Left out: the choice does not follow the style.
   */
  deleteBranchWhenSquashing?: boolean;
}

/** What the dialog is for: a merge the user started, or the approval of a review (the same steps, other words). */
export type MergeVariant = 'merge' | 'approve';

/** What the user chose in the dialog. */
export interface MergeChoices {
  style: MergeStyle;
  /** The commit message of a squash. Not used for a merge commit. */
  message: string;
  push: boolean;
  deleteBranch: boolean;
  deleteRemoteBranch: boolean;
}

/** What the dialog is told: the work that would be merged and what the repository can do. */
export interface MergeChoiceRequest {
  repoId: string;
  source: MergeSource;
  /** The main branch ("main", whatever its real name). */
  main: string;
  commits: number;
  files: number;
  /** The commit subjects of the branch, oldest first: the squash message starts from them. */
  subjects: readonly string[];
  /** True when the repository has the remote: only then can main be pushed. */
  hasRemote: boolean;
  remoteName: string;
  /** For a local branch: its copy on the remote (`origin/feature/intro`), or null when it has none. */
  remoteCopy: string | null;
  defaults: MergeDefaults;
  variant: MergeVariant;
}

/** Main is behind its upstream: should it be pulled first? */
export interface PullFirstRequest {
  repoId: string;
  main: string;
  /** The upstream of main (`origin/main`). */
  upstream: string;
  /** Commits on the upstream that main does not have yet. */
  behind: number;
}

/** What the flow needs from the user interface. Tests supply fakes. */
export interface MergeUi {
  /** Shows the merge dialog. Null when the user closed it without merging. */
  choose(request: MergeChoiceRequest): Promise<MergeChoices | null>;
  /** Asks what to do with uncommitted changes (the same question as before a branch switch). */
  guard(request: GuardRequest): Promise<GuardChoice>;
  /** "Commit first": stage the changes, bring the commit box into view and wait for the commit. Resolves true once one was made. */
  commitFirst(repoId: string, request: GuardRequest): Promise<boolean>;
  /** "Pull main first?" Resolves true to pull. */
  askPullFirst(request: PullFirstRequest): Promise<boolean>;
}

/** Everything `start` needs to know. A review that is approved calls it with a source from the remote. */
export interface MergeRequest {
  repoId: string;
  source: MergeSource;
  defaults: MergeDefaults;
  /** What the dialog is for. A merge when left out. */
  variant?: MergeVariant;
}

/** What happened to the push of main. A rejected push keeps the merge on this computer. */
export type PushStep =
  | { status: 'skipped' }
  | { status: 'pushed'; setUpstream: boolean }
  | { status: 'cancelled' }
  | { status: 'failed'; error: unknown };

/** What happened to the merged branch. */
export type DeleteStep =
  /**
   * `pushNotDone`: main did not reach the remote. `parkedHere`: the branch holds parked changes, which would become unreachable.
   * `unreadable` and `newerWork`: the branch on the remote was kept (it could not be looked at, or it has work that was not merged).
   */
  | { status: 'skipped'; reason: 'notAsked' | 'pushNotDone' | 'parkedHere' | SharedKept }
  | { status: 'deleted'; where: 'local' | 'remote'; remoteDeleted: boolean; remoteError: string | null; remoteKept: SharedKept | null }
  | { status: 'failed'; error: unknown };

/** What every ending after the switch to main reports: where things stand. */
export interface MergeEnding {
  main: string;
  source: MergeSource;
  /** The branch whose uncommitted changes were parked on the way to main (they stay parked), or null. */
  parkedFrom: string | null;
  /** What happened to the parked changes of main, brought back at the end. Null when none were parked. */
  restore: RestoreResult | null;
}

/**
 * How the flow ended:
 *
 *   merged     the work is in main and you are on main. `push` and `branchDelete` say how the steps after the merge went
 *   upToDate   everything on the branch is in main already: nothing changed
 *   conflict   the merge (or the pull before it) stopped on files that need the user's decision. The flow waits: when the merge
 *              is finished or cancelled in the conflict banner it goes on, and the outcome then arrives as `MergeFollowUp.merge`
 *   cancelled  the user stopped it (`stage` says where). main is as it was before the merge
 *   blocked    it cannot start: `reason` says why. Nothing was changed
 *   failed     git refused. `onMain` is true when the user has been switched to main on the way (nothing was merged, the
 *              repository is clean)
 */
export type MergeOutcome =
  | ({ status: 'merged'; style: MergeStyle; sha: string; pulled: boolean; push: PushStep; branchDelete: DeleteStep } & MergeEnding)
  | ({ status: 'upToDate' } & MergeEnding)
  | { status: 'conflict'; stage: 'pull' | 'merge'; files: string[]; main: string; source: MergeSource; parkedFrom: string | null }
  | ({ status: 'cancelled'; stage: 'dialog' | 'guard' | 'pull' | 'conflict' } & MergeEnding)
  | { status: 'blocked'; reason: 'busy' | 'waiting' | 'noMain' | 'sourceIsMain' | 'sourceMissing'; main: string | null; source: MergeSource }
  | ({ status: 'failed'; step: 'switch' | 'pull' | 'merge'; error: unknown; onMain: boolean } & MergeEnding);

export interface MergeFlowOptions {
  store: RepoStore;
  merge: Pick<MergeService, 'preview' | 'merge' | 'tipOf'>;
  /** Switches to main with the dirty guard of a branch switch. */
  switchFlow: Pick<SwitchFlow, 'run'>;
  sync: Pick<SyncService, 'pull' | 'push'>;
  branches: Pick<BranchService, 'delete' | 'deleteRemote'>;
  parked: Pick<ParkedChangesService, 'restore'>;
  getRemoteName: () => string;
  /** Runs first: the plugin saves the open notes there, so git sees what the user sees. */
  beforeWorkingTreeChange?: (repo: RepoInfo) => Promise<void>;
}

/** Where a flow stands after the switch to main. */
interface Run {
  repoId: string;
  source: MergeSource;
  main: string;
  choices: MergeChoices;
  /** The branch whose changes were parked to get to main. */
  parkedFrom: string | null;
  /** Main's own parked changes come back at the end (the user arrived on main, or main's changes were parked for the merge). */
  restoreMain: boolean;
  hasRemote: boolean;
  remoteName: string;
  /** Where main was before the merge (HEAD of the status), to tell whether anything was merged. */
  mainBefore: string | null;
  /** The commit the merged branch was at when it was merged: the branch on the remote is only deleted when it holds nothing newer. */
  mergedTip: string | null;
  pulled: boolean;
}

function firstLine(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  return message.split('\n', 1)[0]?.trim() ?? '';
}

/**
 * Merging a branch into main from start to finish (functional plan 9, technical plan 3.5):
 *
 *   dialog (style, push, delete) -> save open notes -> dirty guard -> switch to main -> pull main first? -> merge
 *   -> conflicts? (the conflict banner takes over, the flow goes on when the merge is finished) -> push main -> delete the branch
 *   -> bring back main's parked changes
 *
 * The merge always runs on a clean working tree: main's own parked changes are not brought back on arrival (as a branch switch does)
 * but at the end, so taking a merge back never touches them. The branch can be a local one or one from the remote (an approved review).
 * A failure after the switch leaves the repository clean, on main, and says so. The user interface is a set of callbacks, so the flow
 * can be tested without it.
 */
export class MergeFlow {
  private readonly active = new Set<string>();

  constructor(private readonly options: MergeFlowOptions) {}

  async start(request: MergeRequest, ui: MergeUi): Promise<MergeOutcome> {
    const { repoId, source } = request;
    if (this.active.has(repoId)) return { status: 'blocked', reason: 'busy', main: null, source };
    this.active.add(repoId);
    try {
      return await this.begin(request, ui);
    } finally {
      this.active.delete(repoId);
    }
  }

  // -- the steps -------------------------------------------------------------------------------

  private async begin(request: MergeRequest, ui: MergeUi): Promise<MergeOutcome> {
    const { store, merge, switchFlow } = this.options;
    const { repoId, source } = request;
    const repo = store.getRepo(repoId);
    if (!repo) throw new Error(`Unknown repository "${repoId}".`);

    await this.options.beforeWorkingTreeChange?.(repo);
    const [status] = await Promise.all([store.refreshStatus(repoId), store.refreshBranches(repoId), store.refreshRemotes(repoId)]);
    const state = store.getState(repoId);
    if (!status || !state) throw new Error('The status of the repository could not be read.');

    const main = state.defaultBranch;
    if (waitsForDecisions(status, state)) return { status: 'blocked', reason: 'waiting', main, source };
    if (main === null || !state.branches?.local.some((branch) => branch.name === main)) return { status: 'blocked', reason: 'noMain', main, source };
    const remoteName = this.options.getRemoteName();
    if (this.nameOf(source, remoteName) === main) return { status: 'blocked', reason: 'sourceIsMain', main, source };

    let preview;
    try {
      preview = await merge.preview(repoId, main, source);
    } catch (error) {
      if (error instanceof MissingBranchError) return { status: 'blocked', reason: 'sourceMissing', main, source };
      throw error;
    }
    if (preview.commits === 0) return { status: 'upToDate', ...this.ending(main, source, null, null) };

    const remote = hasRemote(state, remoteName) === true;
    const remoteCopy = this.remoteCopyOf(state, source, remoteName);
    const defaults: MergeDefaults = {
      push: remote && request.defaults.push,
      deleteBranch: request.defaults.deleteBranch,
      deleteRemoteBranch: remoteCopy !== null && request.defaults.deleteRemoteBranch,
      ...(request.defaults.deleteBranchWhenSquashing === undefined ? {} : { deleteBranchWhenSquashing: request.defaults.deleteBranchWhenSquashing }),
    };
    const chosen = await ui.choose({
      repoId,
      source,
      main,
      commits: preview.commits,
      files: preview.files,
      subjects: preview.subjects,
      hasRemote: remote,
      remoteName,
      remoteCopy,
      defaults,
      variant: request.variant ?? 'merge',
    });
    if (chosen === null) return { status: 'cancelled', stage: 'dialog', ...this.ending(main, source, null, null) };
    const choices: MergeChoices = {
      ...chosen,
      push: chosen.push && remote,
      deleteRemoteBranch: chosen.deleteBranch && chosen.deleteRemoteBranch && remoteCopy !== null,
    };

    // Save the open notes, ask about uncommitted changes, switch to main. Main's parked changes wait until the merge is done.
    let switched: SwitchOutcome;
    try {
      switched = await switchFlow.run(
        repoId,
        { type: 'local', name: main },
        { guard: (guardRequest) => ui.guard(guardRequest), commitFirst: (id, guardRequest) => ui.commitFirst(id, guardRequest) },
        { restoreOnArrival: false, guardWhenAlreadyThere: true },
      );
    } catch (error) {
      if (error instanceof SwitchBlockedError) return { status: 'blocked', reason: 'waiting', main, source };
      return { status: 'failed', step: 'switch', error, onMain: false, ...this.ending(main, source, null, null) };
    }
    if (switched.status === 'cancelled') return { status: 'cancelled', stage: 'guard', ...this.ending(main, source, null, null) };

    // Main's own parked changes come back at the end, but only when there are some (and the user arrived on main, or parked them here).
    await store.refreshBranches(repoId);
    const parkedOnMain = store.getState(repoId)?.parked.some((entry) => entry.branch === main) === true;
    const run: Run = {
      repoId,
      source,
      main,
      choices,
      parkedFrom: switched.status === 'switched' ? switched.parkedFrom : null,
      restoreMain: switched.status === 'switched' && parkedOnMain,
      hasRemote: remote,
      remoteName,
      mainBefore: null,
      mergedTip: null,
      pulled: false,
    };

    const stopped = await this.pullFirst(run, ui);
    return stopped ?? this.mergeStep(run);
  }

  /** "Pull main first?" when main is behind its upstream. Returns an outcome when the flow stops here, null to go on. */
  private async pullFirst(run: Run, ui: MergeUi): Promise<MergeOutcome | null> {
    const { store, sync } = this.options;
    const { repoId, main } = run;
    await store.refreshRemotes(repoId);
    const status = await store.refreshStatus(repoId);
    const behind = status?.branch.behind ?? 0;
    const upstream = status?.branch.upstream ?? null;
    if (!run.hasRemote || upstream === null || behind <= 0) return null;
    if (!(await ui.askPullFirst({ repoId, main, upstream, behind }))) return null;

    let result: Awaited<ReturnType<SyncService['pull']>>;
    try {
      result = await sync.pull(repoId);
    } catch (error) {
      return this.failed(run, 'pull', error);
    }
    if (result.status === 'cancelled') return { status: 'cancelled', stage: 'pull', ...(await this.close(run)) };
    if (result.status === 'conflict') {
      // The pull stopped on conflicts: the banner takes over, and the merge goes on once the pull is finished.
      store.setMergeContext(repoId, {
        context: 'pull',
        mineLabel: main,
        theirsLabel: upstream,
        restoresParked: run.restoreMain,
        onFinished: async () => {
          run.pulled = true;
          const outcome = await this.mergeStep(run);
          return { merge: outcome };
        },
        onCancelled: async () => ({ merge: { status: 'cancelled', stage: 'pull', ...(await this.close(run)) } }),
      });
      return { status: 'conflict', stage: 'pull', files: result.files, main, source: run.source, parkedFrom: run.parkedFrom };
    }
    run.pulled = true;
    return null;
  }

  /** The merge itself, then (when it went through) everything that follows it. */
  private async mergeStep(run: Run): Promise<MergeOutcome> {
    const { store, merge } = this.options;
    const { repoId, main, source, choices } = run;
    run.mainBefore = (await store.refreshStatus(repoId))?.branch.oid ?? null;
    run.mergedTip = await merge.tipOf(repoId, source);

    let result: MergeResult;
    try {
      result = await merge.merge(repoId, { into: main, source, style: choices.style, message: choices.message });
    } catch (error) {
      // The merge service has put everything back: nothing of a refused merge stays behind.
      return this.failed(run, 'merge', error);
    }

    if (result.status === 'upToDate') return { status: 'upToDate', ...(await this.close(run)) };
    if (result.status === 'conflict') {
      store.setMergeContext(repoId, {
        context: 'merge',
        mineLabel: main,
        theirsLabel: source.label,
        restoresParked: run.restoreMain,
        ...(choices.style === 'squash' ? { squash: { message: choices.message } } : {}),
        onFinished: async (): Promise<MergeFollowUp> => ({ merge: await this.afterConflicts(run) }),
        onCancelled: async (): Promise<MergeFollowUp> => ({ merge: { status: 'cancelled', stage: 'conflict', ...(await this.close(run)) } }),
      });
      return { status: 'conflict', stage: 'merge', files: result.files, main, source, parkedFrom: run.parkedFrom };
    }
    return this.afterMerge(run, result.sha);
  }

  /** The conflicts are settled and the merge is committed: carry on with what the user chose (push, delete). */
  private async afterConflicts(run: Run): Promise<MergeOutcome> {
    const head = (await this.options.store.refreshStatus(run.repoId))?.branch.oid ?? null;
    // A squash whose every file was settled in favour of main changes nothing.
    if (head === null || head === run.mainBefore) return { status: 'upToDate', ...(await this.close(run)) };
    return this.afterMerge(run, head);
  }

  private async afterMerge(run: Run, sha: string): Promise<MergeOutcome> {
    const push = await this.pushStep(run);
    const branchDelete = await this.deleteStep(run, push);
    const ending = await this.close(run);
    return { status: 'merged', style: run.choices.style, sha, pulled: run.pulled, push, branchDelete, ...ending };
  }

  private async pushStep(run: Run): Promise<PushStep> {
    if (!run.choices.push || !run.hasRemote) return { status: 'skipped' };
    try {
      const result = await this.options.sync.push(run.repoId);
      return result.status === 'cancelled' ? { status: 'cancelled' } : { status: 'pushed', setUpstream: result.setUpstream };
    } catch (error) {
      // Someone else pushed first, or the remote could not be reached: the merge stays on this computer.
      return { status: 'failed', error };
    }
  }

  /**
   * Deletes the merged branch when the user asked for it. A squash merge never looks merged to git, so the delete is the explicit one
   * the user confirmed in the dialog. The branch is kept when main could not be sent to the remote: it may be the only other copy.
   * It is also kept when it holds the parked changes of the user (they would become unreachable), and its copy on the remote is kept
   * when that holds work that was not merged (a colleague pushed a late fix while the dialog was open) or cannot be looked at.
   */
  private async deleteStep(run: Run, push: PushStep): Promise<DeleteStep> {
    const { choices, source, repoId } = run;
    if (!choices.deleteBranch) return { status: 'skipped', reason: 'notAsked' };
    if (run.hasRemote && choices.push && push.status !== 'pushed') return { status: 'skipped', reason: 'pushNotDone' };
    if (source.kind === 'local' && this.holdsParkedChanges(run)) return { status: 'skipped', reason: 'parkedHere' };

    try {
      const shared = { discardUnmerged: choices.style === 'squash', ...(run.mergedTip === null ? {} : { mergedTip: run.mergedTip }) };
      if (source.kind === 'remote') {
        const result = await this.options.branches.deleteRemote(repoId, run.remoteName, this.nameOf(source, run.remoteName), shared);
        if (result.remoteKept !== null) return { status: 'skipped', reason: result.remoteKept };
        return { status: 'deleted', where: 'remote', remoteDeleted: true, remoteError: null, remoteKept: null };
      }
      const result = await this.options.branches.delete(repoId, source.ref, { ...shared, deleteRemote: choices.deleteRemoteBranch });
      return { status: 'deleted', where: 'local', remoteDeleted: result.remoteDeleted, remoteError: result.remoteError, remoteKept: result.remoteKept };
    } catch (error) {
      return { status: 'failed', error };
    }
  }

  /** The branch has parked changes (the ones that were parked on the way to main, or older ones): deleting it would strand them. */
  private holdsParkedChanges(run: Run): boolean {
    if (run.parkedFrom === run.source.ref) return true;
    return this.options.store.getState(run.repoId)?.parked.some((entry) => entry.branch === run.source.ref) === true;
  }

  // -- endings ---------------------------------------------------------------------------------

  /** A failure after the switch: nothing is merged, the repository is clean, and the user is on main. */
  private async failed(run: Run, step: 'pull' | 'merge', error: unknown): Promise<MergeOutcome> {
    return { status: 'failed', step, error, onMain: true, ...(await this.close(run)) };
  }

  /** Brings back main's own parked changes (the last thing a flow does) and reports where things stand. */
  private async close(run: Run): Promise<MergeEnding> {
    const restore = run.restoreMain ? await this.restoreMain(run) : null;
    return this.ending(run.main, run.source, run.parkedFrom, restore);
  }

  private async restoreMain(run: Run): Promise<RestoreResult> {
    try {
      return await this.options.parked.restore(run.repoId, run.main);
    } catch (error) {
      return { status: 'failed', message: firstLine(error) };
    }
  }

  private ending(main: string, source: MergeSource, parkedFrom: string | null, restore: RestoreResult | null): MergeEnding {
    return { main, source, parkedFrom, restore };
  }

  // -- names -----------------------------------------------------------------------------------

  /** The name of the branch without the remote in front: `feature-x` for `origin/feature-x`. */
  private nameOf(source: MergeSource, remoteName: string): string {
    return source.kind === 'remote' && source.ref.startsWith(`${remoteName}/`) ? source.ref.slice(remoteName.length + 1) : source.ref;
  }

  /** The copy of a local branch on the remote (`origin/feature/intro`), or null when it has none. */
  private remoteCopyOf(state: RepoState, source: MergeSource, remoteName: string): string | null {
    if (source.kind !== 'local') return null;
    const found = state.branches?.remote.some((branch) => branch.remote === remoteName && branch.name === source.ref) === true;
    return found ? `${remoteName}/${source.ref}` : null;
  }
}
