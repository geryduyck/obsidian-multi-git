import { GitError, type GitErrorKind } from '../git/errors';

/** What kind of git failure an error is (a clash with local changes, a conflict, ...), or null when it is not a git failure. */
export function gitErrorKind(error: unknown): GitErrorKind | null {
  return error instanceof GitError ? error.kind : null;
}
