import {
  BRANCH_LIST_ARGS,
  parseBranchRefs,
  type ParsedLocalRef,
  type ParsedRef,
  type ParsedRemoteRef,
  parseLeftRight,
  parseRecentBranches,
  RECENT_BRANCH_ARGS,
} from '../git/branchParser';
import { readCurrentBranch } from '../git/currentBranch';
import type { GitCommandRunner } from '../git/GitRunner';
import type { RepoStore } from '../repo/RepoStore';
import { hasChanges } from '../repo/status';
import type { BranchListing, BranchSnapshot, LocalBranch, RemoteBranch, RepoInfo } from '../repo/types';
import type { BranchColourService } from './BranchColourService';
import { type BranchNameProblem, findBranchNameProblem, InvalidBranchNameError } from './branchName';
import type { ParkedChangesService } from './ParkedChangesService';
import { StatusService } from './StatusService';

/** Short names of the operations, shown while one runs. They live in the strings file and are passed in. */
export interface BranchLabels {
  create: string;
  switch: string;
  checkout: string;
  rename: string;
  delete: string;
}

export interface BranchServiceOptions {
  store: RepoStore;
  labels: BranchLabels;
  /** Name of the remote ("origin"), a setting. */
  getRemoteName: () => string;
  /** The default branch the user chose for a repository, or undefined to detect it. */
  getDefaultOverride: (repoId: string) => string | undefined;
  /** Runs before the working tree is changed: the plugin saves the open notes there. */
  beforeWorkingTreeChange?: (repo: RepoInfo) => Promise<void>;
  parked: Pick<ParkedChangesService, 'listWith' | 'renameWith'>;
  /** Keeps colours in step with the branches. Left out in tests that do not care. */
  colours?: BranchColourService;
  /** How long a look at the shared copy may stay silent (default `INSPECT_BLOCK_TIMEOUT_MS`). Replaceable for tests. */
  inspectTimeoutMs?: number;
}

/**
 * Where a new branch starts: at the commit HEAD is on, at a local branch, at a branch of the remote, or at one commit of the
 * history (`sha`, a commit id as shown in the History tab).
 */
export type StartPoint = { type: 'head' } | { type: 'local'; name: string } | { type: 'remote'; remote: string; name: string } | { type: 'commit'; sha: string };

/** Main (the default branch) and the branch you are on cannot be deleted, and main cannot be renamed. */
export class BranchProtectedError extends Error {
  constructor(
    readonly reason: 'default' | 'current',
    readonly branch: string,
  ) {
    super(reason === 'default' ? `${branch} is the main branch.` : `${branch} is the branch you are on.`);
    this.name = 'BranchProtectedError';
  }
}

/** The branch has commits that are not in main: deleting it needs the user's confirmation (`discardUnmerged`). */
export class UnmergedBranchError extends Error {
  constructor(
    readonly branch: string,
    /** Number of commits that are not in main. Null when that could not be counted. */
    readonly count: number | null,
    /** Number of commits on the shared copy that are not in main (0 when the shared copy is not touched or has none). */
    readonly sharedCount = 0,
  ) {
    super(`${branch} has commits that are not in main.`);
    this.name = 'UnmergedBranchError';
  }
}

/** A name that cannot be handed to git safely (it would be read as an option). */
export class UnusableBranchNameError extends Error {
  constructor(readonly branch: string) {
    super(`"${branch}" cannot be used as a branch name here.`);
    this.name = 'UnusableBranchNameError';
  }
}

/**
 * What checking out a branch of the remote did to the copy of it on this computer (functional plan 11.2: the reviewer must test the latest
 * work, not an old copy):
 *
 *   new            there was no copy: it was made from the shared branch
 *   current        the copy has everything the shared branch has
 *   fastForwarded  the copy was behind and nothing of its own was on it: it was brought up to date (`behind` save points)
 *   behind         the copy is behind, but it was left as it was because the working tree has changes
 *   diverged       the copy and the shared branch both have save points the other lacks: nothing was touched
 */
export type CatchUp =
  | { status: 'new' }
  | { status: 'current' }
  | { status: 'fastForwarded'; behind: number }
  | { status: 'behind'; behind: number }
  | { status: 'diverged'; ahead: number; behind: number };

