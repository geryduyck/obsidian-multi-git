import { describe, expect, it } from 'vitest';

import { type GuardChoice, type GuardRequest, SwitchBlockedError, type SwitchUi } from '../../../src/core/services/SwitchFlow';
import { addRemote, commit, currentBranch, read, stashCount } from '../../helpers/branchHelpers';
import { type ChangesFixture, createChangesFixture } from '../../helpers/changesFixture';
import { commitFile } from '../../helpers/gitFixtures';
import { createSyncFixture, type SyncFixture } from '../../helpers/syncFixture';

async function setup(): Promise<ChangesFixture> {
  const f = await createChangesFixture();
  await f.store.refreshSelected();
  return f;
}

interface FakeUi extends SwitchUi {
  guards: GuardRequest[];
  commitRequests: string[];
}

/** A user interface that answers the guard with the given choices in turn, and "Commit first" with `commitFirst`. */
function fakeUi(choices: GuardChoice[], commitFirst: (repoId: string) => Promise<boolean> = () => Promise.resolve(true)): FakeUi {
  const ui: FakeUi = {
    guards: [],
    commitRequests: [],
    guard: (request) => {
      ui.guards.push(request);
      return Promise.resolve(choices.shift() ?? 'cancel');
    },
    commitFirst: (repoId, request) => {
      ui.commitRequests.push(request.to);
      return commitFirst(repoId);
    },
  };
  return ui;
}

