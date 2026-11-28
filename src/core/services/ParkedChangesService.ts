import { GitError } from '../git/errors';
import type { GitCommandRunner } from '../git/GitRunner';
import { parkedBranchOf, parkMessage, parseStashList, STASH_LIST_ARGS } from '../git/stashParser';
import type { RepoStore } from '../repo/RepoStore';
import { existsInRepo, removeUntrackedFiles, stashUntrackedFiles, trackedAmong } from '../repo/stashFiles';
import type { ParkedEntry, RepoInfo } from '../repo/types';
import { StatusService } from './StatusService';

/** Short names of the operations, shown while one runs. */
export interface ParkedLabels {
  park: string;
  restore: string;
}

export interface ParkedOptions {
  store: RepoStore;
  labels: ParkedLabels;
  /** Runs before the working tree is changed: the plugin saves the open notes there. */
  beforeWorkingTreeChange?: (repo: RepoInfo) => Promise<void>;
}

/**
 * What happened when parked changes came back:
 *
 *   none       nothing was parked for that branch
 *   restored   the changes are back (`withIndex`: also what was staged). `older` is the number of earlier parked changes of the same
 *              branch that are still parked (they come back the next time the branch is switched to)
 *   conflict   they clash with the files of the branch; the stash stays in the list and the store knows
 *   failed     the changes did not come back and nothing was changed: the stash stays in the list. `clash` lists the new files of the
 *              parked changes that exist on the branch already (checked before anything was touched); otherwise `message` is what git said
 */
export type RestoreResult =
  | { status: 'none' }
  | { status: 'restored'; withIndex: boolean; older?: number }
  | { status: 'conflict'; files: string[] }
  | { status: 'failed'; message: string; clash?: string[] };

/** The label used to park changes made on a detached HEAD, which has no branch name. */
export function detachedParkKey(shortId: string): string {
  return `(detached at ${shortId})`;
}

/**
 * What git said about a failed restore: its `error:` lines with the file names listed under them, without the advice and the status
 * text around them. Empty when git printed no such line.
 */
function gitReason(error: unknown): string {
  // A GitError keeps everything git printed in `stderr`; its message is the first line only (which can be unrelated status text).
  const text = error instanceof GitError ? error.stderr : error instanceof Error ? error.message : String(error);
  const reasons: { head: string; files: string[] }[] = [];
  let current: { head: string; files: string[] } | null = null;
  for (const line of text.split('\n')) {
    if (/^error:/i.test(line)) {
      current = { head: line.replace(/^error:\s*/i, '').trim(), files: [] };
      reasons.push(current);
    } else if (/^\s+\S/.test(line) && current !== null) {
      current.files.push(line.trim());
    } else if (line.trim() !== '') {
      current = null;
    }
  }
  return reasons
    .filter((reason) => reason.head !== '')
    .map((reason) => `${reason.head}${reason.files.length > 0 ? ` ${reason.files.join(', ')}` : ''}`.replace(/[.:]?$/, '.'))
    .join(' ');
}

/**
 * Parked changes (functional plan 7.3, technical plan 3.5): unfinished work put aside with `git stash`,
 * one stash per branch, named by a message that carries the branch. Coming back to a branch brings its
 * parked changes back. Everything that changes the stash runs through the repository's operation queue.
 */
export class ParkedChangesService {
  constructor(private readonly options: ParkedOptions) {}

  /** The branches that have parked changes, newest stash first, one entry per branch (the latest stash wins). */
  async listWith(runner: GitCommandRunner): Promise<ParkedEntry[]> {
    let output: string;
    try {
      output = await runner.read(STASH_LIST_ARGS);
    } catch {
      return [];
    }
    const seen = new Set<string>();
    const entries: ParkedEntry[] = [];
    for (const stash of parseStashList(output)) {
      const branch = parkedBranchOf(stash.subject);
      if (branch === null || seen.has(branch)) continue;
      seen.add(branch);
      entries.push({ branch, sha: stash.sha });
    }
    return entries;
  }

  async list(repoId: string): Promise<ParkedEntry[]> {
    const context = this.options.store.context(repoId);
    return context ? this.listWith(context.runner) : [];
  }

  /**
   * Puts all changes of the working tree away, new files included, as the parked changes of `branch`.
   * Returns false when there was nothing to put away.
   */
  async park(repoId: string, branch: string): Promise<boolean> {
    return this.run(repoId, this.options.labels.park, async ({ runner, repo }) => {
      await this.options.beforeWorkingTreeChange?.(repo);
      const before = await this.quiet(runner, ['rev-parse', '-q', '--verify', 'refs/stash']);
      await runner.raw(['stash', 'push', '--include-untracked', '-m', parkMessage(branch)]);
      const after = await this.quiet(runner, ['rev-parse', '-q', '--verify', 'refs/stash']);
      return after !== '' && after !== before;
    });
  }