/** What the confirmation dialog of "delete" needs to know. */
export interface DeletePlan {
  /** Commits on the branch that are not in the default branch. Null when that could not be counted. */
  notInDefault: number | null;
  /** True when the branch has parked changes (they stay parked in git's stash list). */
  hasParked: boolean;
  /**
   * The branch with the same name on the remote, or null when there is none. `notInDefault` counts the commits on it (as the remote
   * has them right now) that are not in the default branch, which deleting it there would lose. Null when the shared copy could not be looked at:
   * it is not deleted then.
   */
  remoteBranch: { remote: string; name: string; notInDefault: number | null } | null;
  isDefault: boolean;
  isCurrent: boolean;
}

export interface DeleteOptions {
  /** The user confirmed that commits which are not in main are lost (on this computer, and on the shared copy when that is deleted too). */
  discardUnmerged: boolean;
  /** Also delete the branch on the remote (a separate, explicit choice). */
  deleteRemote: boolean;
  /** For a branch that was just merged: the commit that was merged. See `SharedCopyOptions`. */
  mergedTip?: string;
}

/** What the delete of a branch on the remote needs besides the name. */
export interface SharedCopyOptions {
  /** The user confirmed that commits on the shared copy which are not in main are lost. */
  discardUnmerged: boolean;
  /**
   * For a branch that was just merged: the commit that was merged. The shared copy is then only deleted when everything on it is in main
   * or in this commit. A colleague who pushed a late fix while the merge ran has work on it that was not merged: no confirmation
   * can override that, the shared copy is kept.
   */
  mergedTip?: string;
}

/** Why the shared copy was left alone although it was to be deleted: it could not be looked at, or it holds work that was not merged. */
export type SharedKept = 'unreadable' | 'newerWork';

export interface DeleteResult {
  /** True when the branch was deleted on the remote too. */
  remoteDeleted: boolean;
  /** The reason the remote branch was not deleted, when it was asked for. */
  remoteError: string | null;
  /** Set when the shared copy was deliberately kept. */
  remoteKept: SharedKept | null;
}

/** What the remote has for a branch, read just now. */
type SharedCopy =
  | { status: 'gone' }
  | { status: 'unreadable' }
  | {
      status: 'known';
      /** Commits on it that are not in the default branch. */
      notInDefault: number;
      /** Commits on it that are neither in the default branch nor in the merged commit. 0 when no merged commit was given. */
      notMerged: number;
    };

/**
 * How long a look at the shared copy (`ls-remote`, and the fetch of one branch that follows it) may stay silent before it is given up.
 * Opening the delete dialog waits for it, so a remote that never answers must not hold it up for the full minute: the shared copy then
 * counts as one that could not be looked at, which keeps it.
 */
export const INSPECT_BLOCK_TIMEOUT_MS = 8_000;

/** Counts of commits are asked per branch: this many at a time. */
const COUNT_CONCURRENCY = 4;

async function mapPool<T, R>(items: readonly T[], size: number, work: (item: T) => Promise<R>): Promise<R[]> {
  const results = new Array<R>(items.length);
  let next = 0;
  const worker = async (): Promise<void> => {
    for (let index = next++; index < items.length; index = next++) results[index] = await work(items[index] as T);
  };
  await Promise.all(Array.from({ length: Math.min(size, items.length) }, worker));
  return results;
}

function firstLine(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  return message.split('\n', 1)[0]?.trim() ?? '';
}

/**
 * Branches (functional plan 7, technical plan 3.5): lists them with one `git for-each-ref` call, finds
 * the default branch ("main"), creates, switches, renames and deletes. Everything that changes the
 * repository runs through its operation queue and ends with a refresh of status and branches, also when
 * it failed halfway. The rules of section 6 of the technical plan are enforced here, not only in the UI:
 * main and the current branch are never deleted, and unmerged work is only deleted after confirmation.
 */
export class BranchService {
  constructor(private readonly options: BranchServiceOptions) {}

  // -- reading ---------------------------------------------------------------------------------

