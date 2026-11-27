import type { GitErrorKind } from '../git/errors';

/** A git repository found in the vault. */
export interface RepoInfo {
  /** Stable key: the vault-relative path, `''` for the vault root. */
  id: string;
  /** Display name: the folder name. */
  name: string;
  /** Vault-relative path with `/` separators, `''` for the vault root. */
  vaultPath: string;
  /** Absolute path on disk. */
  absPath: string;
}

/**
 * The light summary of a repository, enough for the repository dropdown and the branch chip:
 * what `git status --porcelain=v2 --branch -uno` says. The full status arrives with the Changes tab.
 */
export interface RepoSummary {
  /** Current branch, or null when HEAD is detached. */
  branch: string | null;
  /** True when HEAD is not on a branch. */
  detached: boolean;
  /** Short commit id of HEAD when detached, otherwise null. */
  detachedAt: string | null;
  /** True when the repository has no commit yet. */
  noCommits: boolean;
  /** True when tracked files have uncommitted changes (untracked files are not counted in this light summary). */
  dirty: boolean;
}

/** Everything the store knows about one repository. Fields that later milestones fill in start as null. */
export interface RepoState {
  /** Light summary for the dropdown. Null until it was loaded. */
  summary: RepoSummary | null;
  /** The error of the last failed summary, or null. */
  summaryError: GitErrorKind | null;
  /** Names of the configured remotes. Null until loaded; an empty list means "no remote". */
  remotes: string[] | null;
  /** Name of the default branch ("main"). Filled in by the branch milestone. */
  defaultBranch: string | null;
  /** True while a merge or a restore of parked changes waits for the user. Filled in by the conflict milestone. */
  mergeInProgress: boolean | null;
  /** When the remote was last fetched (milliseconds since 1970). Filled in by the sync milestone. */
  lastFetchedAt: number | null;
  /** Label of the operation that runs now, for the spinner tooltip. */
  busyLabel: string | null;
}

export function emptyRepoState(): RepoState {
  return {
    summary: null,
    summaryError: null,
    remotes: null,
    defaultBranch: null,
    mergeInProgress: null,
    lastFetchedAt: null,
    busyLabel: null,
  };
}

/** True when the repository has the named remote. Null when the remotes are not known yet. */
export function hasRemote(state: RepoState, remoteName: string): boolean | null {
  return state.remotes === null ? null : state.remotes.includes(remoteName);
}

/**
 * What the store as a whole shows:
 *
 *   idle           before the first scan finished
 *   ready          at least one repository is available
 *   gitMissing     git could not be started
 *   rootIsRepo     multiple mode, but the vault itself is a repository
 *   singleNotRepo  single mode, but the configured folder is not a repository
 *   noRepos        multiple mode, nothing found
 *   scanFailed     the scan itself failed (for example an unreadable vault folder)
 */
export type StorePhase = 'idle' | 'ready' | 'gitMissing' | 'rootIsRepo' | 'singleNotRepo' | 'noRepos' | 'scanFailed';
