import { stat } from 'node:fs/promises';
import { join, resolve } from 'node:path';

import type { GitCommandRunner } from './GitRunner';

/**
 * The real git folder of a repository, as an absolute path. In a linked worktree or a submodule `.git` is a file
 * that points elsewhere, so the folder is asked from git. Null when git cannot say.
 */
export async function readGitDir(runner: GitCommandRunner, repoPath: string): Promise<string | null> {
  try {
    const output = (await runner.read(['rev-parse', '--git-dir'])).trim();
    // `--git-dir` prints a path relative to the repository (`.git`) or an absolute one: `resolve` handles both.
    return output === '' ? null : resolve(repoPath, output);
  } catch {
    return null;
  }
}

/**
 * When the remote was last fetched, in milliseconds since 1970: the modification time of `FETCH_HEAD`, which every
 * fetch rewrites (so a fetch made in a terminal counts too). Null when there is no `FETCH_HEAD`.
 */
export async function readFetchHeadTime(gitDir: string): Promise<number | null> {
  try {
    return Math.floor((await stat(join(gitDir, 'FETCH_HEAD'))).mtimeMs);
  } catch {
    return null;
  }
}
