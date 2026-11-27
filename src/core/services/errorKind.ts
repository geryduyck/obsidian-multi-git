import { GitError, type GitErrorKind } from '../git/errors';

/** The kinds of git failure, for the user interface (which may not import from `core/git` itself). */
export type { GitErrorKind } from '../git/errors';

/** What kind of git failure an error is (a clash with local changes, a conflict, ...), or null when it is not a git failure. */
export function gitErrorKind(error: unknown): GitErrorKind | null {
  return error instanceof GitError ? error.kind : null;
}

/** What the "Show details" dialog needs from a failed git command: the kind, what git printed and the arguments that were run. */
export interface GitErrorDetails {
  kind: GitErrorKind;
  /** Raw text git (or the process layer) reported, untouched. */
  stderr: string;
  /** The arguments that were passed to git (never includes the path of the git program). */
  args: readonly string[];
}

/** The raw details of a failed git command, or null when the error is not one. */
export function gitErrorDetails(error: unknown): GitErrorDetails | null {
  return error instanceof GitError ? { kind: error.kind, stderr: error.stderr, args: error.args } : null;
}
