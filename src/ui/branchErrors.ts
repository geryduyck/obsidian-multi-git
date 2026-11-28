import { type BranchNameProblem, InvalidBranchNameError } from '../core/services/branchName';
import { BranchProtectedError, UnusableBranchNameError } from '../core/services/BranchService';
import { gitErrorKind } from '../core/services/errorKind';
import type { RestoreResult } from '../core/services/ParkedChangesService';
import { SwitchBlockedError } from '../core/services/SwitchFlow';
import { STRINGS } from './strings';

/** The message for a name that cannot be used, in plain language. */
export function describeNameProblem(problem: BranchNameProblem): string {
  const text = STRINGS.nameProblems;
  switch (problem.code) {
    case 'badCharacters':
      return text.badCharacters(problem.characters);
    case 'exists':
      return text.exists(problem.name);
    case 'insideExisting':
      return text.insideExisting(problem.name);
    case 'containsExisting':
      return text.containsExisting(problem.name);
    default:
      return text[problem.code];
  }
}

/** The first line of an error, without technical prefixes. */
function firstLine(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  return message.split('\n', 1)[0]?.trim() ?? '';
}

/**
 * What to tell the user when git refused a commit because it does not know who they are (no `user.name` or `user.email`): what to set and
 * where, with the command as a second hint. Null for any other error. Every flow that makes a commit says this, so it lives in one place.
 */
export function describeIdentityProblem(error: unknown): string | null {
  return gitErrorKind(error) === 'identity' ? identityMessage() : null;
}

/** The sentence about a missing name and email address: what to set and where, then the command as a hint. */
export function identityMessage(): string {
  return `${STRINGS.identity.problem} ${STRINGS.identity.hint}`;
}

/** What to tell the user when a branch operation failed: plain language for the cases we know, git's first line otherwise. */
export function describeBranchError(error: unknown): string {
  const text = STRINGS.branches.notices;
  const identity = describeIdentityProblem(error);
  if (identity !== null) return identity;
  if (error instanceof InvalidBranchNameError) return describeNameProblem(error.problem);
  if (error instanceof BranchProtectedError) return error.reason === 'default' ? text.protectedDefault(error.branch) : text.protectedCurrent(error.branch);
  if (error instanceof UnusableBranchNameError) return text.unusableName(error.branch);
  if (error instanceof SwitchBlockedError) return text.switchBlocked;
  const kind = gitErrorKind(error);
  if (kind === 'dirtyTree' || kind === 'conflict') return text.clashes;
  return firstLine(error);
}

/**
 * What follows "could not be restored yet. They are still parked." in the notice: the files that stood in the way (found before anything
 * was touched), or what git said.
 */
export function describeRestoreFailure(failure: { message: string; clash?: readonly string[] }): string {
  const clash = failure.clash ?? [];
  return clash.length > 0 ? STRINGS.branches.notices.restoreClash(clash) : failure.message;
}

/** The extra sentence after a restore that worked while earlier parked changes of the same branch still wait. Null when there are none. */
export function olderParkedNotice(branch: string, restore: RestoreResult | null | undefined): string | null {
  return restore?.status === 'restored' && restore.older !== undefined && restore.older > 0 ? STRINGS.branches.notices.olderParked(branch, restore.older) : null;
}
