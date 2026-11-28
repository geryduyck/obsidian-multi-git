import { stat } from 'node:fs/promises';
import { join } from 'node:path';

import { readCurrentBranch } from '../git/currentBranch';
import { GitError } from '../git/errors';
import { readGitDir } from '../git/fetchHead';
import type { GitCommandRunner } from '../git/GitRunner';
import { REVIEW_TRAILER } from '../git/reviewTrailers';
import type { RepoStore } from '../repo/RepoStore';
import { hasChanges } from '../repo/status';
import type { RepoInfo } from '../repo/types';
import { StatusService } from './StatusService';

/** How the work of a branch is brought into main: a merge commit keeps the branch visible in the history, a squash makes one new commit. */
export type MergeStyle = 'commit' | 'squash';

/**
 * The branch that is merged in. `ref` is its name for git: a local branch (`feature/intro`) or a branch of the remote as the last
 * fetch left it (`origin/feature-x`, which a review that is approved merges). `label` is what the user is told.
 */
export interface MergeSource {
  ref: string;
  label: string;
  kind: 'local' | 'remote';
}

/** Short names of the operations, shown while one runs. They live in the strings file and are passed in. */
export interface MergeLabels {
  merge: string;
  abort: string;
}

export interface MergeServiceOptions {
  store: RepoStore;
  labels: MergeLabels;
  /** Runs before the working tree is changed: the plugin saves the open notes there. */
  beforeWorkingTreeChange?: (repo: RepoInfo) => Promise<void>;
}

/** What the merge dialog tells the user about the work that is about to be merged. */
export interface MergePreview {
  /** Commits on the branch that are not in main. */
  commits: number;
  /** Files the branch changed compared with where it left main (a three-dot comparison: only what the branch added). */
  files: number;
  /** The subjects of those commits, oldest first (at most `SUBJECT_LIMIT`). */
  subjects: string[];
}

/**
 * How a merge ended:
 *
 *   merged    the work is in main. `sha` is the new commit (the merge commit, or the squash commit)
 *   upToDate  everything on the branch is in main already, nothing was changed
 *   conflict  git stopped on files that need a decision. A merge commit leaves `MERGE_HEAD`, a squash leaves nothing but the conflicts
 *
 * A merge that git refuses throws a GitError (`dirtyTree` when local changes stand in the way).
 */
export type MergeResult = { status: 'merged'; sha: string } | { status: 'upToDate' } | { status: 'conflict'; files: string[] };

/** The branch to merge (or main) does not exist (any more). */
export class MissingBranchError extends Error {
  constructor(readonly branch: string) {
    super(`The branch "${branch}" was not found.`);
    this.name = 'MissingBranchError';
  }
}

/** The merge was asked for while another branch than the target is checked out. Nothing was run. */
export class WrongBranchError extends Error {
  constructor(
    readonly expected: string,
    readonly actual: string | null,
  ) {
    super(`The merge has to run on ${expected}, but ${actual ?? 'no branch'} is checked out.`);
    this.name = 'WrongBranchError';
  }
}

/** The subjects of this many of the newest commits are read for the squash message. */
export const SUBJECT_LIMIT = 200;

/** The full name of a ref, so a tag or a folder with the same name can never be mistaken for the branch. */
export function fullRef(source: Pick<MergeSource, 'ref' | 'kind'>): string {
  return source.kind === 'local' ? `refs/heads/${source.ref}` : `refs/remotes/${source.ref}`;
}

/** The message of a merge commit, worded like git's own (it leaves out "into main" for main and master). */
export function defaultMergeMessage(source: Pick<MergeSource, 'ref' | 'kind'>, into: string): string {
  const what = source.kind === 'remote' ? `remote-tracking branch '${source.ref}'` : `branch '${source.ref}'`;
  return `Merge ${what}${into === 'main' || into === 'master' ? '' : ` into ${into}`}`;
}

