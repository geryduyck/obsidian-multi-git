import { ReviewBranchGoneError, ReviewIdentityError, ReviewMovedError } from '../core/services/ReviewService';
import { STRINGS } from './strings';

/**
 * The sentence for a problem that only reviews have (git cannot sign a note, the branch is gone, the branch kept moving), in plain
 * words. Null for every other error: those are told the way a failed fetch or push is told.
 */
export function describeReviewProblem(error: unknown): string | null {
  const text = STRINGS.reviews.notices;
  if (error instanceof ReviewIdentityError) {
    if (error.missing.length > 1) return text.identityBoth;
    return error.missing[0] === 'name' ? text.identityName : text.identityEmail;
  }
  if (error instanceof ReviewBranchGoneError) return text.branchGone(error.branch);
  if (error instanceof ReviewMovedError) return text.branchMoved(error.branch);
  return null;
}
