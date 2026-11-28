import { TypedEmitter } from '../../shared/emitter';
import { type Scheduler, windowScheduler } from '../../shared/scheduler';
import { readCurrentBranch } from '../git/currentBranch';
import { GitError } from '../git/errors';
import type { GitCommandRunner } from '../git/GitRunner';
import type { RepoStore } from '../repo/RepoStore';
import { waitsForDecisions } from '../repo/status';
import type { RepoInfo } from '../repo/types';
import { StatusService } from './StatusService';

/** The three things that talk to the remote. */
export type SyncAction = 'fetch' | 'pull' | 'push';

/** Short names of the operations, shown while one runs. They live in the strings file and are passed in. */
export type SyncLabels = Record<SyncAction, string>;

/** After this long without progress a network action may be cancelled (functional plan 8). */
export const STALL_AFTER_MS = 60_000;

/** A network action that runs now. */
export interface SyncActivity {
  action: SyncAction;
  /** Milliseconds since 1970. */
  startedAt: number;
  /** When git last reported progress (or when it started). */
  lastProgressAt: number;
  /** True once git has shown no progress for `STALL_AFTER_MS`: the user may cancel now. */
  stalled: boolean;
}

/** The user stopped the action; nothing was changed by the part that did not finish. */
export interface CancelledResult {
  status: 'cancelled';
}

export type FetchResult = { status: 'fetched' } | CancelledResult;

/**
 * What a pull did:
 *
 *   upToDate   nothing new on the remote
 *   updated    new commits were brought in (fast-forward or merge commit)
 *   conflict   the merge stopped on files that need a decision. `alreadyPending` is true when a merge was waiting
 *              before and git was not asked to pull at all. The merge state is left untouched.
 *   cancelled  the user stopped it
 *
 * A pull that git refuses throws a GitError (`dirtyTree` when local changes stand in the way).
 */
export type PullResult =
  | { status: 'upToDate' }
  | { status: 'updated' }
  | { status: 'conflict'; files: string[]; alreadyPending: boolean }
  | CancelledResult;

export type PushResult =
  | {
      status: 'pushed';
      branch: string;
      remote: string;
      /** True when this push made the remote branch the upstream of the local one. */
      setUpstream: boolean;
      /** Commits that were not on the upstream before the push. Null when there was no upstream. */
      ahead: number | null;
    }
  | CancelledResult;

/** Why a pull or push cannot start. */
export type SyncBlockedReason = 'detached' | 'noCommits' | 'missing';

/** Pull and push need a branch with a commit. Nothing was run. */
export class SyncBlockedError extends Error {
  constructor(readonly reason: SyncBlockedReason) {
    super(reason === 'detached' ? 'You are not on a branch.' : reason === 'missing' ? 'That branch was not found.' : 'There is no commit to send yet.');
    this.name = 'SyncBlockedError';
  }
}

/**
 * What `pushOnto` did:
 *
 *   pushed     the commit is the new tip of the branch on the remote
 *   moved      the branch on the remote is not where the caller built the commit on (someone pushed in the meantime): nothing was sent
 *   gone       the branch does not exist on the remote (any more): nothing was sent, so it does not come back
 *   cancelled  the user stopped it
 */
export type PushOntoResult = { status: 'pushed' } | { status: 'moved' } | { status: 'gone' } | CancelledResult;

export interface SyncServiceOptions {
  store: RepoStore;
  labels: SyncLabels;
  /** Name of the remote ("origin"), a setting. */
  getRemoteName: () => string;
  /** Runs before a pull changes the working tree: the plugin saves the open notes there. */
  beforeWorkingTreeChange?: (repo: RepoInfo) => Promise<void>;
  /** Milliseconds since 1970. Replaceable for tests. */
  now?: () => number;
  /** Timer access for the stall check. Replaceable for tests. */
  scheduler?: Scheduler;
  stallAfterMs?: number;
}

interface ActivityRecord {
  activity: SyncActivity;
  controller: AbortController;
  cancelTimer: (() => void) | null;
  /** The command got as far as fetching: the time of the last fetch is now. */
  fetched: boolean;
}

interface NetworkContext {
  runner: GitCommandRunner;
  repo: RepoInfo;
  remote: string;
  /** Runs a command that talks to the remote. Resolves false when the user cancelled it. Other failures throw a GitError. */
  git(args: readonly string[]): Promise<boolean>;
  /** The same, but hands back what git printed. Null when the user cancelled it. */
  capture(args: readonly string[]): Promise<string | null>;
  /** The command fetched: the remote was just looked at. */
  markFetched(): void;
}

interface HeadInfo {
  /** Name of the current branch, or null on a detached HEAD. */
  branch: string | null;
  /** Full commit id of HEAD, or '' before the first commit. */
  sha: string;
  /** Short name of the upstream (`origin/main`), or null when the branch has none (or it is gone). */
  upstream: string | null;
}

