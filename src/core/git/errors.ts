/**
 * What went wrong with a git command, in the terms the user interface cares about.
 *
 *   auth            git could not log in to the remote
 *   nonFastForward  the push was rejected because the remote has newer work
 *   noUpstream      the current branch does not track a remote branch
 *   conflict        a merge, pull or restore stopped on conflicts
 *   dirtyTree       uncommitted changes stand in the way
 *   notARepo        the folder is not a git repository (or no longer exists)
 *   noRemote        the remote does not exist (or the address it points to has no repository)
 *   timeout         the command stopped answering and was cancelled
 *   network         the remote could not be reached (no internet, unknown host, connection refused)
 *   identity        git does not know who the user is (`user.name` or `user.email` is not set), so it cannot make a commit
 *   gitMissing      the git program could not be started
 *   unknown         anything else: the raw stderr is the only explanation
 */
export type GitErrorKind =
  | 'auth'
  | 'nonFastForward'
  | 'noUpstream'
  | 'conflict'
  | 'dirtyTree'
  | 'notARepo'
  | 'noRemote'
  | 'timeout'
  | 'network'
  | 'identity'
  | 'gitMissing'
  | 'unknown';

/** A failed git command. Keeps the raw stderr so a "Show details" dialog can display it. */
export class GitError extends Error {
  readonly kind: GitErrorKind;
  /** Raw text git (or the process layer) reported, untouched. */
  readonly stderr: string;
  /** The arguments that were passed to git (never includes the binary path). */
  readonly args: readonly string[];

  constructor(kind: GitErrorKind, stderr: string, args: readonly string[] = [], options?: { cause?: unknown }) {
    super(firstLine(stderr) || `git failed (${kind})`, options);
    this.name = 'GitError';
    this.kind = kind;
    this.stderr = stderr;
    this.args = args;
  }
}

function firstLine(text: string): string {
  return text.trim().split(/\r?\n/, 1)[0] ?? '';
}

/**
 * The one place that turns git's output into a GitError kind. Git runs with `LC_ALL=C`, so the
 * messages are the English ones. The checks run in this order: the first match wins, so a more
 * specific situation (a conflict) is never mistaken for a general one (a dirty tree).
 */
const KIND_PATTERNS: readonly (readonly [GitErrorKind, RegExp])[] = [
  ['gitMissing', /\bspawn .*\b(?:ENOENT|EACCES|EPERM)\b|\bgit: command not found\b|xcode-select: (?:note|error)|No developer tools were found/i],
  ['timeout', /block timeout reached|\btimed out\b|\bETIMEDOUT\b/i],
  ['notARepo', /not a git repository|Cannot use simple-git on a directory that does not exist/i],
  // Any command that makes a commit (also a merge commit, a stash or a pull that merges) stops like this without `user.name` and `user.email`.
  ['identity', /Please tell me who you are|(?:Author|Committer) identity unknown|unable to auto-detect email address|empty ident name/i],
  [
    'conflict',
    /CONFLICT \(|Automatic merge failed|Merge conflict in|unmerged files|You have not concluded your merge|Exiting because of an unresolved conflict|Exiting because of unfinished merge/i,
  ],
  [
    'dirtyTree',
    /Your local changes to the following files would be overwritten|would be overwritten by (?:merge|checkout)|Please commit your changes or stash them|You have unstaged changes|You have uncommitted changes|Please move or remove them before you/i,
  ],
  ['nonFastForward', /\(non-fast-forward\)|\(fetch first\)|Updates were rejected because/i],
  [
    'noUpstream',
    /has no upstream branch|no tracking information for the current branch|no upstream configured|There is no tracking information|couldn't find remote ref|but no such ref was fetched/i,
  ],
  [
    'noRemote',
    /No such remote|does not appear to be a git repository|No configured push destination|No remote repository specified|No remote configured|repository '[^']*' not found|Repository not found|The requested URL returned error: 404/i,
  ],
  [
    'auth',
    /Authentication failed|could not read (?:Username|Password)|terminal prompts disabled|Permission denied \((?:publickey|keyboard-interactive)|Permission denied, please try again|Host key verification failed|Invalid username or password|HTTP Basic: Access denied|password authentication was removed|The requested URL returned error: (?:401|403)|Access denied/i,
  ],
  [
    'network',
    /Could not resolve host|Could not resolve hostname|Failed to connect to|Connection refused|Network is unreachable|No route to host|Recv failure|Connection reset|Temporary failure in name resolution|nodename nor servname provided/i,
  ],
];

/** Maps the text of a failed git command to a kind. Anything unrecognised is `unknown`. */
export function classifyGitFailure(stderr: string): GitErrorKind {
  for (const [kind, pattern] of KIND_PATTERNS) {
    if (pattern.test(stderr)) return kind;
  }
  return 'unknown';
}

/** The shape of the errors simple-git throws that matters here: a message and, for its plugins, the plugin name. */
interface ProcessErrorLike {
  message?: unknown;
  plugin?: unknown;
  code?: unknown;
}

/** Turns anything thrown while running git into a GitError. A GitError passes through unchanged. */
export function toGitError(error: unknown, args: readonly string[] = []): GitError {
  if (error instanceof GitError) return error;

  const like: ProcessErrorLike = typeof error === 'object' && error !== null ? error : {};
  const text = typeof like.message === 'string' ? like.message : typeof error === 'string' ? error : 'git failed';

  let kind = classifyGitFailure(text);
  if (like.plugin === 'timeout') kind = 'timeout';
  if (like.code === 'ENOENT' || like.code === 'EACCES') kind = 'gitMissing';

  return new GitError(kind, text, args, { cause: error });
}
