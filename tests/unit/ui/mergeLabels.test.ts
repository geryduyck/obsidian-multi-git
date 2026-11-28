import { describe, expect, it } from 'vitest';

import { SIDE_TABLE } from '../../../src/core/conflicts/mergeContext';
import { describeMerge } from '../../../src/ui/conflicts/mergeLabels';

describe('describeMerge: the words for each context, generated from the label table (technical plan 3.5)', () => {
  it('has one row per context in the table: pull, merge, restore of parked changes, external, and an operation started outside Multi Git', () => {
    expect(Object.keys(SIDE_TABLE).sort()).toEqual(['external', 'merge', 'otherOperation', 'parkedRestore', 'pull']);
    expect(SIDE_TABLE.pull).toEqual({ mine: 'currentBranch', theirs: 'upstreamBranch' });
    expect(SIDE_TABLE.merge).toEqual({ mine: 'mainBranch', theirs: 'mergedBranch' });
    expect(SIDE_TABLE.parkedRestore).toEqual({ mine: 'branchAsCommitted', theirs: 'parkedChanges' });
    expect(SIDE_TABLE.external).toEqual({ mine: 'currentBranch', theirs: 'namedBranch' });
  });

  it('merge into main: "Merging feature/intro into main." and the tooltips of the functional plan', () => {
    const labels = describeMerge({ context: 'merge', mineLabel: 'main', theirsLabel: 'feature/intro' }, 'main');

    expect(labels.title).toBe('Merging feature/intro into main.');
    expect(labels.keepMineHint).toBe('Keep mine = the version on main (your current branch)');
    expect(labels.useTheirsHint).toBe('Use theirs = the version from feature/intro');
    expect(labels.summary(3)).toBe('3 files need your decision.');
    expect(labels.summary(1)).toBe('1 file needs your decision.');
    expect(labels.summary(0)).toBe('Every file is decided. Finish the merge to save the result.');
    expect(labels.finishLabel).toBe('Finish merge');
    expect(labels.cancelLabel).toBe('Cancel merge');
    expect(labels.restore).toBe(false);
  });

  it('pull: "Bringing in the latest changes from origin/main." with mine as the current branch', () => {
    const labels = describeMerge({ context: 'pull', mineLabel: 'main', theirsLabel: 'origin/main' }, 'main');

    expect(labels.title).toBe('Bringing in the latest changes from origin/main.');
    expect(labels.mineSide).toBe('the version on main (your current branch)');
    expect(labels.theirsSide).toBe('the version from origin/main');
    expect(labels.legend).toBe('Mine is the version on main (your current branch). Theirs is the version from origin/main.');
  });

  it('restoring parked changes: mine is the branch as committed, theirs is the parked changes, with its own finish and cancel', () => {
    const labels = describeMerge({ context: 'parkedRestore', mineLabel: 'feature/intro', theirsLabel: 'feature/intro' }, 'feature/intro');

    expect(labels.title).toBe('Restoring your parked changes on feature/intro.');
    expect(labels.mineSide).toBe('the version on feature/intro, as it was last committed');
    expect(labels.theirsSide).toBe('your parked changes');
    expect(labels.keepMineHint).toBe('Keep mine = the version on feature/intro, as it was last committed');
    expect(labels.useTheirsHint).toBe('Use theirs = your parked changes');
    expect(labels.finishLabel).toBe('Finish restoring');
    expect(labels.cancelLabel).toBe('Cancel restoring');
    expect(labels.cancelConfirm(false).message).toContain('Your parked changes stay parked');
    expect(labels.restore).toBe(true);
  });

  it('external merge: named after the branch when it is known, with a generic fallback when it is not', () => {
    const named = describeMerge({ context: 'external', mineLabel: 'main', theirsLabel: 'feature/terminal' }, 'main');
    expect(named.title).toBe('Merging feature/terminal into main.');
    expect(named.useTheirsHint).toBe('Use theirs = the version from feature/terminal');

    const unnamed = describeMerge({ context: 'external', mineLabel: 'main', theirsLabel: null }, 'main');
    expect(unnamed.title).toBe('A merge is waiting for your decisions.');
    expect(unnamed.useTheirsHint).toBe('Use theirs = the other version (the changes that came in)');
    expect(unnamed.theirsName).toBe('the other version');
  });

  it('knows nothing: a generic merge of the current branch', () => {
    const labels = describeMerge(null, 'feature/x');

    expect(labels.context).toBe('external');
    expect(labels.mineSide).toBe('the version on feature/x (your current branch)');
  });

  it('says in the confirmation that parked changes come back when cancelling a pull that parked them', () => {
    const labels = describeMerge({ context: 'pull', mineLabel: 'main', theirsLabel: 'origin/main' }, 'main');

    expect(labels.cancelConfirm(false).message).toBe('Undo the merge and return to how things were before. The decisions you made so far are lost.');
    expect(labels.cancelConfirm(true).message).toContain('The changes you had parked come back.');
    expect(labels.cancelConfirm(true)).toMatchObject({ title: 'Cancel the merge?', confirmLabel: 'Cancel merge' });
  });

  it('describes what happened to a file in the words of the sides', () => {
    const labels = describeMerge({ context: 'merge', mineLabel: 'main', theirsLabel: 'feature/intro' }, 'main');

    expect(labels.caseText('bothModified')).toBe('Both versions changed this file.');
    expect(labels.caseText('deletedByUs')).toBe('Deleted in main, but changed in feature/intro.');
    expect(labels.caseText('deletedByThem')).toBe('Changed in main, but deleted in feature/intro.');
    expect(labels.caseText('bothAdded')).toBe('Both versions added a file with this name.');
    expect(labels.caseText('binary')).toBe('This file is not text, so you choose one whole version.');
  });

  it('uses no git jargon as a primary label', () => {
    const jargon = /\b(ours|stash|markers?|HEAD|index)\b/i;
    for (const context of ['pull', 'merge', 'parkedRestore', 'external'] as const) {
      const labels = describeMerge({ context, mineLabel: 'main', theirsLabel: 'feature/x' }, 'main');
      for (const text of [labels.title, labels.finishLabel, labels.cancelLabel, labels.mineSide, labels.theirsSide, labels.summary(2), labels.cancelConfirm(true).message, labels.finishHint]) {
        expect(text).not.toMatch(jargon);
      }
    }
  });
});