  /**
   * Reads everything the branch screens show: both lists, the default branch, ahead and behind compared with
   * it, recent branches and parked changes. The default branch comes from the store's cache unless
   * `recomputeDefault` is set (after a fetch, or when the setting changed) or the cached branch is gone.
   */
  async snapshot(repoId: string, options: { recomputeDefault?: boolean } = {}): Promise<BranchSnapshot> {
    const { store } = this.options;
    const context = store.context(repoId);
    if (!context) throw new Error(`Unknown repository "${repoId}".`);
    const { runner } = context;

    const [refs, reflog, parked] = await Promise.all([
      this.readRefs(runner),
      this.quiet(runner, RECENT_BRANCH_ARGS),
      this.options.parked.listWith(runner),
    ]);

    const cached = store.getState(repoId)?.defaultBranch ?? null;
    const defaultBranch =
      !options.recomputeDefault && cached !== null && this.exists(refs, cached) ? cached : await this.detectDefault(runner, repoId, refs);

    const defaultRef = this.defaultRef(refs, defaultBranch);
    const counts = await mapPool(refs.local, COUNT_CONCURRENCY, async (branch) => {
      if (defaultRef === null || branch.name === defaultBranch) return null;
      const output = await this.quiet(runner, ['rev-list', '--left-right', '--count', `${defaultRef}...refs/heads/${branch.name}`]);
      return parseLeftRight(output);
    });

    const local: LocalBranch[] = refs.local.map((branch, index) => {
      const count = counts[index] ?? null;
      const gone = branch.track?.gone ?? false;
      const tracked = branch.track !== null && !gone;
      return {
        name: branch.name,
        sha: branch.sha,
        upstream: branch.upstream,
        ahead: tracked ? (branch.track?.ahead ?? 0) : null,
        behind: tracked ? (branch.track?.behind ?? 0) : null,
        upstreamGone: gone,
        date: branch.date,
        current: branch.current,
        // `left` is only on main (this branch is behind), `right` only on this branch (it is ahead).
        aheadOfDefault: count ? count.right : null,
        behindDefault: count ? count.left : null,
      };
    });
    const remote: RemoteBranch[] = refs.remote.map(({ remote: remoteName, name, sha, date }) => ({ remote: remoteName, name, sha, date }));

    const names = new Set(local.map((branch) => branch.name));
    const recent = parseRecentBranches(reflog).filter((name) => names.has(name));
    const listing: BranchListing = { local, remote, recent };

    this.options.colours?.sync(repoId, {
      local: [...local].sort((a, b) => a.date - b.date || a.name.localeCompare(b.name)).map((branch) => branch.name),
      remote: remote.map((branch) => branch.name),
      defaultBranch,
    });

    return { listing, defaultBranch, parked };
  }

  /** Checks a name the way the create and rename dialogs need it: git's rules, and a name that is already taken. Null when it is fine. */
  async validateName(repoId: string, rawName: string, options: { ignoring?: string } = {}): Promise<BranchNameProblem | null> {
    const context = this.options.store.context(repoId);
    if (!context) throw new Error(`Unknown repository "${repoId}".`);
    return this.nameProblem(context.runner, rawName.trim(), options.ignoring);
  }

  /** What the "delete" confirmation needs to say, read fresh from git. */
  async describeDelete(repoId: string, branch: string): Promise<DeletePlan> {
    const context = this.options.store.context(repoId);
    if (!context) throw new Error(`Unknown repository "${repoId}".`);
    const { runner } = context;
    const refs = await this.readRefs(runner);
    const defaultBranch = await this.detectDefault(runner, repoId, refs);
    const remoteName = this.options.getRemoteName();
    const known = refs.remote.some((ref) => ref.remote === remoteName && ref.name === branch);
    // The shared copy is read from the remote itself (the last fetch may be old), so the dialog can say what deleting it would lose.
    const defaultRef = this.defaultRef(refs, defaultBranch);
    const shared = known ? await this.run(repoId, this.options.labels.delete, (work) => this.inspectSharedCopy(work.runner, remoteName, branch, defaultRef)) : null;
    return {
      notInDefault: await this.countNotInDefault(runner, refs, defaultBranch, branch),
      hasParked: (await this.options.parked.listWith(runner)).some((entry) => entry.branch === branch),
      // A branch that is gone from the remote has nothing to delete there.
      remoteBranch: known && shared?.status !== 'gone' ? { remote: remoteName, name: branch, notInDefault: shared?.status === 'known' ? shared.notInDefault : null } : null,
      isDefault: branch === defaultBranch,
      isCurrent: refs.local.some((ref) => ref.name === branch && ref.current),
    };
  }

  // -- changing --------------------------------------------------------------------------------

