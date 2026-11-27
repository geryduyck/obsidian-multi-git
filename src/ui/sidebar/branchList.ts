import type { LocalBranch } from '../../core/repo/types';
import { STRINGS } from '../strings';

/** Main pinned on top, then the branches with the most recent commit first (name order for equal dates). */
export function orderBranches(branches: readonly LocalBranch[], defaultBranch: string | null): LocalBranch[] {
  return [...branches].sort((a, b) => {
    if (a.name === defaultBranch) return -1;
    if (b.name === defaultBranch) return 1;
    return b.date - a.date || a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' });
  });
}

/** "3 ahead of main, 1 behind". Null for main itself and when it is not known. */
export function describeVersusMain(branch: LocalBranch, main: string | null): string | null {
  const text = STRINGS.branches;
  if (main === null || branch.name === main || branch.aheadOfDefault === null || branch.behindDefault === null) return null;
  const { aheadOfDefault: ahead, behindDefault: behind } = branch;
  if (ahead > 0 && behind > 0) return `${text.aheadOfMain(ahead, main)}, ${text.behindMain(behind)}`;
  if (ahead > 0) return text.aheadOfMain(ahead, main);
  if (behind > 0) return text.behindMainAlone(behind, main);
  return text.sameAsMain(main);
}

/** "1 outgoing, 2 incoming" compared with the upstream. Null when there is no upstream (nothing to say). */
export function describeUpstream(branch: LocalBranch): string | null {
  const text = STRINGS.branches;
  if (branch.upstreamGone) return text.upstreamGone;
  if (branch.upstream === null || branch.ahead === null || branch.behind === null) return null;
  if (branch.ahead === 0 && branch.behind === 0) return text.upstreamInSync;
  return text.upstreamCounts(branch.ahead, branch.behind);
}
