import type { MergeState } from '../conflicts/mergeContext';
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

/** A local branch, with what the Branches tab shows about it. */
export interface LocalBranch {
  name: string;
  /** Full commit id of the tip. */
  sha: string;
  /** Short name of the upstream branch (`origin/feature/x`), or null when there is none. */
  upstream: string | null;
  /** Commits not yet on the upstream. Null when there is no upstream, or it is gone. */
  ahead: number | null;
  /** Commits on the upstream that are not here yet. Null when there is no upstream, or it is gone. */
  behind: number | null;
  /** True when the upstream branch was removed from the remote (after a fetch with pruning). */
  upstreamGone: boolean;
  /** Date of the last commit, in seconds since 1970. */
  date: number;
  /** True for the branch HEAD is on. */
  current: boolean;
  /** Commits that are on this branch and not on the default branch. Null for the default branch itself and when unknown. */
  aheadOfDefault: number | null;
  /** Commits that are on the default branch and not on this branch. Null for the default branch itself and when unknown. */
  behindDefault: number | null;
}

/** A branch of the remote, as the last fetch left it. */
export interface RemoteBranch {
  remote: string;
  /** Name without the remote (`feature/x` for `origin/feature/x`). */
  name: string;
  /** Full commit id of the tip. */
  sha: string;
  /** Date of the last commit, in seconds since 1970. */
  date: number;
}

/** All branches of a repository, read with one `git for-each-ref` call. */
export interface BranchListing {
  local: LocalBranch[];
  remote: RemoteBranch[];
  /** Names of local branches the user was on recently, newest first (from the reflog). */
  recent: string[];
}

/** Changes that were put aside (stashed) for one branch. */
export interface ParkedEntry {
  /** The branch the changes belong to, or a `(detached at ...)` label. */
  branch: string;
  /** Commit id of the stash. Stays the same while the stash list shifts. */
  sha: string;
}

/**
 * Set when restoring parked changes ended in a conflict. The stash stays in the list until the user finishes
 * the restore (the stash is dropped) or cancels it (the stash stays parked).
 */
export interface ParkedRestoreState {
  branch: string;
  /** Commit id of the stash that is being restored. */
  sha: string;
  /** Files that have conflicts (relative to the repository). */
  files: string[];
}

/** What reading the branches of a repository returns: the list, the default branch and the parked changes. */
export interface BranchSnapshot {
  listing: BranchListing;
  defaultBranch: string | null;
  parked: ParkedEntry[];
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
  /** Name of the default branch ("main", whatever its real name). Null until the branches were read. */
  defaultBranch: string | null;
  /** Local and remote branches. Null until they were read (only the selected repository is read). */
  branches: BranchListing | null;
  /** Parked changes per branch. Empty until they were read. */
  parked: ParkedEntry[];
  /** Set while parked changes that came back with a conflict wait for a decision. Null otherwise. */
  parkedRestore: ParkedRestoreState | null;
  /** True while a merge waits to be finished. Null until the status was read. */
  mergeInProgress: boolean | null;
  /**
   * The merge or restore that waits for the user's decisions: where it came from, what its sides are called and what
   * happens once it is finished. Null when nothing waits. The conflict banner shows it.
   */
  mergeState: MergeState | null;
  /**
   * When the remote was last fetched (milliseconds since 1970): the modification time of `.git/FETCH_HEAD`, so a
   * fetch made in a terminal counts, or the time of the last fetch of this session when there is no `FETCH_HEAD`.
   * Null when it is not known.
   */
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
    branches: null,
    parked: [],
    parkedRestore: null,
    mergeInProgress: null,
    mergeState: null,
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
