import { type BranchNameProblem, InvalidBranchNameError } from '../core/services/branchName';
import { BranchProtectedError, UnusableBranchNameError } from '../core/services/BranchService';
import { gitErrorKind } from '../core/services/errorKind';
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

/** What to tell the user when a branch operation failed: plain language for the cases we know, git's first line otherwise. */
export function describeBranchError(error: unknown): string {
  const text = STRINGS.branches.notices;
  if (error instanceof InvalidBranchNameError) return describeNameProblem(error.problem);
  if (error instanceof BranchProtectedError) return error.reason === 'default' ? text.protectedDefault(error.branch) : text.protectedCurrent(error.branch);
  if (error instanceof UnusableBranchNameError) return text.unusableName(error.branch);
  if (error instanceof SwitchBlockedError) return text.switchBlocked;
  const kind = gitErrorKind(error);
  if (kind === 'dirtyTree' || kind === 'conflict') return text.clashes;
  return firstLine(error);
}
