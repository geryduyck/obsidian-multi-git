import { describe, expect, it } from 'vitest';

import type { PullUi } from '../../../src/core/services/PullFlow';
import type { GuardChoice, GuardRequest } from '../../../src/core/services/SwitchFlow';
import { commit, read, stashCount } from '../../helpers/branchHelpers';
import { createSyncFixture, type SyncFixture } from '../../helpers/syncFixture';

const ID = 'project';
const FIVE_LINES = 'one\ntwo\nthree\nfour\nfive\n';

interface Recorder {
  ui: PullUi;
  requests: GuardRequest[];
  commitFirstCalls: number;
}

/** A user who answers the dialog with `choices`, one per question. "Commit first" commits with the real service. */
function user(f: SyncFixture, choices: GuardChoice[], beforeAnswer?: () => void): Recorder {
  const recorder: Recorder = {
    requests: [],
    commitFirstCalls: 0,
    ui: {
      guard: (request) => {
        recorder.requests.push(request);
        beforeAnswer?.();
        return Promise.resolve(choices.shift() ?? 'cancel');
      },
      commitFirst: async (repoId) => {
        recorder.commitFirstCalls += 1;
        await f.changes.stageAllAndCommit(repoId, 'My unfinished work');
        return true;
      },
    },
  };
  return recorder;
}

/** Local and colleague both have `notes.md` with five lines; I have an unsaved change to line 1 and the colleague changes line 5. */
async function setupDirty(): Promise<SyncFixture> {
  const f = await createSyncFixture();
  f.colleaguePush('notes.md', FIVE_LINES);
  await f.sync.pull(ID);
  f.write('notes.md', 'ONE\ntwo\nthree\nfour\nfive\n');
  f.colleaguePush('notes.md', 'one\ntwo\nthree\nfour\nFIVE\n');
  return f;
}