/**
 * Fetch, pull and push (functional plan 8, technical plan 3.5). All of them run through the repository's operation
 * queue, because they change refs. Git never prompts, and history is never rewritten or overwritten:
 *
 *   fetch  `git fetch --prune <remote>`
 *   pull   `git pull --no-rebase --no-edit`, or with an explicit `<remote> <branch>` when the branch has no upstream
 *   push   `git push <remote> <branch>`, with `-u` when the branch has no upstream yet
 *
 * A network action can be cancelled (`cancel`): it kills the git process. After every action the status, the
 * branches, the list of remotes and the time of the last fetch are read again, also when it failed.
 */
export class SyncService {
  private readonly records = new Map<string, ActivityRecord>();
  private readonly emitter = new TypedEmitter<{ activityChanged: string }>();
  private readonly now: () => number;
  private readonly scheduler: Scheduler;
  private readonly stallAfterMs: number;

  constructor(private readonly options: SyncServiceOptions) {
    this.now = options.now ?? (() => Date.now());
    this.scheduler = options.scheduler ?? windowScheduler;
    this.stallAfterMs = options.stallAfterMs ?? STALL_AFTER_MS;
  }

  // -- reading ---------------------------------------------------------------------------------

  /** The network action that runs in a repository now, or null. */
  activity(repoId: string): SyncActivity | null {
    const record = this.records.get(repoId);
    return record ? { ...record.activity } : null;
  }

  /** Calls `listener` (with the repository id) when a network action starts, stalls, recovers or ends. */
  onActivityChange(listener: (repoId: string) => void): () => void {
    return this.emitter.on('activityChanged', listener);
  }

  // -- actions ---------------------------------------------------------------------------------

  /** Stops the network action of a repository by killing its git process. Returns false when none runs. */
  cancel(repoId: string): boolean {
    const record = this.records.get(repoId);
    if (!record || record.controller.signal.aborted) return false;
    record.controller.abort();
    return true;
  }

  /** Stops everything that runs. For when the plugin unloads. */
  destroy(): void {
    for (const record of this.records.values()) {
      record.cancelTimer?.();
      record.cancelTimer = null;
      record.controller.abort();
    }
    this.records.clear();
    this.emitter.clear();
  }

  /** Looks at the remote (all branches) and forgets branches that were deleted there. Never changes files. */
  async fetch(repoId: string): Promise<FetchResult> {
    return this.network<FetchResult>(repoId, 'fetch', async (ctx) => {
      await this.requireRemote(ctx);
      if (!(await ctx.git(['fetch', '--prune', ctx.remote]))) return { status: 'cancelled' };
      ctx.markFetched();
      return { status: 'fetched' };
    });
  }

  /**
   * Brings the upstream of the current branch in with a merge (history is never rewritten). A merge that stops on conflicts is
   * reported as a result and left as it is: the status shows the conflicted files.
   */
  async pull(repoId: string): Promise<PullResult> {
    return this.network<PullResult>(repoId, 'pull', async (ctx) => {
      await this.options.beforeWorkingTreeChange?.(ctx.repo);
      await this.requireRemote(ctx);
      const head = await this.readHead(ctx.runner);
      if (head.branch === null) throw new SyncBlockedError('detached');

      const before = await new StatusService(ctx.runner).read();
      // A restore of parked changes that waits for the user counts too: its stash is still there. So does a squash merge that waits for its commit.
      if (waitsForDecisions(before, this.options.store.getState(repoId))) {
        return { status: 'conflict', files: before.conflicted.map((file) => file.path), alreadyPending: true };
      }

      const args = ['pull', '--no-rebase', '--no-edit'];
      // Without an upstream git does not know what to merge: say which branch of the remote it is. The full name: a tag that is called
      // like the branch would otherwise be pulled instead of the branch.
      if (head.upstream === null) args.push(ctx.remote, `refs/heads/${head.branch}`);

      let failure: Error | null = null;
      try {
        if (!(await ctx.git(args))) return { status: 'cancelled' };
      } catch (error) {
        failure = error instanceof Error ? error : new Error(String(error));
      }

      // A merge that stopped on conflicts is not a failure to report: it needs the user's decision. Git exits with
      // an error code and prints the conflicts on its standard output only, which simple-git does not call a failure
      // when there is no other output, so the state of the repository is looked at whatever the command said.
      if ((await this.quiet(ctx.runner, ['rev-parse', '-q', '--verify', 'MERGE_HEAD'])) !== '') {
        ctx.markFetched();
        const { conflicted } = await new StatusService(ctx.runner).read();
        return { status: 'conflict', files: conflicted.map((file) => file.path), alreadyPending: false };
      }
      if (failure !== null) throw failure;
      ctx.markFetched();
      const now = await this.readHead(ctx.runner);
      return { status: now.sha === head.sha ? 'upToDate' : 'updated' };
    });
  }

