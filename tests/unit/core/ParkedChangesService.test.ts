import { existsSync, rmSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import { detachedParkKey } from '../../../src/core/services/ParkedChangesService';
import { commit, currentBranch, read, stashCount } from '../../helpers/branchHelpers';
import { type ChangesFixture, createChangesFixture } from '../../helpers/changesFixture';

async function setup(): Promise<ChangesFixture> {
  const f = await createChangesFixture();
  await f.store.refreshSelected();
  return f;
}

describe('ParkedChangesService (functional plan 7.3, technical plan 3.5)', () => {
  it('parks every kind of change under the name of the branch: changed, staged and new files', async () => {
    const f = await setup();
    f.write('README.md', '# changed\n');
    f.write('staged.md', 'staged\n');
    f.git('add', 'staged.md');
    f.write('new/deep/file.md', 'untracked\n');

    expect(await f.parked.park(f.repo.id, 'main')).toBe(true);

    expect(f.git('status', '--porcelain')).toBe('');
    expect(read(f, 'README.md')).toBe('# Project\n');
    expect(read(f, 'new/deep/file.md')).toBeNull();
    expect(f.git('stash', 'list')).toContain('multi-git:park:main');
    expect((await f.parked.list(f.repo.id)).map((entry) => entry.branch)).toEqual(['main']);
  });

  it('parks nothing, and leaves no stash, when there is nothing to park', async () => {
    const f = await setup();

    expect(await f.parked.park(f.repo.id, 'main')).toBe(false);

    expect(stashCount(f)).toBe(0);
    expect(await f.parked.list(f.repo.id)).toEqual([]);
  });

  it('keeps parked changes per branch: two branches with different changes, each comes back on its own branch', async () => {
    const f = await setup();
    f.git('branch', 'feature/x');

    // Park on main: a changed file and a new file.
    f.write('README.md', '# main wip\n');
    f.write('main-only.md', 'main wip file\n');
    await f.parked.park(f.repo.id, 'main');

    // Park on the other branch: the same file changed differently, and another new file.
    await f.branches.switchTo(f.repo.id, 'feature/x');
    f.write('README.md', '# feature wip\n');
    f.write('feature-only.md', 'feature wip file\n');
    await f.parked.park(f.repo.id, 'feature/x');
    expect((await f.parked.list(f.repo.id)).map((entry) => entry.branch).sort()).toEqual(['feature/x', 'main']);
    expect(f.git('status', '--porcelain')).toBe('');

    // Back on main: only the parked changes of main return.
    await f.branches.switchTo(f.repo.id, 'main');
    expect(await f.parked.restore(f.repo.id, 'main')).toEqual({ status: 'restored', withIndex: true });
    expect(read(f, 'README.md')).toBe('# main wip\n');
    expect(read(f, 'main-only.md')).toBe('main wip file\n');
    expect(read(f, 'feature-only.md')).toBeNull();
    expect((await f.parked.list(f.repo.id)).map((entry) => entry.branch)).toEqual(['feature/x']);
    await f.parked.park(f.repo.id, 'main');

    // On the other branch: only its own come back.
    await f.branches.switchTo(f.repo.id, 'feature/x');
    expect(await f.parked.restore(f.repo.id, 'feature/x')).toMatchObject({ status: 'restored' });
    expect(read(f, 'README.md')).toBe('# feature wip\n');
    expect(read(f, 'feature-only.md')).toBe('feature wip file\n');
    expect(read(f, 'main-only.md')).toBeNull();
    expect((await f.parked.list(f.repo.id)).map((entry) => entry.branch)).toEqual(['main']);
  });

  it('brings back what was staged as staged', async () => {
    const f = await setup();
    f.write('staged.md', 'staged\n');
    f.git('add', 'staged.md');
    f.write('README.md', '# changed\n');
    await f.parked.park(f.repo.id, 'main');

    const result = await f.parked.restore(f.repo.id, 'main');

    expect(result).toEqual({ status: 'restored', withIndex: true });
    expect(f.git('diff', '--cached', '--name-only')).toBe('staged.md');
    expect(f.git('diff', '--name-only')).toBe('README.md');
    expect(stashCount(f)).toBe(0);
  });

  it('the latest parked changes of a branch come back first; the older ones stay parked, are reported, and come back next', async () => {
    const f = await setup();
    f.write('first.md', 'first\n');
    await f.parked.park(f.repo.id, 'main');
    f.write('second.md', 'second\n');
    await f.parked.park(f.repo.id, 'main');

    expect(await f.parked.restore(f.repo.id, 'main')).toEqual({ status: 'restored', withIndex: true, older: 1 });

    expect(read(f, 'second.md')).toBe('second\n');
    expect(read(f, 'first.md')).toBeNull();
    expect(stashCount(f)).toBe(1);
    expect((await f.parked.list(f.repo.id)).map((entry) => entry.branch)).toEqual(['main']);

    // The older ones are not lost: the next restore brings them back, and says nothing is left behind them.
    expect(await f.parked.restore(f.repo.id, 'main')).toEqual({ status: 'restored', withIndex: true });
    expect(read(f, 'first.md')).toBe('first\n');
    expect(stashCount(f)).toBe(0);
  });

  it('says there is nothing to restore when nothing was parked for the branch', async () => {
    const f = await setup();
    f.write('other.md', 'x\n');
    await f.parked.park(f.repo.id, 'other-branch');

    expect(await f.parked.restore(f.repo.id, 'main')).toEqual({ status: 'none' });
    expect(stashCount(f)).toBe(1);
  });

  it('does not touch stashes that the user made themselves', async () => {
    const f = await setup();
    f.write('mine.md', 'mine\n');
    f.git('stash', 'push', '--include-untracked', '-m', 'my own stash');

    expect(await f.parked.list(f.repo.id)).toEqual([]);
    expect(await f.parked.restore(f.repo.id, 'main')).toEqual({ status: 'none' });
    expect(stashCount(f)).toBe(1);
  });

  it('on a conflict the parked changes stay in the stash list, the files with conflicts are reported, and the store knows', async () => {
    const f = await setup();
    f.write('README.md', '# parked version\n');
    await f.parked.park(f.repo.id, 'main');
    commit(f, 'README.md', '# committed version\n');

    const result = await f.parked.restore(f.repo.id, 'main');

    expect(result).toEqual({ status: 'conflict', files: ['README.md'] });
    expect(stashCount(f)).toBe(1);
    expect(f.git('status', '--porcelain')).toContain('UU README.md');
    const state = f.store.getState(f.repo.id);
    expect(state?.parkedRestore).toMatchObject({ branch: 'main', files: ['README.md'] });
    expect(state?.parkedRestore?.sha).toHaveLength(40);
    expect(state?.status?.conflicted.map((file) => file.path)).toEqual(['README.md']);
    expect(state?.parked.map((entry) => entry.branch)).toEqual(['main']);
  });

  it('reports a restore that git refuses without a conflict, keeps the stash and loses nothing', async () => {
    const f = await setup();
    f.write('draft.md', 'parked draft\n');
    await f.parked.park(f.repo.id, 'main');
    f.write('draft.md', 'a new file with the same name\n');

    const result = await f.parked.restore(f.repo.id, 'main');

    expect(result.status).toBe('failed');
    expect(stashCount(f)).toBe(1);
    expect(read(f, 'draft.md')).toBe('a new file with the same name\n');
    expect(f.store.getState(f.repo.id)?.parkedRestore).toBeNull();
  });

  it('refuses before it touches anything when a new file of the parked changes is in the way, names the files, and keeps everything parked', async () => {
    const f = await setup();
    f.write('README.md', '# parked edit\n');
    f.write('draft.md', 'parked draft\n');
    f.write('notes/idea.md', 'parked idea\n');
    await f.parked.park(f.repo.id, 'main');
    // The branch now tracks a file with the name of a parked new file, and another new file stands where a parked one belongs.
    commit(f, 'draft.md', 'tracked now\n');
    f.write('notes/idea.md', 'a file of mine\n');

    const result = await f.parked.restore(f.repo.id, 'main');

    expect(result).toMatchObject({ status: 'failed', clash: ['draft.md', 'notes/idea.md'] });
    expect(stashCount(f)).toBe(1);
    expect(read(f, 'draft.md')).toBe('tracked now\n');
    expect(read(f, 'notes/idea.md')).toBe('a file of mine\n');
    expect(read(f, 'README.md')).toBe('# Project\n');
    expect(f.git('status', '--porcelain')).toBe('?? notes/');
    expect(f.store.getState(f.repo.id)?.parkedRestore).toBeNull();

    // Once the files are out of the way, the same parked changes come back.
    f.git('mv', 'draft.md', 'draft-tracked.md');
    f.git('commit', '-m', 'rename');
    rmSync(join(f.dir, 'notes', 'idea.md'));
    expect(await f.parked.restore(f.repo.id, 'main')).toMatchObject({ status: 'restored' });
    expect(read(f, 'draft.md')).toBe('parked draft\n');
    expect(read(f, 'notes/idea.md')).toBe('parked idea\n');
  });

  it('when git refuses an overlapping edit after bringing the new files, it takes those files away again and says what git said, so a retry works', async () => {
    const f = await setup();
    f.write('README.md', '# parked edit\n');
    f.write('fresh/new.md', 'a new file\n');
    await f.parked.park(f.repo.id, 'main');
    f.write('README.md', '# my local edit\n');

    const result = await f.parked.restore(f.repo.id, 'main');

    expect(result.status).toBe('failed');
    expect((result as { message: string }).message).toContain('Your local changes to the following files would be overwritten by merge: README.md');
    expect(read(f, 'fresh/new.md')).toBeNull();
    expect(existsSync(join(f.dir, 'fresh'))).toBe(false);
    expect(f.git('status', '--porcelain')).toBe(' M README.md');
    expect(read(f, 'README.md')).toBe('# my local edit\n');
    expect(stashCount(f)).toBe(1);

    // The user drops the local edit and tries again: nothing was half applied, so the parked changes come back.
    f.git('checkout', '--', 'README.md');
    expect(await f.parked.restore(f.repo.id, 'main')).toMatchObject({ status: 'restored' });
    expect(read(f, 'fresh/new.md')).toBe('a new file\n');
  });

  it('a conflict of the second attempt (without the index) is a conflict, not a restore: the stash stays and the conflict files are reported', async () => {
    const f = await setup();
    f.write('README.md', '# parked version\n');
    f.git('add', 'README.md');
    f.write('other.md', 'other\n');
    await f.parked.park(f.repo.id, 'main');
    // The branch changes the same line, and the index of the parked changes cannot be put back on it.
    commit(f, 'README.md', '# committed version\n');

    const result = await f.parked.restore(f.repo.id, 'main');

    expect(result).toEqual({ status: 'conflict', files: ['README.md'] });
    expect(stashCount(f)).toBe(1);
    expect(f.store.getState(f.repo.id)?.parkedRestore).toMatchObject({ branch: 'main', files: ['README.md'] });
  });

  it('forgets an earlier conflict when the changes come back cleanly', async () => {
    const f = await setup();
    f.store.setParkedRestore(f.repo.id, { branch: 'main', sha: 'x', files: ['a.md'] });
    f.write('wip.md', 'wip\n');
    await f.parked.park(f.repo.id, 'main');

    await f.parked.restore(f.repo.id, 'main');

    expect(f.store.getState(f.repo.id)?.parkedRestore).toBeNull();
  });

  it('follows a branch that is renamed: the changes come back on the new name', async () => {
    const f = await setup();
    f.git('switch', '-c', 'feature/old');
    f.write('wip.md', 'wip\n');
    await f.parked.park(f.repo.id, 'feature/old');
    f.git('switch', 'main');

    await f.branches.rename(f.repo.id, 'feature/old', 'feature/new');

    expect((await f.parked.list(f.repo.id)).map((entry) => entry.branch)).toEqual(['feature/new']);
    expect(stashCount(f)).toBe(1);
    await f.branches.switchTo(f.repo.id, 'feature/new');
    expect(await f.parked.restore(f.repo.id, 'feature/new')).toMatchObject({ status: 'restored' });
    expect(read(f, 'wip.md')).toBe('wip\n');
  });

  it('saves the open notes before it changes anything, and works with names that have slashes and unicode', async () => {
    const f = await setup();
    f.git('switch', '-c', 'ünï/日本');
    f.write('wip.md', 'wip\n');

    await f.parked.park(f.repo.id, 'ünï/日本');

    expect(f.flushed).toContain(f.repo.id);
    expect((await f.parked.list(f.repo.id)).map((entry) => entry.branch)).toEqual(['ünï/日本']);
    expect(currentBranch(f)).toBe('ünï/日本');
  });

  it('can park changes made on a detached HEAD under a label of their own', async () => {
    const f = await setup();
    f.git('switch', '--detach');
    f.write('wip.md', 'wip\n');
    const key = detachedParkKey(f.git('rev-parse', '--short', 'HEAD'));

    await f.parked.park(f.repo.id, key);

    expect((await f.parked.list(f.repo.id)).map((entry) => entry.branch)).toEqual([key]);
  });
});