  /**
   * Brings the parked changes of `branch` back into the working tree, with what was staged staged again when
   * git can do it. On a conflict the stash stays in the list and the store gets the state to pick up.
   *
   * Nothing is touched when the new files of the parked changes would land on files that exist already (`failed` with `clash`): git
   * would bring back part of the changes and stop. When git still refuses halfway, the new files it brought are taken away again, so the
   * working tree is as it was and the restore can be tried again. Only the latest parked changes of the branch come back; `older` says
   * how many earlier ones wait.
   */
  async restore(repoId: string, branch: string): Promise<RestoreResult> {
    const { store } = this.options;
    return this.run(repoId, this.options.labels.restore, async ({ runner, repo }) => {
      await this.options.beforeWorkingTreeChange?.(repo);

      const matching = (await this.listStashes(runner)).filter((entry) => parkedBranchOf(entry.subject) === branch);
      const stash = matching[0];
      if (!stash) return { status: 'none' } as const;
      const older = matching.length - 1;

      // Refuse before anything changes: a new file that is in the way would make git stop halfway.
      const introduced = await stashUntrackedFiles(runner, stash.sha);
      const tracked = await trackedAmong(runner, introduced);
      const clash: string[] = [];
      for (const path of introduced) if (tracked.has(path) || (await existsInRepo(repo, path))) clash.push(path);
      if (clash.length > 0) return { status: 'failed', message: `These files are in the way: ${clash.join(', ')}.`, clash } as const;

      const conflictResult = async (): Promise<RestoreResult | null> => {
        const files = (await new StatusService(runner).read()).conflicted.map((file) => file.path);
        if (files.length === 0) return null;
        store.setParkedRestore(repoId, { branch, sha: stash.sha, files });
        return { status: 'conflict', files };
      };
      const restored = (withIndex: boolean): RestoreResult => {
        store.setParkedRestore(repoId, null);
        return { status: 'restored', withIndex, ...(older > 0 ? { older } : {}) };
      };
      // Git brings the new files back before it merges the rest: when it stops, they are still there. None of them existed before.
      const takeBack = async (): Promise<void> => {
        await removeUntrackedFiles(runner, repo, introduced).catch(() => undefined);
      };

      let firstError: unknown;
      try {
        await runner.raw(['stash', 'pop', '--index', stash.ref]);
        // A conflict is printed on the standard output with an exit code that simple-git does not always turn into an error.
        return (await conflictResult()) ?? restored(true);
      } catch (error) {
        firstError = error;
        // A conflict leaves the working tree half merged: never run a second attempt on top of it.
        const conflict = await conflictResult();
        if (conflict) return conflict;
        await takeBack();
      }

      try {
        // The index could not be restored (for example because a file changed on this branch): the changes still can.
        await runner.raw(['stash', 'pop', stash.ref]);
        return (await conflictResult()) ?? restored(false);
      } catch (secondError) {
        const conflict = await conflictResult();
        if (conflict) return conflict;
        await takeBack();
        return { status: 'failed', message: gitReason(secondError) || gitReason(firstError) || 'git did not say why.' } as const;
      }
    });
  }

  /**
   * The parked changes of a branch follow it when it is renamed. A stash cannot be reworded, so a copy of the
   * stash commit with the new message is stored first and the old entry is dropped afterwards: nothing is
   * lost when a step fails. Runs inside an operation that already holds the queue.
   */
  async renameWith(runner: GitCommandRunner, from: string, to: string): Promise<void> {
    const stash = (await this.listStashes(runner)).find((entry) => parkedBranchOf(entry.subject) === from);
    if (!stash) return;

    const tree = (await runner.read(['rev-parse', `${stash.sha}^{tree}`])).trim();
    // `rev-list --parents` prints the commit, then its parents: the branch, the index and the new files.
    const [, ...parents] = (await runner.read(['rev-list', '--parents', '-n', '1', stash.sha])).trim().split(/\s+/);
    const message = `On ${to}: ${parkMessage(to)}`;
    const copy = (await runner.raw(['commit-tree', tree, ...parents.flatMap((parent) => ['-p', parent]), '-m', message])).trim();
    await runner.raw(['stash', 'store', '-m', message, copy]);

    // The copy is the newest entry now: the old one moved down.
    const old = (await this.listStashes(runner)).find((entry) => entry.sha === stash.sha);
    if (old) await runner.raw(['stash', 'drop', old.ref]);
  }

  // -- internals -------------------------------------------------------------------------------

  private async listStashes(runner: GitCommandRunner): Promise<ReturnType<typeof parseStashList>> {
    try {
      return parseStashList(await runner.read(STASH_LIST_ARGS));
    } catch {
      return [];
    }
  }

  private async run<T>(repoId: string, label: string, work: (context: { runner: GitCommandRunner; repo: RepoInfo }) => Promise<T>): Promise<T> {
    const { store } = this.options;
    const context = store.context(repoId);
    if (!context) throw new Error(`Unknown repository "${repoId}".`);
    try {
      return await context.queue.run(label, () => work({ runner: context.runner, repo: context.info }));
    } finally {
      await Promise.all([store.refreshStatus(repoId), store.refreshBranches(repoId)]);
    }
  }

  private async quiet(runner: GitCommandRunner, args: readonly string[]): Promise<string> {
    try {
      return (await runner.read(args)).trim();
    } catch {
      return '';
    }
  }
}
