import type { GitCommandRunner } from './GitRunner';

const HEADS = 'refs/heads/';

/**
 * The name of the branch HEAD is on, or null on a detached HEAD (or when git cannot say).
 *
 * The full ref is read and the prefix is cut off here: `symbolic-ref --short` answers `heads/v1` when a tag is also called `v1`,
 * because it only shortens to a name that is unambiguous.
 */
export async function readCurrentBranch(runner: GitCommandRunner): Promise<string | null> {
  try {
    const ref = (await runner.read(['symbolic-ref', '-q', 'HEAD'])).trim();
    return ref.startsWith(HEADS) && ref.length > HEADS.length ? ref.slice(HEADS.length) : null;
  } catch {
    return null;
  }
}
