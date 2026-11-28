import type { MergeOutcome } from '../services/MergeFlow';
import type { RestoreResult } from '../services/ParkedChangesService';

/**
 * Where a conflict comes from (technical plan 3.5, "Mine and theirs per context"):
 *
 *   pull           a pull brought in the upstream branch
 *   merge          a branch is merged into the main branch (also an approved review)
 *   parkedRestore  parked changes came back onto their branch and clash with it
 *   external       a merge that was started outside Multi Git (a terminal, another tool)
 *   otherOperation git is in the middle of something else that was started outside Multi Git (a cherry-pick, a revert, a history
 *                  rewrite, a stash applied in a terminal). Its conflicts are shown, but only the tool that started it can settle them:
 *                  in some of these operations git swaps what "ours" and "theirs" mean, so a choice made here could keep the wrong side
 */
export type MergeContext = 'pull' | 'merge' | 'parkedRestore' | 'external' | 'otherOperation';

/** What one side of a conflict is, in words the user interface turns into text. */
export type SideKind =
  | 'currentBranch'
  | 'upstreamBranch'
  | 'mainBranch'
  | 'mergedBranch'
  | 'branchAsCommitted'
  | 'parkedChanges'
  | 'namedBranch';

/**
 * The label table of technical plan 3.5: for every context, what "mine" (git's `--ours`) and "theirs" (`--theirs`) are.
 * The wording is generated from this table and the names in `MergeState`; no screen spells a side out by itself.
 */
export const SIDE_TABLE: Readonly<Record<MergeContext, { mine: SideKind; theirs: SideKind }>> = {
  pull: { mine: 'currentBranch', theirs: 'upstreamBranch' },
  merge: { mine: 'mainBranch', theirs: 'mergedBranch' },
  parkedRestore: { mine: 'branchAsCommitted', theirs: 'parkedChanges' },
  external: { mine: 'currentBranch', theirs: 'namedBranch' },
  // Never shown: no choice between the sides is offered for an operation that was started elsewhere.
  otherOperation: { mine: 'currentBranch', theirs: 'namedBranch' },
};

/** What a flow can ask for after a merge ended: a report the user interface turns into a notice. */
export interface MergeFollowUp {
  /** The parked changes of a branch were brought back (or tried to be) after the merge. */
  restore?: { branch: string; result: RestoreResult };
  /** The "merge into main" flow went on after the conflicts were settled (or was cancelled): how it ended. */
  merge?: MergeOutcome;
}

/** A step that runs once the merge was finished (or cancelled). Runs outside the repository's operation queue. */
export type MergeContinuation = (repoId: string) => Promise<MergeFollowUp | void>;

/** What a flow tells the store about a merge that stopped on conflicts. */
export interface MergeContextRequest {
  context: MergeContext;
  /** What "mine" is called: the branch you are on. Defaults to the current branch. */
  mineLabel?: string | null;
  /** What "theirs" is called: the upstream branch, the merged branch, the branch of the parked changes. Null when unknown. */
  theirsLabel?: string | null;
  /** Runs after "Finish" made the merge commit (for example: bring the parked changes of this branch back). */
  onFinished?: MergeContinuation;
  /** Runs after "Cancel" took the merge back (for example: put the changes that were parked for the merge back). */
  onCancelled?: MergeContinuation;
  /**
   * Whether cancelling brings parked changes back, which the confirmation then says. Without it the answer is "yes" when
   * `onCancelled` is given.
   */
  restoresParked?: boolean;
  /**
   * Set for a squash merge. Git leaves no `MERGE_HEAD` behind for it, so "Finish" cannot commit with `--no-edit`: it commits
   * the staged result with this message instead (the banner lets the user edit it), and "Cancel" resets the merge.
   */
  squash?: { message: string };
}

/** What the store knows about the merge that waits for a decision in one repository. */
export interface MergeState {
  context: MergeContext;
  mineLabel: string | null;
  theirsLabel: string | null;
  /** `started`: a flow of Multi Git registered it. `detected`: found from the state of the repository (a terminal merge, a restart). */
  source: 'started' | 'detected';
  /** Every file that was in conflict at some point of this merge, in the order they were seen. The resolved ones are the ones no longer in conflict. */
  files: string[];
  onFinished?: MergeContinuation;
  onCancelled?: MergeContinuation;
  restoresParked?: boolean;
  /**
   * A squash merge waits for its commit: the message to commit with, and where HEAD was when it stopped. The merge counts as
   * waiting while HEAD stays there, also when every conflict is settled, because nothing else in the repository says so.
   */
  squash?: { message: string; headKey: string };
}

/** A merge found from the state of the repository, and for parked changes the restore it belongs to. */
export type DetectedMerge = Omit<MergeContextRequest, 'onFinished' | 'onCancelled'> & {
  parkedRestore?: { branch: string; sha: string; files: string[] };
};

/**
 * The branch a merge message names (`.git/MERGE_MSG`, first line): `Merge branch 'feature/x' into main`,
 * `Merge remote-tracking branch 'origin/main'`, `Merge tag 'v1'`. Null when it names nothing.
 */
export function mergeMessageBranch(message: string): string | null {
  const first = message.split(/\r?\n/, 1)[0] ?? '';
  return /^Merge (?:remote-tracking )?(?:branches|branch|tag|commit) '([^']+)'/.exec(first)?.[1] ?? null;
}

/**
 * The prefilled commit message of a finished merge: `.git/MERGE_MSG` without the comment lines git adds
 * (the "# Conflicts:" list), and without blank lines at the end.
 */
export function mergeCommitMessage(raw: string): string {
  const lines = raw.replace(/\r\n?/g, '\n').split('\n').filter((line) => !line.startsWith('#'));
  return lines.join('\n').trim();
}
