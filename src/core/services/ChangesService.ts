import { lstat, unlink } from 'node:fs/promises';

import { GitError } from '../git/errors';
import type { GitCommandRunner } from '../git/GitRunner';
import type { RepoStore } from '../repo/RepoStore';
import { resolveInsideRepo } from '../repo/safePath';
import type { FileChange, RepoInfo } from '../repo/types';
import { StatusService } from './StatusService';

/** Short names of the operations, shown while one runs. They live in the strings file and are passed in. */
export interface ChangesLabels {
  stage: string;
  unstage: string;
  discard: string;
  commit: string;
}

export interface ChangesServiceOptions {
  store: RepoStore;
  labels: ChangesLabels;
  /**
   * Runs before the working tree or the index is read for a change: the plugin saves the open notes of
   * the repository there (`EditorFlush`), so git sees what the user sees.
   */
  beforeWorkingTreeChange?: (repo: RepoInfo) => Promise<void>;
}

/** What `discard` did. `skipped` are files whose state had changed since the list was drawn, or that must not be touched. */
export interface DiscardResult {
  restored: string[];
  deleted: string[];
  skipped: string[];
}

export interface CommitResult {
  /** Short id of the new commit. */
  sha: string;
}

/** The commit message is empty (or only white space). Nothing was run. */
export class EmptyCommitMessageError extends Error {
  constructor() {
    super('The commit message is empty.');
    this.name = 'EmptyCommitMessageError';
  }
}

/** Nothing is staged, so there is nothing to commit. */
export class NothingToCommitError extends Error {
  constructor() {
    super('There is nothing to commit.');
    this.name = 'NothingToCommitError';
  }
}

/** Paths per git call, so a huge selection cannot exceed the command line limit. */
const PATHS_PER_CALL = 100;

/**
 * `--literal-pathspecs` makes git read every path as a plain name: a file called `*.md` or `a[1].md`
 * is that file, not a pattern.
 */
const LITERAL = '--literal-pathspecs';

function chunk<T>(items: readonly T[], size: number): T[][] {
  const parts: T[][] = [];
  for (let i = 0; i < items.length; i += size) parts.push(items.slice(i, i + size));
  return parts;
}

function unique(items: readonly string[]): string[] {
  return [...new Set(items)];
}

/** The paths a change touches: the file itself and, for a rename, the place it came from. */
function pathsOf(files: readonly FileChange[]): string[] {
  return unique(files.flatMap((file) => (file.originalPath !== null ? [file.path, file.originalPath] : [file.path])));
}

/** Line endings of the text area become `\n`, white space around the message goes. */
function cleanMessage(message: string): string {
  return message.replace(/\r\n?/g, '\n').trim();
}

/**
 * Everything that changes the index or the working copy for the Changes tab (functional plan 6):
 * stage, unstage, discard and commit. Each operation runs through the repository's `OperationQueue`
 * and ends with a refresh of the status, also when it failed halfway.
 */
export class ChangesService {
  constructor(private readonly options: ChangesServiceOptions) {}

  /** Adds files to the next commit (`git add`). A deleted file stages its deletion. */
  async stage(repoId: string, files: readonly FileChange[]): Promise<void> {
    const paths = unique(files.map((file) => file.path));
    if (paths.length === 0) return;
    await this.run(repoId, this.options.labels.stage, async ({ runner, repo }) => {
      await this.options.beforeWorkingTreeChange?.(repo);
      for (const part of chunk(paths, PATHS_PER_CALL)) await runner.raw([LITERAL, 'add', '--', ...part]);
    });
  }

  /** Takes files out of the next commit again. Their changes stay in the working copy. */
  async unstage(repoId: string, files: readonly FileChange[]): Promise<void> {
    const paths = pathsOf(files);
    if (paths.length === 0) return;
    await this.run(repoId, this.options.labels.unstage, async ({ runner }) => {
      const withCommits = await this.hasCommits(runner);
      for (const part of chunk(paths, PATHS_PER_CALL)) await this.unstagePaths(runner, withCommits, part);
    });
  }

  /** Adds every change, new files included, to the next commit. Repositories inside the repository are left out. */
  async stageAll(repoId: string): Promise<void> {
    await this.run(repoId, this.options.labels.stage, async ({ runner, repo }) => {
      await this.options.beforeWorkingTreeChange?.(repo);
      await this.addEverything(runner);
    });
  }

  /** Takes everything out of the next commit. */
  async unstageAll(repoId: string): Promise<void> {
    await this.run(repoId, this.options.labels.unstage, async ({ runner }) => {
      await this.unstagePaths(runner, await this.hasCommits(runner), ['.']);
    });
  }

