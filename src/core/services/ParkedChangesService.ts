import type { GitCommandRunner } from '../git/GitRunner';
import { parkedBranchOf, parkMessage, parseStashList, STASH_LIST_ARGS } from '../git/stashParser';
import type { RepoStore } from '../repo/RepoStore';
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
 *   restored   the changes are back (`withIndex`: also what was staged)
 *   conflict   they clash with the files of the branch; the stash stays in the list and the store knows
 *   failed     git refused for another reason (`message` is git's first line); the stash stays in the list
 */
export type RestoreResult =
  | { status: 'none' }
  | { status: 'restored'; withIndex: boolean }
  | { status: 'conflict'; files: string[] }
  | { status: 'failed'; message: string };

/** The label used to park changes made on a detached HEAD, which has no branch name. */
export function detachedParkKey(shortId: string): string {
  return `(detached at ${shortId})`;
}

function firstLine(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  return message.split('\n', 1)[0]?.trim() ?? '';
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
   */
  async restore(repoId: string, branch: string): Promise<RestoreResult> {
    const { store } = this.options;
    return this.run(repoId, this.options.labels.restore, async ({ runner, repo }) => {
      await this.options.beforeWorkingTreeChange?.(repo);

      const stash = (await this.listStashes(runner)).find((entry) => parkedBranchOf(entry.subject) === branch);
      if (!stash) return { status: 'none' } as const;

      const conflictResult = async (): Promise<RestoreResult | null> => {
        const files = (await new StatusService(runner).read()).conflicted.map((file) => file.path);
        if (files.length === 0) return null;
        store.setParkedRestore(repoId, { branch, sha: stash.sha, files });
        return { status: 'conflict', files };
      };

      try {
        await runner.raw(['stash', 'pop', '--index', stash.ref]);
        store.setParkedRestore(repoId, null);
        return { status: 'restored', withIndex: true } as const;
      } catch (firstError) {
        // A conflict leaves the working tree half merged: never run a second attempt on top of it.
        const conflict = await conflictResult();
        if (conflict) return conflict;
        try {
          // The index could not be restored (for example because a file changed on this branch): the changes still can.
          await runner.raw(['stash', 'pop', stash.ref]);
          store.setParkedRestore(repoId, null);
          return { status: 'restored', withIndex: false } as const;
        } catch (secondError) {
          const afterSecond = await conflictResult();
          if (afterSecond) return afterSecond;
          return { status: 'failed', message: firstLine(secondError) || firstLine(firstError) } as const;
        }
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
