import { lstat, realpath, rmdir, unlink } from 'node:fs/promises';
import { dirname } from 'node:path';

import type { GitCommandRunner } from '../git/GitRunner';
import { resolveInsideRepo } from './safePath';
import type { RepoInfo } from './types';

/** `--literal-pathspecs` makes git read every path as a plain name: a file called `*.md` is that file, not a pattern. */
const LITERAL = '--literal-pathspecs';

/** Paths per git call, so a huge list cannot exceed the command line limit. */
const PATHS_PER_CALL = 100;

async function quiet(runner: GitCommandRunner, args: readonly string[]): Promise<string> {
  try {
    return await runner.read(args);
  } catch {
    return '';
  }
}

/** The new (untracked) files a parked copy holds. They live in the third parent of the stash commit; a copy without any has no third parent. */
export async function stashUntrackedFiles(runner: GitCommandRunner, stashSha: string): Promise<string[]> {
  return (await quiet(runner, ['ls-tree', '-r', '--name-only', '-z', `${stashSha}^3`])).split('\0').filter(Boolean);
}

/** The paths of `paths` that git tracks (they are in the index). */
export async function trackedAmong(runner: GitCommandRunner, paths: readonly string[]): Promise<Set<string>> {
  const tracked = new Set<string>();
  for (let i = 0; i < paths.length; i += PATHS_PER_CALL) {
    const output = await quiet(runner, [LITERAL, 'ls-files', '-z', '--', ...paths.slice(i, i + PATHS_PER_CALL)]);
    for (const path of output.split('\0')) if (path !== '') tracked.add(path);
  }
  return tracked;
}

/** True when something is at the path already: a file, a folder or a link. */
export async function existsInRepo(repo: RepoInfo, repoPath: string): Promise<boolean> {
  try {
    await lstat(await resolveInsideRepo(repo.absPath, repoPath));
    return true;
  } catch {
    // Not there (or its folder is not): nothing is in the way.
    return false;
  }
}

/** Deletes one plain file that git does not track, and the folders that were left empty. Returns false when the path is not a plain file inside the repository. */
export async function removeNewFile(repo: RepoInfo, repoPath: string): Promise<boolean> {
  try {
    const target = await resolveInsideRepo(repo.absPath, repoPath);
    const info = await lstat(target);
    if (!info.isFile() && !info.isSymbolicLink()) return false;
    await unlink(target);

    // The folders the new file lived in go too while they are empty (`rmdir` refuses a folder that holds anything).
    const root = await realpath(repo.absPath);
    for (let folder = dirname(target); folder.length > root.length && folder.startsWith(root); folder = dirname(folder)) {
      try {
        await rmdir(folder);
      } catch {
        break;
      }
    }
    return true;
  } catch {
    return false;
  }
}

/**
 * Removes the new files that a restore of parked changes brought along (git leaves them behind when the restore does not go through),
 * but only the ones git does not track. Returns the files that were removed.
 */
export async function removeUntrackedFiles(runner: GitCommandRunner, repo: RepoInfo, paths: readonly string[]): Promise<string[]> {
  const tracked = await trackedAmong(runner, paths);
  const removed: string[] = [];
  for (const path of paths) {
    if (tracked.has(path)) continue;
    if (await removeNewFile(repo, path)) removed.push(path);
  }
  return removed;
}