  /**
   * Throws the changes of the listed files away (functional plan 6.1). Only unstaged changes are
   * affected, and the list is checked against a fresh status first:
   *
   *   - tracked files get their working copy back from the index (`git restore`);
   *   - untracked files are deleted one by one, after checking that git still reports them as
   *     untracked and that they are plain files inside the repository. Folders are never removed.
   *
   * Callers confirm with the user first and save the open notes (`beforeWorkingTreeChange`).
   */
  async discard(repoId: string, files: readonly FileChange[]): Promise<DiscardResult> {
    return this.run(repoId, this.options.labels.discard, async ({ runner, repo }) => {
      await this.options.beforeWorkingTreeChange?.(repo);

      const fresh = new Map((await new StatusService(runner).read()).unstaged.map((file) => [file.path, file.kind]));
      const tracked: string[] = [];
      const untracked: string[] = [];
      const skipped: string[] = [];
      for (const file of files) {
        const current = fresh.get(file.path);
        if (current === undefined || (file.kind === 'untracked') !== (current === 'untracked')) skipped.push(file.path);
        // A file marked "intent to add" has an empty copy in the index: restoring it would empty the file.
        // Git shows such a file as added, or as renamed or copied when it matches a file that is gone or still there.
        else if (current === 'added' || current === 'renamed' || current === 'copied') skipped.push(file.path);
        else if (current === 'untracked') untracked.push(file.path);
        else tracked.push(file.path);
      }

      for (const part of chunk(unique(tracked), PATHS_PER_CALL)) await runner.raw([LITERAL, 'restore', '--worktree', '--', ...part]);

      const deleted: string[] = [];
      for (const path of unique(untracked)) {
        if (await this.deleteUntrackedFile(repo, path)) deleted.push(path);
        else skipped.push(path);
      }
      return { restored: unique(tracked), deleted, skipped };
    });
  }

  /** Commits what is staged. The message may have several lines. */
  async commit(repoId: string, message: string): Promise<CommitResult> {
    const text = cleanMessage(message);
    if (text === '') throw new EmptyCommitMessageError();
    return this.run(repoId, this.options.labels.commit, async ({ runner, repo }) => {
      await this.options.beforeWorkingTreeChange?.(repo);
      return this.commitStaged(runner, text);
    });
  }

  /** Stages every change and commits it, as one operation. */
  async stageAllAndCommit(repoId: string, message: string): Promise<CommitResult> {
    const text = cleanMessage(message);
    if (text === '') throw new EmptyCommitMessageError();
    return this.run(repoId, this.options.labels.commit, async ({ runner, repo }) => {
      await this.options.beforeWorkingTreeChange?.(repo);
      await this.addEverything(runner);
      return this.commitStaged(runner, text);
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
      await store.refreshStatus(repoId);
    }
  }

  /**
   * `git add -A`, except for folders that are repositories of their own: adding one would record it as a
   * link to another repository, which is never what the user wants from "Stage all".
   */
  private async addEverything(runner: GitCommandRunner): Promise<void> {
    const { embeddedRepos } = await new StatusService(runner).read();
    if (embeddedRepos.length === 0) {
      await runner.raw(['add', '-A']);
      return;
    }
    const skipped = embeddedRepos.map((path) => `:(exclude,literal)${path.replace(/\/$/, '')}`);
    await runner.raw(['add', '-A', '--', '.', ...skipped]);
  }

  private async hasCommits(runner: GitCommandRunner): Promise<boolean> {
    return (await this.quiet(runner, ['rev-parse', '-q', '--verify', 'HEAD'])) !== '';
  }

  /** `git restore --staged` needs a commit to restore from. Before the first commit the files are removed from the index instead. */
  private async unstagePaths(runner: GitCommandRunner, withCommits: boolean, paths: readonly string[]): Promise<void> {
    if (withCommits) await runner.raw([LITERAL, 'restore', '--staged', '--', ...paths]);
    else await runner.raw([LITERAL, 'rm', '-r', '--cached', '-q', '--ignore-unmatch', '--', ...paths]);
  }

  private async commitStaged(runner: GitCommandRunner, message: string): Promise<CommitResult> {
    const merging = (await this.quiet(runner, ['rev-parse', '-q', '--verify', 'MERGE_HEAD'])) !== '';
    if (!merging && (await runner.read(['diff', '--cached', '--name-only', '-z'])).replace(/\0/g, '') === '') throw new NothingToCommitError();

    const before = await this.quiet(runner, ['rev-parse', '-q', '--verify', 'HEAD']);
    const args = ['commit', '-m', message];
    const output = await runner.raw(args);
    const after = await this.quiet(runner, ['rev-parse', '-q', '--verify', 'HEAD']);
    // git can refuse (for example a hook) and only say so on stdout: that is not a commit.
    if (after === '' || after === before) throw new GitError('unknown', output.trim() || 'git did not create a commit.', ['commit']);
    return { sha: after.slice(0, 7) };
  }

  /** Deletes one untracked file. Returns false when the path is not a plain file inside the repository. */
  private async deleteUntrackedFile(repo: RepoInfo, repoPath: string): Promise<boolean> {
    try {
      const target = await resolveInsideRepo(repo.absPath, repoPath);
      const info = await lstat(target);
      // A folder (for example a repository inside this one) is never removed, a link is removed as a link.
      if (!info.isFile() && !info.isSymbolicLink()) return false;
      await unlink(target);
      return true;
    } catch {
      return false;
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

/** What the Changes tab uses of the service. Tests supply a fake. */
export type ChangesApi = Pick<ChangesService, 'stage' | 'unstage' | 'stageAll' | 'unstageAll' | 'discard' | 'commit' | 'stageAllAndCommit'>;
