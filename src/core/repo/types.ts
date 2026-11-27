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

/**
 * What happened to a file, as git reports it:
 *
 *   added        new in the index (staged), or marked with "intent to add"
 *   modified     content changed
 *   deleted      removed
 *   renamed      moved to a new path (staged only; `originalPath` has the old one)
 *   copied       copied from another path (staged only)
 *   typeChanged  a file became a link or the other way round
 *   untracked    new file that git does not know yet
 */
export type ChangeKind = 'added' | 'modified' | 'deleted' | 'renamed' | 'copied' | 'typeChanged' | 'untracked';

/** One changed file in the staged or the unstaged list. Paths are relative to the repository, with `/` separators. */
export interface FileChange {
  path: string;
  /** The old path of a renamed or copied file, otherwise null. */
  originalPath: string | null;
  kind: ChangeKind;
}

/** The two-letter codes git uses for a file that both sides changed (`git status` "unmerged" entries). */
export const CONFLICT_CODES = ['DD', 'AU', 'UD', 'UA', 'DU', 'AA', 'UU'] as const;

export type ConflictCode = (typeof CONFLICT_CODES)[number];

/** A file with an unresolved conflict. `code` is the first letter for "ours", the second for "theirs". */
export interface ConflictedFile {
  path: string;
  code: ConflictCode;
}

/** The `# branch.*` headers of `git status`. */
export interface BranchInfo {
  /** Name of the current branch, or null when HEAD is detached. */
  head: string | null;
  /** Full commit id of HEAD, or null when the repository has no commit yet. */
  oid: string | null;
  detached: boolean;
  noCommits: boolean;
  /** Upstream branch (for example `origin/main`), or null when there is none. */
  upstream: string | null;
  /** Commits only here, or null when there is no upstream. */
  ahead: number | null;
  /** Commits only on the upstream, or null when there is no upstream. */
  behind: number | null;
}

/** What `git status` says, parsed. The Changes tab shows it. */
export interface ParsedStatus {
  branch: BranchInfo;
  /** Changes in the index, waiting for the next commit. */
  staged: FileChange[];
  /** Changes in the working copy that are not staged, including untracked files. */
  unstaged: FileChange[];
  conflicted: ConflictedFile[];
  /**
   * Folders that are repositories of their own, inside this one (`nested/`, with the trailing slash). Git
   * lists them as one untracked entry and does not look inside. Multi Git leaves them alone: they are not
   * shown as changes and never staged or deleted.
   */
  embeddedRepos: string[];
}

export interface RepoStatus extends ParsedStatus {
  /** True while a merge waits to be finished (`MERGE_HEAD` exists). */
  mergeInProgress: boolean;
}

/** Everything the store knows about one repository. Fields that later milestones fill in start as null. */
export interface RepoState {
  /** Light summary for the dropdown. Null until it was loaded. Follows the full status for the selected repository. */
  summary: RepoSummary | null;
  /** The error of the last failed summary or status read, or null. */
  summaryError: GitErrorKind | null;
  /** The full status of the repository. Null until it was read (only the selected repository is read in full). */
  status: RepoStatus | null;
  /** Names of the configured remotes. Null until loaded; an empty list means "no remote". */
  remotes: string[] | null;
  /** Name of the default branch ("main"). Filled in by the branch milestone. */
  defaultBranch: string | null;
  /** True while a merge waits to be finished. Null until the status was read. The conflict milestone adds parked-change restores. */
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
    status: null,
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
