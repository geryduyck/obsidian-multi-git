import { type MergeContext, type MergeState, SIDE_TABLE, type SideKind } from '../../core/conflicts/mergeContext';
import type { ConflictKind } from '../../core/services/ConflictService';
import { STRINGS } from '../strings';

const text = STRINGS.conflicts;

/** What the conflict screens say about one merge or restore. Generated from the label table (technical plan 3.5), never typed in a screen. */
export interface MergeLabels {
  context: MergeContext;
  /** True for the restore of parked changes: its finish and cancel work differently and have their own wording. */
  restore: boolean;
  /** True for something that was started outside Multi Git (not a merge): its files are listed, but no choice, Finish or Cancel is offered. */
  outside: boolean;
  /** Short names for sentences: "main", "feature/intro", "your parked changes". */
  mineName: string;
  theirsName: string;
  /** Longer descriptions for tooltips: "the version on main (your current branch)". */
  mineSide: string;
  theirsSide: string;
  /** "Merging feature/intro into main." */
  title: string;
  /** "Keep mine = the version on main (your current branch)" */
  keepMineHint: string;
  useTheirsHint: string;
  /** "Mine is the version on main (your current branch). Theirs is ..." */
  legend: string;
  finishLabel: string;
  finishHint: string;
  cancelLabel: string;
  cancelHint: string;
  /** What the confirmation of "Cancel merge" asks. `bringsBackParked` adds that parked changes come back. */
  cancelConfirm(bringsBackParked: boolean): { title: string; message: string; confirmLabel: string; cancelLabel: string };
  /** "3 files need your decision." or, when nothing is left, that the merge can be finished. */
  summary(remaining: number): string;
  /** One line about a file, from what happened to it on each side. */
  caseText(kind: ConflictKind): string;
}

function descriptionOf(kind: SideKind, name: string | null): string {
  return text.sides.description[kind](name);
}

function nameOf(kind: SideKind, name: string | null): string {
  return text.sides.name[kind](name);
}

/**
 * The words for a merge. `state` is what the store knows about it (null: nothing is known, a generic merge of the current
 * branch). `currentBranch` is the branch you are on, used when the state does not name it.
 */
export function describeMerge(state: Pick<MergeState, 'context' | 'mineLabel' | 'theirsLabel'> | null, currentBranch: string | null): MergeLabels {
  const context: MergeContext = state?.context ?? 'external';
  const mineLabel = state?.mineLabel ?? currentBranch;
  const theirsLabel = state?.theirsLabel ?? null;
  const table = SIDE_TABLE[context];
  const restore = context === 'parkedRestore';
  const outside = context === 'otherOperation';
  const group = restore ? 'parkedRestore' : 'merge';

  const mineName = nameOf(table.mine, mineLabel);
  const theirsName = nameOf(table.theirs, theirsLabel);
  const mineSide = descriptionOf(table.mine, mineLabel);
  const theirsSide = descriptionOf(table.theirs, theirsLabel);

  let title: string;
  switch (context) {
    case 'pull':
      title = text.title.pull(theirsLabel);
      break;
    case 'merge':
      title = text.title.merge(mineLabel, theirsLabel);
      break;
    case 'parkedRestore':
      title = text.title.parkedRestore(mineLabel);
      break;
    case 'external':
      title = text.title.external(mineLabel, theirsLabel);
      break;
    case 'otherOperation':
      title = text.title.otherOperation;
      break;
  }

  return {
    context,
    restore,
    outside,
    mineName,
    theirsName,
    mineSide,
    theirsSide,
    title,
    keepMineHint: text.keepMineHint(mineSide),
    useTheirsHint: text.useTheirsHint(theirsSide),
    legend: text.resolver.legend(mineSide, theirsSide),
    finishLabel: text.finish[group],
    finishHint: text.finishHint[group],
    cancelLabel: text.cancel[group],
    cancelHint: text.cancelHint[group],
    cancelConfirm: (bringsBackParked) => {
      const question = text.cancelConfirm[group];
      const extra = group === 'merge' && bringsBackParked ? text.cancelConfirm.merge.bringsBackParked : '';
      return { title: question.title, message: question.message + extra, confirmLabel: question.confirm, cancelLabel: question.keep };
    },
    summary: (remaining) => (outside ? text.outside.summary(remaining) : remaining > 0 ? text.needDecision(remaining) : text.allDecided[group]),
    caseText: (kind) => {
      if (outside) return text.outside.file;
      switch (kind) {
        case 'bothModified':
          return text.cases.bothModified;
        case 'bothAdded':
          return text.cases.bothAdded;
        case 'deletedByUs':
          return text.cases.deletedByUs(mineName, theirsName);
        case 'deletedByThem':
          return text.cases.deletedByThem(mineName, theirsName);
        case 'addedByUs':
          return text.cases.addedByUs(mineName);
        case 'addedByThem':
          return text.cases.addedByThem(mineName, theirsName);
        case 'bothDeleted':
          return text.cases.bothDeleted;
        case 'binary':
          return text.cases.binary;
      }
    },
  };
}