  /**
   * Sends the current branch to the remote, or the local branch `options.branch` when one is named (a review that is requested
   * for a branch the user is not on). A branch that has no upstream yet (or whose upstream has another name, after a rename) gets
   * the remote branch as its upstream. A rejection because the remote has newer work throws a GitError of kind `nonFastForward`:
   * nothing is forced.
   */
  async push(repoId: string, options: { branch?: string } = {}): Promise<PushResult> {
    return this.network<PushResult>(repoId, 'push', async (ctx) => {
      await this.requireRemote(ctx);
      const head = await this.readTarget(ctx.runner, options.branch);
      if (head.branch === null) throw new SyncBlockedError(options.branch === undefined ? 'detached' : 'missing');
      if (head.sha === '') throw new SyncBlockedError(options.branch === undefined ? 'noCommits' : 'missing');

      const { branch } = head;
      if (branch.startsWith('-')) throw new GitError('unknown', `The branch name "${branch}" cannot be used here.`, ['push']);

      const sameRemote = head.upstream?.startsWith(`${ctx.remote}/`) === true;
      const setUpstream = head.upstream === null || (sameRemote && head.upstream !== `${ctx.remote}/${branch}`);
      const ahead = head.upstream === null ? null : await this.countAhead(ctx.runner, options.branch);

      // The full ref names: a tag with the same name as the branch would make the bare name ambiguous ("matches more than one").
      const args = ['push', ...(setUpstream ? ['-u'] : []), ctx.remote, `refs/heads/${branch}:refs/heads/${branch}`];
      if (!(await ctx.git(args))) return { status: 'cancelled' };
      return { status: 'pushed', branch, remote: ctx.remote, setUpstream, ahead };
    });
  }

  /**
   * Sends one commit to the remote as the new tip of a branch that is already there, without checking anything out (a review note).
   * It only goes through when the branch on the remote still is `expectedTip`, the commit the caller built on: a branch that moved
   * is reported (`moved`), and a branch that was deleted does not come back (`gone`). The push itself is never forced, so a branch
   * that moves between the check and the push is rejected: that throws a GitError of kind `nonFastForward`.
   */
  async pushOnto(repoId: string, options: { branch: string; commit: string; expectedTip: string }): Promise<PushOntoResult> {
    const { branch, commit, expectedTip } = options;
    if (branch === '' || branch.startsWith('-') || !/^[0-9a-f]{40,64}$/.test(commit)) {
      throw new GitError('unknown', `The branch "${branch}" cannot be used here.`, ['push']);
    }
    return this.network<PushOntoResult>(repoId, 'push', async (ctx) => {
      await this.requireRemote(ctx);
      const listing = await ctx.capture(['ls-remote', ctx.remote, `refs/heads/${branch}`]);
      if (listing === null) return { status: 'cancelled' };
      const tip = listing
        .split('\n')
        .map((line) => line.split('\t'))
        .find((fields) => fields[1]?.trim() === `refs/heads/${branch}`)?.[0]
        ?.trim();
      if (tip === undefined || tip === '') return { status: 'gone' };
      if (tip !== expectedTip) return { status: 'moved' };

      if (!(await ctx.git(['push', ctx.remote, `${commit}:refs/heads/${branch}`]))) return { status: 'cancelled' };
      return { status: 'pushed' };
    });
  }

  // -- internals -------------------------------------------------------------------------------

  /** Runs a network action through the repository's queue, keeps track of it for the buttons, and refreshes afterwards. */
  private async network<T>(repoId: string, action: SyncAction, work: (ctx: NetworkContext) => Promise<T>): Promise<T> {
    const { store, labels } = this.options;
    const context = store.context(repoId);
    if (!context) throw new Error(`Unknown repository "${repoId}".`);

    let fetched = false;
    try {
      return await context.queue.run(labels[action], async () => {
        const record = this.begin(repoId, action);
        const { signal } = record.controller;
        const capture = async (args: readonly string[]): Promise<string | null> => {
          try {
            return await context.runner.raw(args, { network: true, signal, onProgress: () => this.progress(repoId, record) });
          } catch (error) {
            // The kill is the user's own doing: it is not an error.
            if (signal.aborted) return null;
            throw error;
          }
        };
        const ctx: NetworkContext = {
          runner: context.runner,
          repo: context.info,
          remote: this.options.getRemoteName(),
          git: async (args) => (await capture(args)) !== null,
          capture,
          markFetched: () => {
            record.fetched = true;
          },
        };
        try {
          return await work(ctx);
        } finally {
          fetched = record.fetched;
          this.end(repoId, record);
        }
      });
    } finally {
      // Also after a failure: a pull may have stopped halfway, and a failed push may have updated what we know.
      await this.refreshAfter(repoId, fetched);
    }
  }