  /**
   * Creates a branch and switches to it. Uncommitted changes come along: git moves them to the new branch
   * (nothing is parked). The new branch does not track its start point.
   */
  async create(repoId: string, rawName: string, start: StartPoint): Promise<{ name: string }> {
    const name = rawName.trim();
    return this.run(repoId, this.options.labels.create, async ({ runner, repo }) => {
      await this.assertValidName(runner, name);
      await this.options.beforeWorkingTreeChange?.(repo);
      const args = ['switch', '--no-track', '-c', name];
      // A repository without commits has nothing to start from: git renames its empty branch.
      if ((await this.quiet(runner, ['rev-parse', '-q', '--verify', 'HEAD'])) !== '') args.push(await this.resolveStart(runner, start));
      await runner.raw(args);
      return { name };
    });
  }

  /** Switches to a local branch. Callers deal with uncommitted changes first (`SwitchFlow`). */
  async switchTo(repoId: string, name: string): Promise<void> {
    this.assertUsable(name);
    await this.run(repoId, this.options.labels.switch, async ({ runner, repo }) => {
      await this.options.beforeWorkingTreeChange?.(repo);
      await runner.raw(['switch', '--no-guess', name]);
    });
  }

  /**
   * Checks out a branch of the remote: creates a local branch with the same name that tracks it and switches to
   * it. When that local branch exists already, it is switched to and, when it is behind the shared branch and has nothing of its own,
   * brought up to date with a fast-forward (`merge --ff-only`): a reviewer who checks a branch out to test it must see the latest work.
   * A copy that has diverged, or a working tree with changes, is left alone and reported.
   */
  async checkoutRemote(repoId: string, remote: string, name: string): Promise<CatchUp> {
    this.assertUsable(name);
    this.assertUsable(remote);
    return this.run(repoId, this.options.labels.checkout, async ({ runner, repo }) => {
      await this.options.beforeWorkingTreeChange?.(repo);
      const refs = await this.readRefs(runner);
      if (!refs.local.some((ref) => ref.name === name)) {
        await runner.raw(['switch', '--track', '-c', name, `${remote}/${name}`]);
        return { status: 'new' } as const;
      }
      await runner.raw(['switch', '--no-guess', name]);
      return this.catchUp(runner, remote, name);
    });
  }

  /**
   * Renames a branch. The branch on the remote is not renamed (it keeps the old name until a new one is
   * pushed), and parked changes and the colour of the branch move to the new name. Main cannot be renamed.
   */
  async rename(repoId: string, from: string, rawTo: string): Promise<{ name: string }> {
    const to = rawTo.trim();
    this.assertUsable(from);
    return this.run(repoId, this.options.labels.rename, async ({ runner }) => {
      const refs = await this.readRefs(runner);
      if (from === (await this.detectDefault(runner, repoId, refs))) throw new BranchProtectedError('default', from);
      if (from !== to) {
        await this.assertValidName(runner, to, from);
        // Where file names ignore capitals (macOS, Windows) git takes `intro` to `Intro` as a name that exists
        // already. The check above has shown that no other branch has the new name, so moving over it is safe.
        const onlyCapitals = from !== to && from.toLowerCase() === to.toLowerCase();
        await runner.raw(['branch', onlyCapitals ? '-M' : '-m', from, to]);
        await this.options.parked.renameWith(runner, from, to);
        this.options.colours?.renameBranch(repoId, from, to);
      }
      return { name: to };
    });
  }