describe('PullFlow (functional plan 8: Pull with unfinished changes)', () => {
  it('pulls straight away and never asks when nothing stands in the way', async () => {
    const f = await createSyncFixture();
    f.colleaguePush('news.md', 'news\n');
    const me = user(f, []);

    const outcome = await f.pullFlow.run(ID, me.ui);

    expect(outcome).toEqual({ status: 'updated', parkedFrom: null, restore: null });
    expect(me.requests).toEqual([]);
    expect(read(f, 'news.md')).toBe('news\n');
  });

  it('asks when git refuses because of local changes, and "Cancel" leaves everything as it was', async () => {
    const f = await setupDirty();
    const me = user(f, ['cancel']);

    const outcome = await f.pullFlow.run(ID, me.ui);

    expect(outcome).toEqual({ status: 'declined' });
    expect(me.requests).toEqual([{ repoId: ID, from: 'main', to: 'origin', changeCount: 1 }]);
    expect(read(f, 'notes.md')).toBe('ONE\ntwo\nthree\nfour\nfive\n');
    expect(stashCount(f)).toBe(0);
  });

  it('"Park changes and pull": parks, pulls, and brings the parked changes of the same branch back', async () => {
    const f = await setupDirty();
    const me = user(f, ['park']);

    const outcome = await f.pullFlow.run(ID, me.ui);

    expect(outcome).toEqual({ status: 'updated', parkedFrom: 'main', restore: { status: 'restored', withIndex: true } });
    expect(read(f, 'notes.md')).toBe('ONE\ntwo\nthree\nfour\nFIVE\n');
    expect(stashCount(f)).toBe(0);
    expect(f.git('rev-parse', 'HEAD')).toBe(f.remoteBranch('main'));
    expect(f.git('status', '--porcelain')).toBe(' M notes.md');
    expect(f.store.getState(ID)?.parked).toEqual([]);
  });

  it('when the parked changes clash with what was pulled, they stay parked and the restore conflict is reported', async () => {
    const f = await createSyncFixture();
    f.colleaguePush('notes.md', FIVE_LINES);
    await f.sync.pull(ID);
    f.write('notes.md', 'one\ntwo\nthree\nfour\nMY FIVE\n');
    f.colleaguePush('notes.md', 'one\ntwo\nthree\nfour\nTHEIR FIVE\n');
    const me = user(f, ['park']);

    const outcome = await f.pullFlow.run(ID, me.ui);

    expect(outcome).toMatchObject({ status: 'updated', parkedFrom: 'main', restore: { status: 'conflict', files: ['notes.md'] } });
    expect(stashCount(f)).toBe(1);
    expect(f.store.getState(ID)?.parkedRestore).toMatchObject({ branch: 'main', files: ['notes.md'] });
  });

  it('"Park changes and pull" when the colleague added a file with the name of a parked new file: the files are named, the changes stay parked, and nothing is half applied', async () => {
    const f = await createSyncFixture();
    f.write('ideas.md', 'my ideas\n');
    f.write('README.md', '# my edit\n');
    f.colleaguePush('ideas.md', 'their ideas\n');
    const me = user(f, ['park']);

    const outcome = await f.pullFlow.run(ID, me.ui);

    expect(outcome).toMatchObject({ status: 'updated', parkedFrom: 'main', restore: { status: 'failed', clash: ['ideas.md'] } });
    expect(read(f, 'ideas.md')).toBe('their ideas\n');
    expect(read(f, 'README.md')).toBe('# Fixture project\n');
    expect(f.git('status', '--porcelain')).toBe('');
    expect(stashCount(f)).toBe(1);
  });

  it('"Commit first": the pull goes on after the commit and merges it with the colleague\'s work', async () => {
    const f = await setupDirty();
    const me = user(f, ['commit']);

    const outcome = await f.pullFlow.run(ID, me.ui);

    expect(outcome).toEqual({ status: 'updated', parkedFrom: null, restore: null });
    expect(me.commitFirstCalls).toBe(1);
    expect(read(f, 'notes.md')).toBe('ONE\ntwo\nthree\nfour\nFIVE\n');
    expect(f.git('rev-list', '--parents', '-n', '1', 'HEAD').split(' ')).toHaveLength(3);
    expect(f.git('status', '--porcelain')).toBe('');
  });

  it('gives up when the user gives up on "Commit first"', async () => {
    const f = await setupDirty();
    const me = user(f, ['commit']);
    me.ui.commitFirst = () => Promise.resolve(false);

    expect(await f.pullFlow.run(ID, me.ui)).toEqual({ status: 'declined' });
    expect(read(f, 'notes.md')).toBe('ONE\ntwo\nthree\nfour\nfive\n');
  });

  it('a pull that then stops on a conflict reports it, keeps the merge as it is, and keeps the parked changes parked', async () => {
    const f = await setupDirty();
    // On top of the unsaved change: a local commit that conflicts with the colleague's next commit.
    commit(f, 'README.md', '# My title\n');
    f.colleaguePush('README.md', '# Their title\n');
    const me = user(f, ['park']);

    const outcome = await f.pullFlow.run(ID, me.ui);

    expect(outcome).toEqual({ status: 'conflict', files: ['README.md'], alreadyPending: false, parkedFrom: 'main' });
    expect(f.git('rev-parse', '-q', '--verify', 'MERGE_HEAD')).toHaveLength(40);
    expect(f.store.getState(ID)?.mergeInProgress).toBe(true);
    expect(stashCount(f)).toBe(1);
    // The merge brought the colleague's line; my own unsaved change waits in the stash.
    expect(read(f, 'notes.md')).toBe('one\ntwo\nthree\nfour\nFIVE\n');
  });

  it('puts the parked changes back when the pull then fails for another reason, and passes the error on', async () => {
    const f = await setupDirty();
    // The remote disappears while the user reads the dialog.
    const me = user(f, ['park'], () => {
      f.git('remote', 'set-url', 'origin', 'http://127.0.0.1:1/team/repo.git');
    });

    await expect(f.pullFlow.run(ID, me.ui)).rejects.toMatchObject({ kind: 'network' });

    expect(read(f, 'notes.md')).toBe('ONE\ntwo\nthree\nfour\nfive\n');
    expect(stashCount(f)).toBe(0);
  });

  it('passes on every other failure without asking anything', async () => {
    const f = await createSyncFixture();
    f.git('switch', '-c', 'only-here');
    const me = user(f, []);

    await expect(f.pullFlow.run(ID, me.ui)).rejects.toMatchObject({ kind: 'noUpstream' });

    expect(me.requests).toEqual([]);
  });
});
