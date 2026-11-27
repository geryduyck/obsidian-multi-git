import type { BranchInfo, RepoState, RepoStatus, RepoSummary } from './types';

/** How many different files have changes: a file that is both staged and changed again counts once. */
export function countChangedFiles(status: Pick<RepoStatus, 'staged' | 'unstaged' | 'conflicted'>): number {
  const paths = new Set<string>();
  for (const file of status.staged) paths.add(file.path);
  for (const file of status.unstaged) paths.add(file.path);
  for (const file of status.conflicted) paths.add(file.path);
  return paths.size;
}

/** True when there is anything to commit or to look at: staged, changed, untracked or conflicted files. */
export function hasChanges(status: Pick<RepoStatus, 'staged' | 'unstaged' | 'conflicted'>): boolean {
  return status.staged.length > 0 || status.unstaged.length > 0 || status.conflicted.length > 0;
}

/**
 * The light summary of a repository, derived from its full status. Unlike the cheap summary of the
 * dropdown (tracked files only), this one counts new files too.
 */
export function summaryFromStatus(status: RepoStatus): RepoSummary {
  const { branch } = status;
  return {
    branch: branch.head,
    detached: branch.detached,
    detachedAt: branch.detached && branch.oid ? branch.oid.slice(0, 7) : null,
    noCommits: branch.noCommits,
    dirty: hasChanges(status),
  };
}

/** What HEAD points to, as one string: the commit and the branch. A change of either means "something happened outside". */
export function headKey(branch: Pick<BranchInfo, 'oid' | 'head'>): string {
  return `${branch.oid ?? '(initial)'}|${branch.head ?? '(detached)'}`;
}

/**
 * True when the current branch is the shared main branch. The branch milestone fills in the real
 * default branch; until then `main` and `master` count.
 */
export function isOnDefaultBranch(state: Pick<RepoState, 'defaultBranch'>, branch: string | null): boolean {
  if (branch === null) return false;
  if (state.defaultBranch !== null) return branch === state.defaultBranch;
  return branch === 'main' || branch === 'master';
}