  /**
   * Deletes a local branch. Main and the current branch are refused. A branch with commits that are not in
   * main is only deleted with `discardUnmerged`, otherwise `UnmergedBranchError` says how many commits would be
   * lost. The branch on the remote is only deleted with `deleteRemote`, and only after the remote itself was asked what is on
   * it: commits there that are not in main need `discardUnmerged` too, a remote that cannot be asked is left alone
   * (`remoteKept`), and so is one with work that a merge did not include (`mergedTip`).
   */
  async delete(repoId: string, branch: string, options: DeleteOptions): Promise<DeleteResult> {
    this.assertUsable(branch);
    return this.run(repoId, this.options.labels.delete, async ({ runner }) => {
      const refs = await this.readRefs(runner);
      const defaultBranch = await this.detectDefault(runner, repoId, refs);
      if (branch === defaultBranch) throw new BranchProtectedError('default', branch);
      if (refs.local.some((ref) => ref.name === branch && ref.current)) throw new BranchProtectedError('current', branch);

      // Look at the shared copy before anything is deleted: a refusal then leaves everything as it was.
      const remoteName = this.options.getRemoteName();
      const hasSharedCopy = options.deleteRemote && refs.remote.some((ref) => ref.remote === remoteName && ref.name === branch);
      const shared = hasSharedCopy ? await this.inspectSharedCopy(runner, remoteName, branch, this.defaultRef(refs, defaultBranch), options.mergedTip) : null;
      // A shared copy that holds work the merge did not include is kept, whatever the user confirmed: nothing is lost there.
      const sharedLoses = shared?.status === 'known' && shared.notMerged === 0 ? shared.notInDefault : 0;

      const notInDefault = await this.countNotInDefault(runner, refs, defaultBranch, branch);
      if ((notInDefault === null || notInDefault > 0 || sharedLoses > 0) && !options.discardUnmerged) throw new UnmergedBranchError(branch, notInDefault, sharedLoses);

      if (notInDefault === 0) {
        try {
          await runner.raw(['branch', '-d', branch]);
        } catch {
          // Git only checks the current branch, but everything on this branch is in main: nothing is lost.
          await runner.raw(['branch', '-D', branch]);
        }
      } else {
        await runner.raw(['branch', '-D', branch]);
      }

      if (shared === null) return { remoteDeleted: false, remoteError: null, remoteKept: null };
      try {
        return await this.deleteSharedCopy(runner, remoteName, branch, shared);
      } catch (error) {
        return { remoteDeleted: false, remoteError: firstLine(error), remoteKept: null };
      }
    });
  }

  /**
   * Deletes a branch on the remote (`git push <remote> --delete <name>`) and leaves local branches alone. For a branch that was
   * merged from the remote and has no local copy. Main is refused. Before it deletes anything the remote is asked what is on the
   * branch: commits that are not in main need `discardUnmerged` (`UnmergedBranchError`), a branch that cannot be looked at or that
   * holds work that was not merged (`mergedTip`) is kept (`remoteKept`). Throws when the remote says no; callers ask the user first.
   */
  async deleteRemote(repoId: string, remote: string, name: string, options: SharedCopyOptions = { discardUnmerged: false }): Promise<DeleteResult> {
    this.assertUsable(name);
    this.assertUsable(remote);
    return this.run(repoId, this.options.labels.delete, async ({ runner }) => {
      const refs = await this.readRefs(runner);
      const defaultBranch = await this.detectDefault(runner, repoId, refs);
      if (name === defaultBranch) throw new BranchProtectedError('default', name);

      const shared = await this.inspectSharedCopy(runner, remote, name, this.defaultRef(refs, defaultBranch), options.mergedTip);
      if (shared.status === 'known' && shared.notMerged === 0 && shared.notInDefault > 0 && !options.discardUnmerged) throw new UnmergedBranchError(name, 0, shared.notInDefault);
      return this.deleteSharedCopy(runner, remote, name, shared);
    });
  }

  // -- internals -------------------------------------------------------------------------------

  private async run<T>(repoId: string, label: string, work: (context: { runner: GitCommandRunner; repo: RepoInfo }) => Promise<T>): Promise<T> {
    const { store } = this.options;
    const context = store.context(repoId);
    if (!context) throw new Error(`Unknown repository "${repoId}".`);
    try {
      return await context.queue.run(label, () => work({ runner: context.runner, repo: context.info }));
    } finally {
      // Also after a failure: the operation may have changed part of the repository.
      await Promise.all([store.refreshStatus(repoId), store.refreshBranches(repoId)]);
    }
  }

  /**
   * Asks the remote what its copy of a branch holds, so that deleting it never loses work nobody has seen. The tip is read with
   * `ls-remote` (the last fetch may be old). A tip that this computer does not have yet is fetched first, the one branch only. Commits are
   * counted by the tip itself, not by the remote-tracking branch. Anything that cannot be found out is `unreadable`: the caller keeps the branch.
   */
  private async inspectSharedCopy(runner: GitCommandRunner, remote: string, branch: string, defaultRef: string | null, mergedTip?: string): Promise<SharedCopy> {
    const ref = `refs/heads/${branch}`;
    const patience = this.options.inspectTimeoutMs ?? INSPECT_BLOCK_TIMEOUT_MS;
    let tip: string | undefined;
    try {
      const listing = await runner.raw(['ls-remote', remote, ref], { network: true, blockTimeoutMs: patience });
      tip = listing
        .split('\n')
        .map((line) => line.split('\t'))
        .find((fields) => fields[1]?.trim() === ref)?.[0]
        ?.trim();
    } catch {
      return { status: 'unreadable' };
    }
    if (tip === undefined || tip === '') return { status: 'gone' };
    if (defaultRef === null) return { status: 'unreadable' };

    let counts = await this.countOnSharedCopy(runner, defaultRef, tip, mergedTip);
    if (counts === null) {
      try {
        // The remote has commits this computer never fetched (someone pushed after the last fetch). Fetch just this branch, without
        // touching FETCH_HEAD, which is what "last fetched" is read from.
        await runner.raw(['fetch', '--no-write-fetch-head', remote, ref], { network: true, blockTimeoutMs: patience });
      } catch {
        return { status: 'unreadable' };
      }
      counts = await this.countOnSharedCopy(runner, defaultRef, tip, mergedTip);
    }
    return counts === null ? { status: 'unreadable' } : { status: 'known', ...counts };
  }

