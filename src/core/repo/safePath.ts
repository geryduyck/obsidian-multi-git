import { realpath } from 'node:fs/promises';
import { basename, dirname, isAbsolute, relative, resolve, sep } from 'node:path';

/** A path that is not a plain file path inside the repository. */
export class UnsafePathError extends Error {
  constructor(readonly repoPath: string) {
    super(`The path "${repoPath}" is not inside the repository.`);
    this.name = 'UnsafePathError';
  }
}

/**
 * The absolute path of a repository-relative path, checked on the way (technical plan 6, rule 8): it must
 * be a relative path without `.` or `..` steps, must not touch the `.git` folder, and the folder it lives
 * in must really be inside the repository once links are followed. The last part is not followed, so a
 * link is a thing of its own. Throws `UnsafePathError` otherwise. The file itself does not have to exist.
 */
export async function resolveInsideRepo(repoAbsPath: string, repoPath: string): Promise<string> {
  const segments = repoPath.split('/');
  const plain = repoPath !== '' && !repoPath.includes('\0') && !repoPath.includes('\\') && !isAbsolute(repoPath) && !/^[A-Za-z]:/.test(repoPath);
  if (!plain || segments.some((segment) => segment === '' || segment === '.' || segment === '..' || segment === '.git')) {
    throw new UnsafePathError(repoPath);
  }

  const target = resolve(repoAbsPath, repoPath);
  let folder: string;
  let root: string;
  try {
    root = await realpath(repoAbsPath);
    folder = await realpath(dirname(target));
  } catch {
    // The folder is gone: there is nothing to read or delete.
    throw new UnsafePathError(repoPath);
  }
  const fromRoot = relative(root, folder);
  if (fromRoot === '..' || fromRoot.startsWith(`..${sep}`) || isAbsolute(fromRoot)) throw new UnsafePathError(repoPath);
  return resolve(folder, basename(target));
}
