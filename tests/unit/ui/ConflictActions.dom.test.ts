// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from 'vitest';

import { type CancelResult, type ConflictService, ConflictsRemainError, type FinishResult } from '../../../src/core/services/ConflictService';
import { ConflictActions } from '../../../src/ui/integration/ConflictActions';
import type { ConfirmOptions, ConfirmResult } from '../../../src/ui/modals/ConfirmModal';
import { createFakeStore, fakeRepo, type FakeStore } from '../../helpers/fakeStore';
import { installObsidianDomHelpers } from '../../stubs/obsidian';

describe('ConflictActions: the dialogs and notices around the conflict service', () => {
  let fake: FakeStore;
  let notices: string[];
  let confirmations: ConfirmOptions[];
  let answer: ConfirmResult;
  let calls: string[];
  let merges: string[];
  let finishResult: FinishResult | Error;
  let cancelResult: CancelResult | Error;
  let edited: string[];
  let cancelOptions: ({ discardEdits?: boolean } | undefined)[];
  let actions: ConflictActions;

  beforeEach(async () => {
    installObsidianDomHelpers();
    fake = createFakeStore([fakeRepo('project')]);
    await fake.store.rescan();
    await fake.store.refreshStatus('project');
    notices = [];
    confirmations = [];
    answer = { confirmed: true, remember: false };
    calls = [];
    merges = [];
    finishResult = { kind: 'merge', sha: 'abc1234', followUp: null, followUpError: null };
    cancelResult = { kind: 'merge', followUp: null, followUpError: null };
    edited = [];
    cancelOptions = [];
    const conflicts: Pick<ConflictService, 'list' | 'resolveWhole' | 'defaultMessage' | 'finish' | 'cancel' | 'editedAfterResolving'> = {
      list: () => Promise.resolve([]),
      editedAfterResolving: () => Promise.resolve(edited),
      resolveWhole: (id, path, side) => {
        calls.push(`${side}:${id}:${path}`);
        return side === 'theirs' && path === 'broken.md' ? Promise.reject(new Error('git said no\nmore detail')) : Promise.resolve();
      },
      defaultMessage: () => Promise.resolve('Merge'),
      finish: (id, options) => {
        calls.push(`finish:${id}:${options?.message ?? ''}`);
        return finishResult instanceof Error ? Promise.reject(finishResult) : Promise.resolve(finishResult);
      },
      cancel: (id, options) => {
        calls.push(`cancel:${id}`);
        cancelOptions.push(options);
        return cancelResult instanceof Error ? Promise.reject(cancelResult) : Promise.resolve(cancelResult);
      },
    };
    actions = new ConflictActions({
      store: fake.store,
      conflicts,
      notify: (message) => notices.push(message),
      confirm: (options) => {
        confirmations.push(options);
        return Promise.resolve(answer);
      },
      openResolver: (id, path) => calls.push(`open:${id}:${path}`),
      reportMerge: (id, outcome) => merges.push(`${id}:${outcome.status}`),
    });
  });

  it('settles a file with mine or theirs and tells the user in plain words when it fails', async () => {
    expect(await actions.keepMine('project', 'a.md')).toBe(true);
    expect(await actions.useTheirs('project', 'a.md')).toBe(true);
    expect(await actions.useTheirs('project', 'broken.md')).toBe(false);

    expect(calls).toEqual(['mine:project:a.md', 'theirs:project:a.md', 'theirs:project:broken.md']);
    expect(notices).toEqual(['Could not resolve the file. git said no']);
  });

  it('opens the resolver for a file', () => {
    actions.open('project', 'notes/a.md');

    expect(calls).toEqual(['open:project:notes/a.md']);
  });

  it('tells the user when a merge is finished, and what happened to the parked changes that came back afterwards', async () => {
    await actions.finish('project', 'My message');
    finishResult = { kind: 'merge', sha: 'abc1234', followUpError: null, followUp: { restore: { branch: 'main', result: { status: 'restored', withIndex: true } } } };
    await actions.finish('project', '');
    finishResult = { kind: 'merge', sha: 'abc1234', followUpError: null, followUp: { restore: { branch: 'main', result: { status: 'conflict', files: ['a.md'] } } } };
    await actions.finish('project', '');
    finishResult = { kind: 'merge', sha: 'abc1234', followUpError: null, followUp: { restore: { branch: 'main', result: { status: 'failed', message: 'It did not work' } } } };
    await actions.finish('project', '');
    finishResult = { kind: 'parkedRestore', branch: 'feature/intro' };
    await actions.finish('project', '');

    expect(calls[0]).toBe('finish:project:My message');
    expect(notices).toEqual([
      'The merge is finished (abc1234).',
      'The merge is finished and your parked changes are back on main.',
      'The merge is finished. Your parked changes on main clash with it: decide on the files that need it. Your parked changes are still parked.',
      'The merge is finished, but your parked changes on main could not be brought back yet. They are still parked. It did not work',
      'Your parked changes are back on feature/intro as normal changes.',
    ]);
  });

  it('explains a finish that was refused, in plain words', async () => {
    finishResult = new ConflictsRemainError(['a.md']);

    expect(await actions.finish('project', '')).toBe(false);

    expect(notices).toEqual(['Could not finish. Some files still need a decision.']);
  });

  it('asks before it cancels a merge, and lists the files that are affected', async () => {
    fake.store.setMergeContext('project', { context: 'merge', theirsLabel: 'feature/intro' });
    fake.status.set('project', `${'# branch.oid 1111111111111111111111111111111111111111\n# branch.head main\n'}u UU N... 100644 100644 100644 100644 a b c notes/a.md\n`);
    await fake.store.refreshStatus('project');

    answer = { confirmed: false, remember: false };
    expect(await actions.cancel('project')).toBe(false);
    expect(calls).toEqual([]);

    answer = { confirmed: true, remember: false };
    expect(await actions.cancel('project')).toBe(true);

    expect(calls).toEqual(['cancel:project']);
    expect(confirmations).toHaveLength(2);
    expect(confirmations[0]).toMatchObject({
      title: 'Cancel the merge?',
      confirmLabel: 'Cancel merge',
      cancelLabel: 'Keep merging',
      destructive: true,
      items: ['notes/a.md'],
    });
    expect(confirmations[0]?.message).toContain('Undo the merge and return to how things were before.');
    expect(notices).toEqual(['The merge was cancelled. Everything is back as it was before.']);
  });

  it('cancelling the restore of parked changes keeps them parked and says so, with the new files that were removed again', async () => {
    fake.store.setParkedRestore('project', { branch: 'feature/intro', sha: 'abc', files: ['a.md'] });
    cancelResult = { kind: 'parkedRestore', branch: 'feature/intro', removed: [] };
    await actions.cancel('project');
    cancelResult = { kind: 'parkedRestore', branch: 'feature/intro', removed: ['new.md', 'folder/other.md'] };
    await actions.cancel('project');

    expect(confirmations[0]?.title).toBe('Cancel restoring your parked changes?');
    expect(notices).toEqual([
      'Cancelled. Your parked changes stay parked on feature/intro.',
      'Cancelled. Your parked changes stay parked on feature/intro. 2 new files that came with them were removed again.',
    ]);
  });

  it('mentions the parked changes that come back when a merge that parked them is cancelled', async () => {
    fake.store.setMergeContext('project', { context: 'pull', theirsLabel: 'origin/main', onCancelled: () => Promise.resolve() });
    cancelResult = { kind: 'merge', followUpError: null, followUp: { restore: { branch: 'main', result: { status: 'restored', withIndex: true } } } };

    await actions.cancel('project');

    expect(confirmations[0]?.message).toContain('The changes you had parked come back.');
    expect(notices).toEqual(['The merge was cancelled and your parked changes are back on main.']);
  });

  it('hands the end of a merge into main to its own report, instead of saying "The merge is finished"', async () => {
    const outcome = { status: 'upToDate', main: 'main', source: { ref: 'feature/x', label: 'feature/x', kind: 'local' }, parkedFrom: null, restore: null } as const;
    finishResult = { kind: 'merge', sha: 'abc1234', followUpError: null, followUp: { merge: outcome } };
    cancelResult = { kind: 'merge', followUpError: null, followUp: { merge: { ...outcome, status: 'cancelled', stage: 'conflict' } } };

    await actions.finish('project', '');
    await actions.cancel('project');

    expect(merges).toEqual(['project:upToDate', 'project:cancelled']);
    expect(notices).toEqual([]);
  });

  it('does not promise parked changes when cancelling a merge that parked none, even though the flow goes on afterwards', async () => {
    fake.store.setMergeContext('project', { context: 'merge', theirsLabel: 'feature/x', restoresParked: false, onCancelled: () => Promise.resolve() });
    await actions.cancel('project');
    fake.store.setMergeContext('project', { context: 'merge', theirsLabel: 'feature/x', restoresParked: true, onCancelled: () => Promise.resolve() });
    await actions.cancel('project');

    expect(confirmations[0]?.message).not.toContain('The changes you had parked come back.');
    expect(confirmations[1]?.message).toContain('The changes you had parked come back.');
  });

  it('F12: the confirmation lists the files that were edited after they were resolved, says that cancelling undoes those edits, and cancels with that consent', async () => {
    fake.store.setMergeContext('project', { context: 'merge', theirsLabel: 'feature/intro' });
    edited = ['notes/a.md', 'b.md'];

    await actions.cancel('project');

    expect(confirmations[0]?.message).toContain('You changed these files after resolving them; cancelling undoes those changes too: notes/a.md, b.md.');
    expect(cancelOptions).toEqual([{ discardEdits: true }]);

    // Nothing was edited: the plain question, and no consent to throw anything away.
    edited = [];
    await actions.cancel('project');
    expect(confirmations[1]?.message).not.toContain('You changed');
    expect(cancelOptions[1]).toEqual({ discardEdits: false });
  });

  it('M1: cancelling the restore of parked changes also lists the files that were edited after they were resolved, and cancels with that consent', async () => {
    fake.store.setParkedRestore('project', { branch: 'feature/intro', sha: 'abc', files: ['a.md'] });
    cancelResult = { kind: 'parkedRestore', branch: 'feature/intro', removed: [] };
    edited = ['a.md'];

    await actions.cancel('project');

    expect(confirmations[0]?.title).toBe('Cancel restoring your parked changes?');
    expect(confirmations[0]?.message).toContain('You changed this file after resolving it; cancelling undoes that change too: a.md.');
    expect(cancelOptions).toEqual([{ discardEdits: true }]);
  });

  it('M2: says that the parked copy stays parked when Finish did not bring it back itself', async () => {
    finishResult = { kind: 'parkedRestore', branch: 'feature/intro', stashKept: true };

    await actions.finish('project', '');

    expect(notices).toEqual([
      'Your changes on feature/intro are normal changes now. Multi Git did not bring the parked copy back itself, so the parked copy is still parked: it is not deleted. Switching away and back brings it again.',
    ]);
  });

  it('F12: when the cancel still fails, the user is told in plain words that nothing changed and what to do next', async () => {
    cancelResult = new Error('Entry not uptodate\nmore');

    expect(await actions.cancel('project')).toBe(false);

    expect(notices).toHaveLength(1);
    expect(notices[0]).toContain('Could not cancel the merge, and nothing was changed.');
    expect(notices[0]).toContain('try Cancel merge again');
    expect(notices[0]).toContain('undo the merge in a terminal');
    expect(notices[0]).toContain('Git said: Entry not uptodate');
  });
});