/**
 * Merging a branch into main (functional plan 9, technical plan 3.5). Every change runs through the repository's operation queue
 * and ends with a refresh of the status and the branches:
 *
 *   merge commit  `git merge --no-ff --no-edit -m <message> <ref>`
 *   squash        `git merge --squash <ref>`, then `git commit -m <message>`
 *   abort         `git merge --abort`, or `git reset --merge` for a squash (git leaves no `MERGE_HEAD` for it)
 *
 * The merge only runs on a clean working tree and only on the branch it was asked for, so that taking it back never touches the
 * user's own unfinished work. History is never rewritten.
 */
export class MergeService {
  constructor(private readonly options: MergeServiceOptions) {}

  // -- reading ---------------------------------------------------------------------------------

  /**
   * What the dialog shows: how many commits and files the branch would bring into `into`, and the commit subjects. Review notes
   * (empty commits that only carry a comment) are not counted and do not appear in the subjects of a squash message.
   */
  async preview(repoId: string, into: string, source: MergeSource): Promise<MergePreview> {
    const { runner } = this.requireContext(repoId);
    const target = `refs/heads/${into}`;
    const ref = this.checkedRef(source);
    if ((await this.quiet(runner, ['rev-parse', '-q', '--verify', target])) === '') throw new MissingBranchError(into);
    if ((await this.quiet(runner, ['rev-parse', '-q', '--verify', ref])) === '') throw new MissingBranchError(source.ref);

    const withoutNotes = ['--invert-grep', `--grep=^${REVIEW_TRAILER}: `];
    const [count, files, subjects] = await Promise.all([
      runner.read(['rev-list', '--count', ...withoutNotes, `${target}..${ref}`]),
      runner.read(['diff', '--name-only', '-z', `${target}...${ref}`]),
      runner.read(['log', '--reverse', '--format=%s', ...withoutNotes, '-n', String(SUBJECT_LIMIT), `${target}..${ref}`]),
    ]);
    return {
      commits: Number.parseInt(count.trim(), 10) || 0,
      files: files.split('\0').filter((path) => path !== '').length,
      subjects: subjects.split('\n').filter((line) => line.trim() !== ''),
    };
  }

  /** The commit a branch is at right now, or null when it is not there (any more). Read-only. */
  async tipOf(repoId: string, source: MergeSource): Promise<string | null> {
    const { runner } = this.requireContext(repoId);
    const tip = await this.quiet(runner, ['rev-parse', '-q', '--verify', `${this.checkedRef(source)}^{commit}`]);
    return tip === '' ? null : tip;
  }

  // -- changing --------------------------------------------------------------------------------

  /**
   * Merges `source` into `into`, which has to be the branch that is checked out. `message` is the commit message of a squash.
   * Throws a GitError of kind `dirtyTree` when uncommitted changes exist (the flow parks them first), `WrongBranchError` when
   * `into` is not checked out. A merge that stops on conflicts is a result, not a failure: the files wait for the user.
   */
  async merge(repoId: string, options: { into: string; source: MergeSource; style: MergeStyle; message?: string }): Promise<MergeResult> {
    const { into, source, style } = options;
    const message = options.message?.trim() ?? '';
    if (style === 'squash' && message === '') throw new Error('A squash merge needs a commit message.');

    return this.run(repoId, this.options.labels.merge, async ({ runner, repo }) => {
      await this.options.beforeWorkingTreeChange?.(repo);
      const ref = this.checkedRef(source);

      const branch = await readCurrentBranch(runner);
      if (branch !== into) throw new WrongBranchError(into, branch);
      const before = await new StatusService(runner).read();
      if (before.mergeInProgress || before.conflicted.length > 0) throw new GitError('conflict', 'Another merge is waiting to be finished.', ['merge']);
      if (hasChanges(before)) throw new GitError('dirtyTree', 'There are uncommitted changes: commit or park them before merging.', ['merge']);
      if ((await this.quiet(runner, ['rev-parse', '-q', '--verify', ref])) === '') throw new MissingBranchError(source.ref);

      const headBefore = await this.quiet(runner, ['rev-parse', '-q', '--verify', 'HEAD']);
      const args = style === 'squash' ? ['merge', '--squash', ref] : ['merge', '--no-ff', '--no-edit', '-m', defaultMergeMessage(source, into), ref];

      // Git exits with an error code when it stops on conflicts and prints them on its standard output only, which is not always
      // a failure to simple-git: the state of the repository says what happened.
      let failure: Error | null = null;
      try {
        await runner.raw(args);
      } catch (error) {
        failure = error instanceof Error ? error : new Error(String(error));
      }
      const stopped = await new StatusService(runner).read();
      if (stopped.conflicted.length > 0 || stopped.mergeInProgress) return { status: 'conflict', files: stopped.conflicted.map((file) => file.path) };
      if (failure !== null) throw failure;

      if (style === 'squash') return this.commitSquash(runner, repo, message, headBefore);
      const headAfter = await this.quiet(runner, ['rev-parse', '-q', '--verify', 'HEAD']);
      return headAfter === headBefore ? { status: 'upToDate' } : { status: 'merged', sha: headAfter };
    });
  }

