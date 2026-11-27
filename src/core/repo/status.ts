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

/**
 * True when a merge, a conflict, the restore of parked changes or a squash merge waits for the user's decisions. The branch must not
 * change under it, and nothing else may start a merge. `state` is what the store knows (a squash merge has no `MERGE_HEAD`, so only
 * its state in the store says that it waits for its commit).
 */
export function waitsForDecisions(
  status: Pick<RepoStatus, 'conflicted' | 'mergeInProgress'>,
  state: Pick<RepoState, 'parkedRestore' | 'mergeState'> | undefined,
): boolean {
  return status.conflicted.length > 0 || status.mergeInProgress || state?.parkedRestore != null || state?.mergeState?.squash !== undefined;
}

/** What HEAD points to, as one string: the commit and the branch. A change of either means "something happened outside". */
export function headKey(branch: Pick<BranchInfo, 'oid' | 'head'>): string {
  return `${branch.oid ?? '(initial)'}|${branch.head ?? '(detached)'}`;
}

/**
 * True when `branch` is the shared main branch of the repository: the default branch that the branch
 * service detected (functional plan 1.1, "main, whatever its real name"). False while it is not known yet.
 */
export function isOnDefaultBranch(state: Pick<RepoState, 'defaultBranch'>, branch: string | null): boolean {
  return branch !== null && state.defaultBranch !== null && branch === state.defaultBranch;
}