  private async countOnSharedCopy(runner: GitCommandRunner, defaultRef: string, tip: string, mergedTip?: string): Promise<{ notInDefault: number; notMerged: number } | null> {
    const notInDefault = await this.quiet(runner, ['rev-list', '--count', `${defaultRef}..${tip}`]);
    if (!/^\d+$/.test(notInDefault)) return null;
    if (mergedTip === undefined) return { notInDefault: Number(notInDefault), notMerged: 0 };
    const notMerged = await this.quiet(runner, ['rev-list', '--count', tip, `^${defaultRef}`, `^${mergedTip}`]);
    return /^\d+$/.test(notMerged) ? { notInDefault: Number(notInDefault), notMerged: Number(notMerged) } : null;
  }

  /** `git push <remote> --delete <name>` for a shared copy that was inspected: only when it can be looked at and holds nothing that was not merged. */
  private async deleteSharedCopy(runner: GitCommandRunner, remote: string, name: string, shared: SharedCopy): Promise<DeleteResult> {
    if (shared.status === 'gone') return { remoteDeleted: false, remoteError: null, remoteKept: null };
    if (shared.status === 'unreadable') return { remoteDeleted: false, remoteError: null, remoteKept: 'unreadable' };
    if (shared.notMerged > 0) return { remoteDeleted: false, remoteError: null, remoteKept: 'newerWork' };
    // It talks to the remote: the network environment keeps the user's own ssh command (key file, jump host).
    await runner.raw(['push', remote, '--delete', `refs/heads/${name}`], { network: true });
    return { remoteDeleted: true, remoteError: null, remoteKept: null };
  }

  private async readRefs(runner: GitCommandRunner): Promise<{ local: ParsedLocalRef[]; remote: ParsedRemoteRef[] }> {
    const parsed: ParsedRef[] = parseBranchRefs(await runner.read(BRANCH_LIST_ARGS));
    return {
      local: parsed.filter((ref): ref is ParsedLocalRef => ref.kind === 'local'),
      remote: parsed.filter((ref): ref is ParsedRemoteRef => ref.kind === 'remote'),
    };
  }

  private exists(refs: { local: ParsedLocalRef[]; remote: ParsedRemoteRef[] }, name: string): boolean {
    return refs.local.some((ref) => ref.name === name) || refs.remote.some((ref) => ref.name === name);
  }

  /**
   * Finds the default branch (technical plan 3.5): the setting for this repository, then the branch the
   * remote's HEAD points to, then a local `main`, a local `master`, and last the branch HEAD is on. A name that
   * does not exist is skipped.
   */
  private async detectDefault(runner: GitCommandRunner, repoId: string, refs: { local: ParsedLocalRef[]; remote: ParsedRemoteRef[] }): Promise<string | null> {
    const override = this.options.getDefaultOverride(repoId);
    if (override !== undefined && override !== '' && this.exists(refs, override)) return override;

    const remote = this.options.getRemoteName();
    // The full ref is read: `--short` would answer `remotes/origin/main` when a local branch is called `origin/main`.
    const head = await this.quiet(runner, ['symbolic-ref', '-q', `refs/remotes/${remote}/HEAD`]);
    if (head.startsWith(`refs/remotes/${remote}/`)) {
      const name = head.slice(`refs/remotes/${remote}/`.length);
      if (name !== '' && this.exists(refs, name)) return name;
    }

    for (const name of ['main', 'master']) {
      if (refs.local.some((ref) => ref.name === name)) return name;
    }
    return refs.local.find((ref) => ref.current)?.name ?? (await readCurrentBranch(runner));
  }