  private async refreshAfter(repoId: string, fetched: boolean): Promise<void> {
    const { store } = this.options;
    await Promise.all([
      store.refreshStatus(repoId),
      // A fetch can change where the remote's HEAD points: the default branch is worked out again.
      store.refreshBranches(repoId, { recomputeDefault: fetched }),
      store.refreshRemotes(repoId),
      store.refreshLastFetched(repoId, fetched ? this.now() : null),
    ]);
  }

  private async requireRemote(ctx: NetworkContext): Promise<void> {
    const names = (await ctx.runner.read(['remote'])).split('\n').map((line) => line.trim());
    if (!names.includes(ctx.remote)) throw new GitError('noRemote', `No such remote '${ctx.remote}'`, ['remote']);
  }

  /** `readHead` for the branch that is checked out, or for the local branch `branch` when one is named (it can be any branch). */
  private async readTarget(runner: GitCommandRunner, branch?: string): Promise<HeadInfo> {
    if (branch === undefined) return this.readHead(runner);
    if (branch === '' || branch.startsWith('-')) return { branch: null, sha: '', upstream: null };
    const ref = `refs/heads/${branch}`;
    const sha = await this.quiet(runner, ['rev-parse', '-q', '--verify', `${ref}^{commit}`]);
    if (sha === '') return { branch: null, sha: '', upstream: null };
    // `@{upstream}` only works with the short name of a branch.
    const upstream = await this.quiet(runner, ['rev-parse', '--abbrev-ref', '--symbolic-full-name', `${branch}@{upstream}`]);
    return { branch, sha, upstream: upstream === '' ? null : upstream };
  }

  private async readHead(runner: GitCommandRunner): Promise<HeadInfo> {
    const [branch, sha] = await Promise.all([readCurrentBranch(runner), this.quiet(runner, ['rev-parse', '-q', '--verify', 'HEAD'])]);
    // A branch whose upstream was deleted on the remote has none that git can name: it is treated as having none.
    const upstream = branch === null ? '' : await this.quiet(runner, ['rev-parse', '--abbrev-ref', '--symbolic-full-name', '@{upstream}']);
    return { branch, sha, upstream: upstream === '' ? null : upstream };
  }

  private async countAhead(runner: GitCommandRunner, branch?: string): Promise<number | null> {
    const range = branch === undefined ? '@{upstream}..HEAD' : `${branch}@{upstream}..refs/heads/${branch}`;
    const output = await this.quiet(runner, ['rev-list', '--count', range]);
    return /^\d+$/.test(output) ? Number(output) : null;
  }

  private async quiet(runner: GitCommandRunner, args: readonly string[]): Promise<string> {
    try {
      return (await runner.read(args)).trim();
    } catch {
      return '';
    }
  }

  // -- activity --------------------------------------------------------------------------------

  private begin(repoId: string, action: SyncAction): ActivityRecord {
    const now = this.now();
    const record: ActivityRecord = {
      activity: { action, startedAt: now, lastProgressAt: now, stalled: false },
      controller: new AbortController(),
      cancelTimer: null,
      fetched: false,
    };
    this.records.set(repoId, record);
    this.armStallTimer(repoId, record);
    this.emitter.emit('activityChanged', repoId);
    return record;
  }

  private end(repoId: string, record: ActivityRecord): void {
    record.cancelTimer?.();
    record.cancelTimer = null;
    if (this.records.get(repoId) !== record) return;
    this.records.delete(repoId);
    this.emitter.emit('activityChanged', repoId);
  }

  /** Git printed progress: the stall clock starts again. Cheap, because it runs many times a second during a transfer. */
  private progress(repoId: string, record: ActivityRecord): void {
    record.activity.lastProgressAt = this.now();
    if (!record.activity.stalled || this.records.get(repoId) !== record) return;
    record.activity.stalled = false;
    this.armStallTimer(repoId, record);
    this.emitter.emit('activityChanged', repoId);
  }

  /** Waits until `stallAfterMs` have passed since the last progress, then lets the buttons offer "Cancel". */
  private armStallTimer(repoId: string, record: ActivityRecord): void {
    record.cancelTimer?.();
    const wait = Math.max(0, record.activity.lastProgressAt + this.stallAfterMs - this.now());
    record.cancelTimer = this.scheduler.schedule(() => {
      record.cancelTimer = null;
      if (this.records.get(repoId) !== record) return;
      if (this.now() - record.activity.lastProgressAt < this.stallAfterMs) {
        this.armStallTimer(repoId, record);
        return;
      }
      record.activity.stalled = true;
      this.emitter.emit('activityChanged', repoId);
    }, wait);
  }
}