  /**
   * Takes back a merge that waits for the user: `git merge --abort` for a merge commit, `git reset --merge` for a squash. The working
   * tree was clean before the merge started, so everything goes back to how it was. Returns false when no merge waited.
   */
  async abort(repoId: string): Promise<boolean> {
    return this.run(repoId, this.options.labels.abort, async ({ runner, repo }) => {
      await this.options.beforeWorkingTreeChange?.(repo);
      return this.undo(runner, repo);
    });
  }

  // -- internals -------------------------------------------------------------------------------

  /** Commits what `git merge --squash` staged. Nothing staged means the work is in main already. */
  private async commitSquash(runner: GitCommandRunner, repo: RepoInfo, message: string, headBefore: string): Promise<MergeResult> {
    const staged = await runner.read(['diff', '--cached', '--name-only', '-z']);
    if (staged === '') {
      // Git still keeps its squash message: take it away, the working tree is clean.
      await this.undo(runner, repo);
      return { status: 'upToDate' };
    }

    try {
      const output = await runner.raw(['commit', '--cleanup=whitespace', '-m', message]);
      const headAfter = await this.quiet(runner, ['rev-parse', '-q', '--verify', 'HEAD']);
      // A hook can refuse and only say so on its standard output: that is not a commit.
      if (headAfter === '' || headAfter === headBefore) throw new GitError('unknown', output.trim() || 'git did not create the commit.', ['commit']);
      return { status: 'merged', sha: headAfter };
    } catch (error) {
      // The squashed changes stay staged when the commit fails: put the clean tree back.
      await this.undo(runner, repo).catch(() => false);
      throw error;
    }
  }

  /** `merge --abort` while a merge waits, `reset --merge` while a squash waits (git keeps `SQUASH_MSG` for it). Otherwise nothing. */
  private async undo(runner: GitCommandRunner, repo: RepoInfo): Promise<boolean> {
    if ((await new StatusService(runner).read()).mergeInProgress) {
      await runner.raw(['merge', '--abort']);
      return true;
    }
    const gitDir = await readGitDir(runner, repo.absPath);
    if (gitDir === null || !(await exists(join(gitDir, 'SQUASH_MSG')))) return false;
    await runner.raw(['reset', '--merge']);
    return true;
  }

  private checkedRef(source: MergeSource): string {
    if (source.ref === '' || source.ref.startsWith('-')) throw new MissingBranchError(source.ref);
    return fullRef(source);
  }

  private requireContext(repoId: string): NonNullable<ReturnType<RepoStore['context']>> {
    const context = this.options.store.context(repoId);
    if (!context) throw new Error(`Unknown repository "${repoId}".`);
    return context;
  }

  private async run<T>(repoId: string, label: string, work: (context: { runner: GitCommandRunner; repo: RepoInfo }) => Promise<T>): Promise<T> {
    const { store } = this.options;
    const context = this.requireContext(repoId);
    try {
      return await context.queue.run(label, () => work({ runner: context.runner, repo: context.info }));
    } finally {
      // Also after a failure: the merge may have stopped halfway.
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

async function exists(path: string): Promise<boolean> {
  try {
    await stat(path);
    return true;
  } catch {
    return false;
  }
}
