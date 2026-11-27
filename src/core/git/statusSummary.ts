import type { RepoSummary } from '../repo/types';

/** The command that produces the input of `parseStatusSummary`. Tracked files only, so it stays fast in large repositories. */
export const STATUS_SUMMARY_ARGS = ['status', '--porcelain=v2', '--branch', '-uno'] as const;

/**
 * Reads the output of `git status --porcelain=v2 --branch -uno` (technical plan 3.8).
 *
 *   # branch.oid <sha>|(initial)
 *   # branch.head <name>|(detached)
 *   1 .M N... ...        any other line is a changed file
 */
export function parseStatusSummary(output: string): RepoSummary {
  let branch: string | null = null;
  let detached = false;
  let noCommits = false;
  let oid: string | null = null;
  let dirty = false;

  for (const line of output.split('\n')) {
    if (line === '') continue;
    if (line.startsWith('# branch.oid ')) {
      oid = line.slice('# branch.oid '.length).trim();
      noCommits = oid === '(initial)';
    } else if (line.startsWith('# branch.head ')) {
      const head = line.slice('# branch.head '.length).trim();
      if (head === '(detached)') detached = true;
      else branch = head;
    } else if (!line.startsWith('#')) {
      dirty = true;
    }
  }

  return {
    branch,
    detached,
    detachedAt: detached && oid && oid !== '(initial)' ? oid.slice(0, 7) : null,
    noCommits,
    dirty,
  };
}