  /** The ref to compare branches with: the local default branch, or the remote one when there is no local copy. */
  private defaultRef(refs: { local: ParsedLocalRef[]; remote: ParsedRemoteRef[] }, defaultBranch: string | null): string | null {
    if (defaultBranch === null) return null;
    if (refs.local.some((ref) => ref.name === defaultBranch)) return `refs/heads/${defaultBranch}`;
    const remoteName = this.options.getRemoteName();
    return refs.remote.some((ref) => ref.remote === remoteName && ref.name === defaultBranch) ? `refs/remotes/${remoteName}/${defaultBranch}` : null;
  }

  private async countNotInDefault(
    runner: GitCommandRunner,
    refs: { local: ParsedLocalRef[]; remote: ParsedRemoteRef[] },
    defaultBranch: string | null,
    branch: string,
  ): Promise<number | null> {
    const defaultRef = this.defaultRef(refs, defaultBranch);
    if (defaultRef === null) return null;
    const output = await this.quiet(runner, ['rev-list', '--count', `${defaultRef}..refs/heads/${branch}`]);
    return /^\d+$/.test(output) ? Number(output) : null;
  }

  private async resolveStart(runner: GitCommandRunner, start: StartPoint): Promise<string> {
    if (start.type === 'head') return 'HEAD';
    if (start.type === 'commit') {
      // Only a commit id gets through: anything else could be read as an option by git.
      if (!/^[0-9a-f]{7,64}$/i.test(start.sha)) throw new Error(`"${start.sha}" is not a commit id.`);
      const commit = await this.quiet(runner, ['rev-parse', '-q', '--verify', `${start.sha}^{commit}`]);
      if (commit === '') throw new Error(`The commit "${start.sha.slice(0, 7)}" was not found.`);
      return commit;
    }
    const ref = start.type === 'local' ? `refs/heads/${start.name}` : `refs/remotes/${start.remote}/${start.name}`;
    if ((await this.quiet(runner, ['rev-parse', '-q', '--verify', ref])) === '') throw new Error(`The branch "${start.name}" was not found.`);
    return ref;
  }

  private async nameProblem(runner: GitCommandRunner, name: string, ignoring?: string): Promise<BranchNameProblem | null> {
    const existing = (await this.readRefs(runner)).local.map((ref) => ref.name).filter((other) => other !== ignoring);
    const problem = findBranchNameProblem(name, existing);
    if (problem) return problem;
    // Git has the last word: `@{-1}` and a few other forms pass the checks above but are not plain names.
    const checked = await this.quiet(runner, ['check-ref-format', '--branch', name]);
    return checked === name ? null : { code: 'invalid' };
  }

  private async assertValidName(runner: GitCommandRunner, name: string, ignoring?: string): Promise<void> {
    const problem = await this.nameProblem(runner, name, ignoring);
    if (problem) throw new InvalidBranchNameError(problem);
  }

  /** Names that start with a dash would be read as options by git. Branches created with git never have one. */
  private assertUsable(name: string): void {
    if (name === '' || name.startsWith('-')) throw new UnusableBranchNameError(name);
  }

  /** Compares the branch that was just switched to with its shared counterpart and brings it up to date when that is safe. See `CatchUp`. */
  private async catchUp(runner: GitCommandRunner, remote: string, name: string): Promise<CatchUp> {
    const shared = `refs/remotes/${remote}/${name}`;
    if ((await this.quiet(runner, ['rev-parse', '-q', '--verify', shared])) === '') return { status: 'current' };
    const counts = parseLeftRight(await this.quiet(runner, ['rev-list', '--left-right', '--count', `refs/heads/${name}...${shared}`]));
    // `left` is only on this computer, `right` only on the shared copy.
    if (!counts || counts.right === 0) return { status: 'current' };
    if (counts.left > 0) return { status: 'diverged', ahead: counts.left, behind: counts.right };

    const behind = counts.right;
    if (hasChanges(await new StatusService(runner).read())) return { status: 'behind', behind };
    try {
      await runner.raw(['merge', '--ff-only', shared]);
    } catch {
      // Git refused (a file in the way, say): the copy stays as it was and the user is told to pull.
      return { status: 'behind', behind };
    }
    return { status: 'fastForwarded', behind };
  }

  private async quiet(runner: GitCommandRunner, args: readonly string[]): Promise<string> {
    try {
      return (await runner.read(args)).trim();
    } catch {
      return '';
    }
  }
}