describe('SwitchFlow (functional plan 7.3)', () => {
  it('switches at once when nothing is uncommitted, without asking', async () => {
    const f = await setup();
    f.git('branch', 'other');
    const ui = fakeUi([]);

    const outcome = await f.switchFlow.run(f.repo.id, { type: 'local', name: 'other' }, ui);

    expect(outcome).toEqual({ status: 'switched', branch: 'other', parkedFrom: null, restore: { status: 'none' } });
    expect(currentBranch(f)).toBe('other');
    expect(ui.guards).toEqual([]);
    expect(f.flushed.length).toBeGreaterThan(0);
  });

  it('does nothing when you are on the branch already', async () => {
    const f = await setup();
    f.write('wip.md', 'wip\n');
    const ui = fakeUi([]);

    expect(await f.switchFlow.run(f.repo.id, { type: 'local', name: 'main' }, ui)).toEqual({ status: 'unchanged' });
    expect(ui.guards).toEqual([]);
  });

  it('asks what to do with uncommitted changes, and "Cancel" changes nothing at all', async () => {
    const f = await setup();
    f.git('branch', 'other');
    f.write('README.md', '# changed\n');
    f.write('new.md', 'new\n');
    const before = f.git('status', '--porcelain');
    const ui = fakeUi(['cancel']);

    const outcome = await f.switchFlow.run(f.repo.id, { type: 'local', name: 'other' }, ui);

    expect(outcome).toEqual({ status: 'cancelled' });
    expect(ui.guards).toEqual([{ repoId: f.repo.id, from: 'main', to: 'other', changeCount: 2 }]);
    expect(currentBranch(f)).toBe('main');
    expect(f.git('status', '--porcelain')).toBe(before);
    expect(stashCount(f)).toBe(0);
  });

  it('"Park changes and switch" parks the changes of the branch you leave and switches', async () => {
    const f = await setup();
    f.git('branch', 'other');
    f.write('README.md', '# changed\n');
    f.write('new.md', 'new\n');

    const outcome = await f.switchFlow.run(f.repo.id, { type: 'local', name: 'other' }, fakeUi(['park']));

    expect(outcome).toEqual({ status: 'switched', branch: 'other', parkedFrom: 'main', restore: { status: 'none' } });
    expect(currentBranch(f)).toBe('other');
    expect(f.git('status', '--porcelain')).toBe('');
    expect(f.git('stash', 'list')).toContain('multi-git:park:main');
  });

  it('brings the parked changes back by itself when you return to the branch, and each branch gets its own (acceptance 7.3)', async () => {
    const f = await setup();
    f.git('branch', 'feature/intro');

    // Unfinished work on main (a changed and a new file), parked on the way to the other branch.
    f.write('README.md', '# main work\n');
    f.write('main-note.md', 'main note\n');
    await f.switchFlow.run(f.repo.id, { type: 'local', name: 'feature/intro' }, fakeUi(['park']));

    // Different unfinished work on the other branch, parked on the way back.
    f.write('README.md', '# feature work\n');
    f.write('feature-note.md', 'feature note\n');
    const back = await f.switchFlow.run(f.repo.id, { type: 'local', name: 'main' }, fakeUi(['park']));

    expect(back).toMatchObject({ status: 'switched', branch: 'main', parkedFrom: 'feature/intro', restore: { status: 'restored' } });
    expect(read(f, 'README.md')).toBe('# main work\n');
    expect(read(f, 'main-note.md')).toBe('main note\n');
    expect(read(f, 'feature-note.md')).toBeNull();

    // And once more: main's work is parked again, the feature work is back.
    const again = await f.switchFlow.run(f.repo.id, { type: 'local', name: 'feature/intro' }, fakeUi(['park']));

    expect(again).toMatchObject({ status: 'switched', restore: { status: 'restored' } });
    expect(read(f, 'README.md')).toBe('# feature work\n');
    expect(read(f, 'feature-note.md')).toBe('feature note\n');
    expect(read(f, 'main-note.md')).toBeNull();
    expect(stashCount(f)).toBe(1);
  });

  it('"Commit first" waits for the commit, then continues with the switch', async () => {
    const f = await setup();
    f.git('branch', 'other');
    f.write('README.md', '# changed\n');
    const ui = fakeUi(['commit'], async (repoId) => {
      // What the user does: the changes are staged, they type a message and commit.
      await f.changes.stageAll(repoId);
      await f.changes.commit(repoId, 'My work');
      return true;
    });

    const outcome = await f.switchFlow.run(f.repo.id, { type: 'local', name: 'other' }, ui);

    expect(outcome).toMatchObject({ status: 'switched', branch: 'other', parkedFrom: null });
    expect(ui.commitRequests).toEqual(['other']);
    expect(ui.guards).toHaveLength(1);
    expect(currentBranch(f)).toBe('other');
    expect(f.git('log', '-1', '--format=%s', 'main')).toBe('My work');
    expect(stashCount(f)).toBe(0);
  });

  it('"Commit first" that is given up leaves everything as it was', async () => {
    const f = await setup();
    f.git('branch', 'other');
    f.write('README.md', '# changed\n');

    const outcome = await f.switchFlow.run(f.repo.id, { type: 'local', name: 'other' }, fakeUi(['commit'], () => Promise.resolve(false)));

    expect(outcome).toEqual({ status: 'cancelled' });
    expect(currentBranch(f)).toBe('main');
    expect(read(f, 'README.md')).toBe('# changed\n');
  });

  it('asks again when the commit left changes behind, so they can be parked', async () => {
    const f = await setup();
    f.git('branch', 'other');
    f.write('committed.md', 'one\n');
    f.write('left-over.md', 'two\n');
    const ui = fakeUi(['commit', 'park'], async (repoId) => {
      await f.changes.stage(repoId, [{ path: 'committed.md', originalPath: null, kind: 'untracked' }]);
      await f.changes.commit(repoId, 'Only one file');
      return true;
    });

    const outcome = await f.switchFlow.run(f.repo.id, { type: 'local', name: 'other' }, ui);

    expect(outcome).toMatchObject({ status: 'switched', parkedFrom: 'main' });
    expect(ui.guards.map((request) => request.changeCount)).toEqual([2, 1]);
    expect(f.git('log', '-1', '--format=%s', 'main')).toBe('Only one file');
    expect(f.git('stash', 'list')).toContain('multi-git:park:main');
  });

  it('puts the parked changes back when the switch itself fails, and reports the failure', async () => {
    const f = await setup();
    f.write('README.md', '# changed\n');

    await expect(f.switchFlow.run(f.repo.id, { type: 'local', name: 'does-not-exist' }, fakeUi(['park']))).rejects.toThrow();

    expect(currentBranch(f)).toBe('main');
    expect(read(f, 'README.md')).toBe('# changed\n');
    expect(stashCount(f)).toBe(0);
  });

  it('refuses to switch while a conflict waits for a decision', async () => {
    const f = await setup();
    f.git('switch', '-c', 'one');
    commit(f, 'README.md', '# one\n');
    f.git('switch', 'main');
    commit(f, 'README.md', '# main\n');
    expect(() => f.git('merge', 'one')).toThrow();
    const ui = fakeUi([]);

    await expect(f.switchFlow.run(f.repo.id, { type: 'local', name: 'one' }, ui)).rejects.toBeInstanceOf(SwitchBlockedError);
    expect(ui.guards).toEqual([]);
    expect(currentBranch(f)).toBe('main');
  });

  it('tells the caller when the parked changes of the branch you arrive on clash with its files, and keeps them parked', async () => {
    const f = await setup();
    f.git('branch', 'other');
    f.write('README.md', '# parked on main\n');
    await f.switchFlow.run(f.repo.id, { type: 'local', name: 'other' }, fakeUi(['park']));
    commit(f, 'README.md', '# other branch commit\n');
    f.git('switch', 'main');
    // Main moves on, so the parked changes of main no longer fit.
    commit(f, 'README.md', '# main moved on\n');
    f.git('switch', 'other');

    const outcome = await f.switchFlow.run(f.repo.id, { type: 'local', name: 'main' }, fakeUi([]));

    expect(outcome).toMatchObject({ status: 'switched', branch: 'main', restore: { status: 'conflict', files: ['README.md'] } });
    expect(currentBranch(f)).toBe('main');
    expect(stashCount(f)).toBe(1);
    expect(f.store.getState(f.repo.id)?.parkedRestore?.branch).toBe('main');
  });

  it('checks out a branch of the remote through the same flow', async () => {
    const f = await setup();
    addRemote(f);
    f.git('switch', '-c', 'feature/shared');
    commit(f, 'shared.md', 'shared\n');
    f.git('push', '-u', 'origin', 'feature/shared');
    f.git('switch', 'main');
    f.git('branch', '-D', 'feature/shared');
    f.write('wip.md', 'wip\n');

    const outcome = await f.switchFlow.run(f.repo.id, { type: 'remote', remote: 'origin', name: 'feature/shared' }, fakeUi(['park']));

    expect(outcome).toMatchObject({ status: 'switched', branch: 'feature/shared', parkedFrom: 'main' });
    expect(read(f, 'shared.md')).toBe('shared\n');
    expect(f.git('rev-parse', '--abbrev-ref', 'feature/shared@{upstream}')).toBe('origin/feature/shared');
  });

  describe('C2: checking a branch out from the remote when a copy of it exists already (functional plan 11.2)', () => {
    const remoteTarget = { type: 'remote', remote: 'origin', name: 'feature/x' } as const;

    /** The colleague adds a commit to `feature/x` on the shared copy (and makes the branch when it is not there yet). */
    const colleagueAdds = (f: SyncFixture, path: string): void => {
      const { sandbox, author } = f.collab;
      try {
        sandbox.git(author.dir, 'switch', 'feature/x');
      } catch {
        sandbox.git(author.dir, 'switch', '-c', 'feature/x');
      }
      commitFile(sandbox, author.dir, path, `${path}\n`, `Add ${path}`);
      sandbox.git(author.dir, 'push', '-u', 'origin', 'feature/x');
    };

    /** The reviewer has a copy of `feature/x` at the colleague's first commit, and is on main. */
    async function reviewerWithCopy(): Promise<SyncFixture> {
      const f = await createSyncFixture();
      colleagueAdds(f, 'one.md');
      f.git('fetch', 'origin');
      f.git('switch', '--track', '-c', 'feature/x', 'origin/feature/x');
      f.git('switch', 'main');
      return f;
    }

    it('a copy that is behind (and has nothing of its own) is brought up to date, so the reviewer tests the latest files', async () => {
      const f = await reviewerWithCopy();
      colleagueAdds(f, 'two.md');
      colleagueAdds(f, 'three.md');
      f.git('fetch', 'origin');

      const outcome = await f.switchFlow.run(f.repo.id, remoteTarget, fakeUi([]));

      expect(outcome).toMatchObject({ status: 'switched', branch: 'feature/x', catchUp: { status: 'fastForwarded', behind: 2 } });
      expect(f.git('rev-parse', 'HEAD')).toBe(f.git('rev-parse', 'origin/feature/x'));
      expect(read(f, 'three.md')).toBe('three.md\n');
      expect(f.git('status', '--porcelain')).toBe('');
    });

    it('a copy that has diverged is left as it is, and so is a copy in a working tree with changes; both are reported', async () => {
      const diverged = await reviewerWithCopy();
      diverged.git('switch', 'feature/x');
      commit(diverged, 'mine.md', 'my own work\n');
      diverged.git('switch', 'main');
      colleagueAdds(diverged, 'two.md');
      diverged.git('fetch', 'origin');
      const mine = diverged.git('rev-parse', 'feature/x');

      const outcome = await diverged.switchFlow.run(diverged.repo.id, remoteTarget, fakeUi([]));

      expect(outcome).toMatchObject({ status: 'switched', branch: 'feature/x', catchUp: { status: 'diverged', ahead: 1, behind: 1 } });
      expect(diverged.git('rev-parse', 'HEAD')).toBe(mine);
      expect(read(diverged, 'two.md')).toBeNull();

      // The guard of the flow normally clears the tree first, so the service is asked directly about a tree that has changes.
      const dirty = await reviewerWithCopy();
      colleagueAdds(dirty, 'two.md');
      dirty.git('fetch', 'origin');
      const before = dirty.git('rev-parse', 'feature/x');
      dirty.write('wip.md', 'unfinished\n');

      expect(await dirty.branches.checkoutRemote(dirty.repo.id, 'origin', 'feature/x')).toEqual({ status: 'behind', behind: 1 });
      expect(dirty.git('rev-parse', 'HEAD')).toBe(before);
      expect(read(dirty, 'wip.md')).toBe('unfinished\n');
    });

    it('a copy that is up to date is simply switched to, and a copy that is ahead keeps its own work', async () => {
      const f = await reviewerWithCopy();
      const tip = f.git('rev-parse', 'feature/x');

      const upToDate = await f.switchFlow.run(f.repo.id, remoteTarget, fakeUi([]));

      expect(upToDate).toMatchObject({ status: 'switched', catchUp: { status: 'current' } });
      expect(f.git('rev-parse', 'HEAD')).toBe(tip);

      commit(f, 'ahead.md', 'not shared yet\n');
      f.git('switch', 'main');
      const ahead = await f.switchFlow.run(f.repo.id, remoteTarget, fakeUi([]));
      expect(ahead).toMatchObject({ status: 'switched', catchUp: { status: 'current' } });
      expect(read(f, 'ahead.md')).toBe('not shared yet\n');
    });
  });

  it('parks the changes of a detached HEAD under a label of their own and switches', async () => {
    const f = await setup();
    f.git('branch', 'other');
    f.git('switch', '--detach');
    f.write('wip.md', 'wip\n');

    const outcome = await f.switchFlow.run(f.repo.id, { type: 'local', name: 'other' }, fakeUi(['park']));

    expect(outcome).toMatchObject({ status: 'switched', branch: 'other' });
    expect(outcome.status === 'switched' ? outcome.parkedFrom : '').toMatch(/^\(detached at [0-9a-f]{7}\)$/);
    expect(currentBranch(f)).toBe('other');
  });

  describe('options of the merge flow', () => {
    it('"restoreOnArrival: false" leaves the parked changes of the branch you arrive on parked', async () => {
      const f = await setup();
      f.git('branch', 'other');
      f.write('main-wip.md', 'wip\n');
      await f.switchFlow.run(f.repo.id, { type: 'local', name: 'other' }, fakeUi(['park']));

      const outcome = await f.switchFlow.run(f.repo.id, { type: 'local', name: 'main' }, fakeUi([]), { restoreOnArrival: false });

      expect(outcome).toEqual({ status: 'switched', branch: 'main', parkedFrom: null, restore: { status: 'none' } });
      expect(read(f, 'main-wip.md')).toBeNull();
      expect(stashCount(f)).toBe(1);
    });

    it('"guardWhenAlreadyThere" asks about unfinished changes on the branch you are on already, and parks them without switching', async () => {
      const f = await setup();
      f.write('wip.md', 'wip\n');
      const ui = fakeUi(['park']);

      const outcome = await f.switchFlow.run(f.repo.id, { type: 'local', name: 'main' }, ui, { guardWhenAlreadyThere: true });

      expect(ui.guards).toEqual([{ repoId: f.repo.id, from: 'main', to: 'main', changeCount: 1 }]);
      expect(outcome).toEqual({ status: 'switched', branch: 'main', parkedFrom: 'main', restore: { status: 'none' } });
      expect(f.git('status', '--porcelain')).toBe('');
      expect(stashCount(f)).toBe(1);
    });

    it('"guardWhenAlreadyThere" does nothing on a clean tree, and "Cancel" leaves the changes alone', async () => {
      const f = await setup();
      expect(await f.switchFlow.run(f.repo.id, { type: 'local', name: 'main' }, fakeUi([]), { guardWhenAlreadyThere: true })).toEqual({ status: 'unchanged' });

      f.write('wip.md', 'wip\n');
      expect(await f.switchFlow.run(f.repo.id, { type: 'local', name: 'main' }, fakeUi(['cancel']), { guardWhenAlreadyThere: true })).toEqual({ status: 'cancelled' });
      expect(read(f, 'wip.md')).toBe('wip\n');
    });
  });
});
