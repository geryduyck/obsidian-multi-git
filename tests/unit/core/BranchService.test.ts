import { renameSync } from 'node:fs';

import { describe, expect, it } from 'vitest';

import { InvalidBranchNameError } from '../../../src/core/services/branchName';
import { BranchProtectedError, UnmergedBranchError, UnusableBranchNameError } from '../../../src/core/services/BranchService';
import { addRemote, commit, currentBranch, localBranches, read, stashCount } from '../../helpers/branchHelpers';
import { type ChangesFixture, createChangesFixture } from '../../helpers/changesFixture';
import { commitFile, setIdentity } from '../../helpers/gitFixtures';

async function setup(): Promise<ChangesFixture> {
  const f = await createChangesFixture();
  await f.store.refreshSelected();
  return f;
}

/** Reads the branches and detects the default branch again, as after a fetch. */
const snapshot = (f: ChangesFixture) => f.branches.snapshot(f.repo.id, { recomputeDefault: true });

describe('BranchService: listing (technical plan 3.5)', () => {
  it('lists local and remote branches, ahead and behind compared with main and with the upstream', async () => {
    const f = await setup();
    addRemote(f);
    f.git('switch', '-c', 'feature/a');
    commit(f, 'a1.md', '1');
    commit(f, 'a2.md', '2');
    f.git('push', '-u', 'origin', 'feature/a');
    commit(f, 'a3.md', '3');
    f.git('switch', 'main');
    commit(f, 'm1.md', 'm');
    f.git('switch', 'feature/a');

    const { listing, defaultBranch } = await snapshot(f);

    expect(defaultBranch).toBe('main');
    const a = listing.local.find((branch) => branch.name === 'feature/a');
    expect(a).toMatchObject({ current: true, upstream: 'origin/feature/a', ahead: 1, behind: 0, aheadOfDefault: 3, behindDefault: 1, upstreamGone: false });
    expect(listing.local.find((branch) => branch.name === 'main')).toMatchObject({ current: false, aheadOfDefault: null, behindDefault: null, ahead: 1, behind: 0 });
    expect(listing.remote.map((branch) => `${branch.remote}/${branch.name}`).sort()).toEqual(['origin/feature/a', 'origin/main']);
    expect(listing.local.every((branch) => branch.date > 0 && branch.sha.length === 40)).toBe(true);
  });

  it('hides ahead and behind for a branch without an upstream, and reports an upstream that is gone', async () => {
    const f = await setup();
    const remote = addRemote(f);
    f.git('switch', '-c', 'local-only');
    f.git('switch', '-c', 'will-vanish');
    f.git('push', '-u', 'origin', 'will-vanish');
    f.sandbox.git(remote, 'branch', '-D', 'will-vanish');
    f.git('fetch', '--prune', 'origin');

    const { listing } = await snapshot(f);

    expect(listing.local.find((branch) => branch.name === 'local-only')).toMatchObject({ upstream: null, ahead: null, behind: null, upstreamGone: false });
    expect(listing.local.find((branch) => branch.name === 'will-vanish')).toMatchObject({ upstreamGone: true, ahead: null, behind: null });
  });

  it('reads the branches into the store, with the default branch and one entry for the current branch', async () => {
    const f = await setup();
    f.git('switch', '-c', 'feature/x');

    await f.store.refreshStatus(f.repo.id);
    await f.store.refreshBranches(f.repo.id);

    const state = f.store.getState(f.repo.id);
    expect(state?.defaultBranch).toBe('main');
    expect(state?.branches?.local.filter((branch) => branch.current).map((branch) => branch.name)).toEqual(['feature/x']);
  });

  it('knows the recent branches from the reflog, newest first', async () => {
    const f = await setup();
    f.git('switch', '-c', 'a');
    f.git('switch', '-c', 'b');
    f.git('switch', 'main');

    const { listing } = await snapshot(f);

    expect(listing.recent.slice(0, 3)).toEqual(['main', 'b', 'a']);
  });

  it('shows a detached HEAD as no current branch', async () => {
    const f = await setup();
    f.git('switch', '--detach');

    const { listing } = await snapshot(f);
    await f.store.refreshStatus(f.repo.id);

    expect(listing.local.some((branch) => branch.current)).toBe(false);
    expect(f.store.getState(f.repo.id)?.summary).toMatchObject({ detached: true, branch: null });
    expect(f.store.getState(f.repo.id)?.summary?.detachedAt).toHaveLength(7);
  });
});

describe('BranchService: default branch detection (technical plan 3.5)', () => {
  it('uses the main branch the user chose in the settings, when it exists', async () => {
    const f = await setup();
    f.git('branch', 'develop');
    f.overrides[f.repo.id] = 'develop';

    expect((await snapshot(f)).defaultBranch).toBe('develop');
  });

  it('ignores a chosen branch that does not exist', async () => {
    const f = await setup();
    f.overrides[f.repo.id] = 'not-there';

    expect((await snapshot(f)).defaultBranch).toBe('main');
  });

  it('follows the remote HEAD before a local main', async () => {
    const f = await setup();
    addRemote(f);
    f.git('switch', '-c', 'develop');
    f.git('push', 'origin', 'develop');
    f.git('remote', 'set-head', 'origin', 'develop');

    expect((await snapshot(f)).defaultBranch).toBe('develop');
  });

  it('takes a local main, then a local master, then the branch you are on', async () => {
    const f = await setup();
    f.git('branch', 'master');
    expect((await snapshot(f)).defaultBranch).toBe('main');

    f.git('branch', '-m', 'main', 'trunk');
    expect((await snapshot(f)).defaultBranch).toBe('master');

    f.git('branch', '-D', 'master');
    expect((await snapshot(f)).defaultBranch).toBe('trunk');
  });

  it('keeps the detected branch until it is asked to look again (after a fetch or a changed setting)', async () => {
    const f = await setup();
    f.git('branch', 'develop');
    await f.store.refreshBranches(f.repo.id);
    expect(f.store.getState(f.repo.id)?.defaultBranch).toBe('main');

    f.overrides[f.repo.id] = 'develop';
    await f.store.refreshBranches(f.repo.id);
    expect(f.store.getState(f.repo.id)?.defaultBranch).toBe('main');

    await f.store.refreshBranches(f.repo.id, { recomputeDefault: true });
    expect(f.store.getState(f.repo.id)?.defaultBranch).toBe('develop');
  });

  it('looks again when the cached branch no longer exists', async () => {
    const f = await setup();
    f.git('branch', 'develop');
    f.overrides[f.repo.id] = 'develop';
    await f.store.refreshBranches(f.repo.id, { recomputeDefault: true });
    f.git('branch', '-D', 'develop');

    await f.store.refreshBranches(f.repo.id);

    expect(f.store.getState(f.repo.id)?.defaultBranch).toBe('main');
  });
});

describe('BranchService: create (functional plan 7.2)', () => {
  it('moves uncommitted changes to the new branch, staged, changed and new files alike, when starting from the current branch', async () => {
    const f = await setup();
    f.write('README.md', '# changed\n');
    f.write('staged.md', 'staged\n');
    f.git('add', 'staged.md');
    f.write('new.md', 'untracked\n');
    const before = f.git('status', '--porcelain');

    const { name } = await f.branches.create(f.repo.id, 'feature/intro', { type: 'head' });

    expect(name).toBe('feature/intro');
    expect(currentBranch(f)).toBe('feature/intro');
    expect(f.git('status', '--porcelain')).toBe(before);
    expect(read(f, 'README.md')).toBe('# changed\n');
    expect(stashCount(f)).toBe(0);
  });

  it('starts from main and carries the changes along, also when the branch you are on is somewhere else', async () => {
    const f = await setup();
    f.git('switch', '-c', 'other');
    commit(f, 'other.md', 'other work');
    f.write('unrelated.md', 'mine\n');
    const main = f.git('rev-parse', 'main');

    await f.branches.create(f.repo.id, 'from-main', { type: 'local', name: 'main' });

    expect(f.git('rev-parse', 'HEAD')).toBe(main);
    expect(f.git('rev-parse', 'from-main')).toBe(main);
    expect(read(f, 'other.md')).toBeNull();
    expect(read(f, 'unrelated.md')).toBe('mine\n');
  });

  it('refuses to start from main when the changes clash with the files of main, keeps everything as it was, and says it is a clash', async () => {
    const f = await setup();
    f.git('switch', '-c', 'other');
    commit(f, 'README.md', '# other version\n');
    f.write('README.md', '# my unfinished edit\n');

    await expect(f.branches.create(f.repo.id, 'from-main', { type: 'local', name: 'main' })).rejects.toMatchObject({ kind: 'dirtyTree' });

    expect(localBranches(f)).toEqual(['main', 'other']);
    expect(currentBranch(f)).toBe('other');
    expect(read(f, 'README.md')).toBe('# my unfinished edit\n');
  });

  it('starts from the current branch when asked, which has the commits of that branch', async () => {
    const f = await setup();
    f.git('switch', '-c', 'other');
    const tip = commit(f, 'other.md', 'other work');

    await f.branches.create(f.repo.id, 'next', { type: 'head' });

    expect(f.git('rev-parse', 'HEAD')).toBe(tip);
  });

  it('starts from any branch, also one of the remote, and does not make the new branch track it', async () => {
    const f = await setup();
    addRemote(f);
    f.git('switch', '-c', 'feature/a');
    commit(f, 'a.md', 'a');
    f.git('push', '-u', 'origin', 'feature/a');
    f.git('switch', 'main');

    await f.branches.create(f.repo.id, 'from-remote', { type: 'remote', remote: 'origin', name: 'feature/a' });

    expect(f.git('rev-parse', 'HEAD')).toBe(f.git('rev-parse', 'origin/feature/a'));
    expect(f.git('for-each-ref', '--format=%(upstream)', 'refs/heads/from-remote')).toBe('');
  });

  it('starts at one commit of the history (the History tab), moves the changes along, and refuses anything that is no commit id', async () => {
    const f = await setup();
    const first = f.git('rev-parse', 'HEAD');
    commit(f, 'later.md', 'later');
    f.write('README.md', '# my changes\n');

    await f.branches.create(f.repo.id, 'from-commit', { type: 'commit', sha: first.slice(0, 10) });

    expect(currentBranch(f)).toBe('from-commit');
    expect(f.git('rev-parse', 'HEAD')).toBe(first);
    expect(read(f, 'README.md')).toBe('# my changes\n');
    await expect(f.branches.create(f.repo.id, 'bad-one', { type: 'commit', sha: '--detach' })).rejects.toThrow('not a commit id');
    await expect(f.branches.create(f.repo.id, 'gone', { type: 'commit', sha: 'deadbeefdeadbeef' })).rejects.toThrow('was not found');
    expect(localBranches(f)).not.toContain('bad-one');
    expect(localBranches(f)).not.toContain('gone');
  });

  it('refuses an invalid or taken name, explains why, and creates nothing', async () => {
    const f = await setup();
    f.git('branch', 'taken');

    const attempt = async (name: string): Promise<string> => {
      try {
        await f.branches.create(f.repo.id, name, { type: 'head' });
        return 'created';
      } catch (error) {
        return error instanceof InvalidBranchNameError ? error.problem.code : 'other';
      }
    };

    expect(await attempt('has space')).toBe('spaces');
    expect(await attempt('bad~name')).toBe('badCharacters');
    expect(await attempt('Taken')).toBe('exists');
    expect(await attempt('taken/sub')).toBe('insideExisting');
    expect(await attempt('@{-1}')).not.toBe('created');
    expect(await attempt('')).toBe('empty');
    expect(localBranches(f)).toEqual(['main', 'taken']);
    expect(currentBranch(f)).toBe('main');
  });

  it('trims the name, and creates a branch in a repository without commits', async () => {
    const f = await createChangesFixture({ commits: false });
    await f.store.refreshSelected();

    await f.branches.create(f.repo.id, '  first  ', { type: 'head' });

    expect(f.git('symbolic-ref', '--short', 'HEAD')).toBe('first');
  });

  it('creates a branch from a detached HEAD, keeping the changes', async () => {
    const f = await setup();
    f.git('switch', '--detach');
    f.write('draft.md', 'draft\n');

    await f.branches.create(f.repo.id, 'rescue', { type: 'head' });

    expect(currentBranch(f)).toBe('rescue');
    expect(read(f, 'draft.md')).toBe('draft\n');
  });

  it('refreshes the status and the branches of the store afterwards, so the screens follow', async () => {
    const f = await setup();

    await f.branches.create(f.repo.id, 'shown', { type: 'head' });

    expect(f.store.getState(f.repo.id)?.status?.branch.head).toBe('shown');
    expect(f.store.getState(f.repo.id)?.branches?.local.map((branch) => branch.name).sort()).toEqual(['main', 'shown']);
  });
});

describe('BranchService: switch and check out', () => {
  it('switches to a local branch, and saves the open notes first', async () => {
    const f = await setup();
    f.git('branch', 'other');

    await f.branches.switchTo(f.repo.id, 'other');

    expect(currentBranch(f)).toBe('other');
    expect(f.flushed).toContain(f.repo.id);
  });

  it('checks out a remote branch as a local branch that tracks it', async () => {
    const f = await setup();
    addRemote(f);
    f.git('switch', '-c', 'feature/a');
    commit(f, 'a.md', 'a');
    f.git('push', '-u', 'origin', 'feature/a');
    f.git('switch', 'main');
    f.git('branch', '-D', 'feature/a');

    await f.branches.checkoutRemote(f.repo.id, 'origin', 'feature/a');

    expect(currentBranch(f)).toBe('feature/a');
    expect(f.git('rev-parse', '--abbrev-ref', 'feature/a@{upstream}')).toBe('origin/feature/a');
    expect(read(f, 'a.md')).toBe('a');
  });

  it('simply switches when the local branch with that name exists already', async () => {
    const f = await setup();
    addRemote(f);
    f.git('switch', '-c', 'feature/a');
    f.git('push', '-u', 'origin', 'feature/a');
    f.git('switch', 'main');

    await f.branches.checkoutRemote(f.repo.id, 'origin', 'feature/a');

    expect(currentBranch(f)).toBe('feature/a');
  });

  it('never hands a name that looks like an option to git', async () => {
    const f = await setup();

    await expect(f.branches.switchTo(f.repo.id, '--detach')).rejects.toBeInstanceOf(UnusableBranchNameError);
    await expect(f.branches.delete(f.repo.id, '-D', { discardUnmerged: true, deleteRemote: false })).rejects.toBeInstanceOf(UnusableBranchNameError);
    expect(currentBranch(f)).toBe('main');
  });
});

describe('BranchService: rename (functional plan 7.4)', () => {
  it('renames a branch, also the one you are on, and leaves the branch of the remote alone', async () => {
    const f = await setup();
    addRemote(f);
    f.git('switch', '-c', 'old-name');
    f.git('push', '-u', 'origin', 'old-name');

    await f.branches.rename(f.repo.id, 'old-name', 'new-name');

    expect(currentBranch(f)).toBe('new-name');
    expect(localBranches(f)).toEqual(['main', 'new-name']);
    expect(f.git('ls-remote', '--heads', 'origin')).toContain('refs/heads/old-name');
    expect(f.git('ls-remote', '--heads', 'origin')).not.toContain('new-name');
  });

  it('moves the colour of the branch to the new name', async () => {
    const f = await setup();
    f.git('branch', 'old-name');
    await f.store.refreshBranches(f.repo.id);
    const colour = f.colours.colourOf(f.repo.id, 'old-name');
    expect(colour).not.toBeNull();

    await f.branches.rename(f.repo.id, 'old-name', 'new-name');

    expect(f.colours.colourOf(f.repo.id, 'new-name')).toBe(colour);
    expect(f.colours.colourOf(f.repo.id, 'old-name')).toBeNull();
  });

  it('refuses a name that is taken or invalid, and a branch that is main', async () => {
    const f = await setup();
    f.git('branch', 'a');
    f.git('branch', 'b');

    await expect(f.branches.rename(f.repo.id, 'a', 'b')).rejects.toMatchObject({ problem: { code: 'exists' } });
    await expect(f.branches.rename(f.repo.id, 'a', 'x y')).rejects.toBeInstanceOf(InvalidBranchNameError);
    await expect(f.branches.rename(f.repo.id, 'main', 'primary')).rejects.toBeInstanceOf(BranchProtectedError);
    expect(localBranches(f)).toEqual(['a', 'b', 'main']);
  });

  it('allows a change of capitals in the name of the branch itself', async () => {
    const f = await setup();
    f.git('branch', 'intro');

    await f.branches.rename(f.repo.id, 'intro', 'Intro');

    expect(localBranches(f)).toContain('Intro');
  });
});

describe('BranchService: delete (functional plan 7.4, technical plan 6)', () => {
  it('never deletes main, however it is asked', async () => {
    const f = await setup();
    f.git('switch', '-c', 'other');

    for (const discardUnmerged of [false, true]) {
      await expect(f.branches.delete(f.repo.id, 'main', { discardUnmerged, deleteRemote: true })).rejects.toMatchObject({ reason: 'default' });
    }
    expect(localBranches(f)).toEqual(['main', 'other']);
  });

  it('never deletes the branch you are on', async () => {
    const f = await setup();
    f.git('switch', '-c', 'current');

    await expect(f.branches.delete(f.repo.id, 'current', { discardUnmerged: true, deleteRemote: false })).rejects.toBeInstanceOf(BranchProtectedError);
    expect(localBranches(f)).toContain('current');
  });

  it('protects the main branch the user chose in the settings, not a branch called main', async () => {
    const f = await setup();
    f.git('branch', 'develop');
    f.overrides[f.repo.id] = 'develop';

    await expect(f.branches.delete(f.repo.id, 'develop', { discardUnmerged: true, deleteRemote: false })).rejects.toMatchObject({ reason: 'default' });
    expect(localBranches(f)).toContain('develop');
  });

  it('asks for confirmation before it deletes commits that are not in main, and says how many', async () => {
    const f = await setup();
    f.git('switch', '-c', 'unmerged');
    commit(f, 'a.md', 'a');
    commit(f, 'b.md', 'b');
    f.git('switch', 'main');

    const plan = await f.branches.describeDelete(f.repo.id, 'unmerged');
    expect(plan).toMatchObject({ notInDefault: 2, isDefault: false, isCurrent: false, hasParked: false, remoteBranch: null });

    const attempt = f.branches.delete(f.repo.id, 'unmerged', { discardUnmerged: false, deleteRemote: false });
    await expect(attempt).rejects.toBeInstanceOf(UnmergedBranchError);
    await expect(attempt).rejects.toMatchObject({ count: 2, branch: 'unmerged' });
    expect(localBranches(f)).toContain('unmerged');

    await f.branches.delete(f.repo.id, 'unmerged', { discardUnmerged: true, deleteRemote: false });
    expect(localBranches(f)).toEqual(['main']);
  });

  it('deletes a branch whose work is in main without asking, even from a branch that does not have that work', async () => {
    const f = await setup();
    f.git('branch', 'elsewhere');
    f.git('switch', '-c', 'merged');
    commit(f, 'm.md', 'm');
    f.git('switch', 'main');
    f.git('merge', '--no-ff', '--no-edit', 'merged');
    f.git('switch', 'elsewhere');

    expect(await f.branches.describeDelete(f.repo.id, 'merged')).toMatchObject({ notInDefault: 0 });
    await f.branches.delete(f.repo.id, 'merged', { discardUnmerged: false, deleteRemote: false });

    expect(localBranches(f)).toEqual(['elsewhere', 'main']);
  });

  it('deletes the branch on the remote only when that is asked for', async () => {
    const f = await setup();
    addRemote(f);
    for (const name of ['keep-remote', 'drop-remote']) {
      f.git('switch', '-c', name);
      f.git('push', '-u', 'origin', name);
      f.git('switch', 'main');
    }

    expect((await f.branches.describeDelete(f.repo.id, 'drop-remote')).remoteBranch).toEqual({ remote: 'origin', name: 'drop-remote', notInDefault: 0 });
    const kept = await f.branches.delete(f.repo.id, 'keep-remote', { discardUnmerged: false, deleteRemote: false });
    const dropped = await f.branches.delete(f.repo.id, 'drop-remote', { discardUnmerged: false, deleteRemote: true });

    expect(kept).toEqual({ remoteDeleted: false, remoteError: null, remoteKept: null });
    expect(dropped).toEqual({ remoteDeleted: true, remoteError: null, remoteKept: null });
    const heads = f.git('ls-remote', '--heads', 'origin');
    expect(heads).toContain('refs/heads/keep-remote');
    expect(heads).not.toContain('drop-remote');
    expect(localBranches(f)).toEqual(['main']);
  });

  it('still deletes the local branch, and keeps the shared copy and says so, when the remote cannot be reached', async () => {
    const f = await setup();
    const remote = addRemote(f);
    f.git('switch', '-c', 'orphan');
    f.git('push', '-u', 'origin', 'orphan');
    f.git('switch', 'main');
    renameSync(remote, `${remote}-away`);

    const result = await f.branches.delete(f.repo.id, 'orphan', { discardUnmerged: false, deleteRemote: true });

    // The shared copy could not be looked at, so it is not deleted (and nothing is guessed about what is on it).
    expect(result).toEqual({ remoteDeleted: false, remoteError: null, remoteKept: 'unreadable' });
    expect(localBranches(f)).toEqual(['main']);
    renameSync(`${remote}-away`, remote);
    expect(f.git('ls-remote', '--heads', 'origin')).toContain('refs/heads/orphan');
  });

  it('never deletes commits that only exist on the shared copy: they are counted, need the same confirmation, and nothing is deleted without it', async () => {
    const f = await setup();
    const remote = addRemote(f);
    f.git('switch', '-c', 'shared');
    commit(f, 's.md', 's');
    f.git('push', '-u', 'origin', 'shared');
    f.git('switch', 'main');
    f.git('merge', '--no-ff', '--no-edit', 'shared');
    // A colleague adds two commits to the shared copy. This computer has not fetched them.
    const colleague = f.sandbox.path('colleague');
    f.sandbox.git(f.sandbox.root, 'clone', remote, colleague);
    setIdentity(f.sandbox, colleague, { name: 'Colleague', email: 'colleague@example.test' });
    f.sandbox.git(colleague, 'switch', 'shared');
    const late = [commitFile(f.sandbox, colleague, 'c1.md', '1', 'Colleague one'), commitFile(f.sandbox, colleague, 'c2.md', '2', 'Colleague two')];
    f.sandbox.git(colleague, 'push', 'origin', 'shared');

    // The plan tells what is on the shared copy, as the remote has it now (not as the last fetch left it).
    expect(await f.branches.describeDelete(f.repo.id, 'shared')).toMatchObject({ notInDefault: 0, remoteBranch: { remote: 'origin', name: 'shared', notInDefault: 2 } });

    const attempt = f.branches.delete(f.repo.id, 'shared', { discardUnmerged: false, deleteRemote: true });
    await expect(attempt).rejects.toBeInstanceOf(UnmergedBranchError);
    await expect(attempt).rejects.toMatchObject({ count: 0, sharedCount: 2 });
    await expect(f.branches.deleteRemote(f.repo.id, 'origin', 'shared')).rejects.toMatchObject({ name: 'UnmergedBranchError', sharedCount: 2 });
    expect(localBranches(f)).toContain('shared');
    expect(f.git('ls-remote', '--heads', 'origin', 'refs/heads/shared')).toContain(late[1] as string);

    // Without the shared copy the local branch can go as before: its own work is in main.
    expect(await f.branches.delete(f.repo.id, 'shared', { discardUnmerged: false, deleteRemote: false })).toMatchObject({ remoteDeleted: false });
    expect(f.git('ls-remote', '--heads', 'origin')).toContain('refs/heads/shared');

    // With the confirmation the shared copy goes too.
    expect(await f.branches.deleteRemote(f.repo.id, 'origin', 'shared', { discardUnmerged: true })).toMatchObject({ remoteDeleted: true });
    expect(f.git('ls-remote', '--heads', 'origin')).not.toContain('shared');
  });

  it('tells the confirmation dialog about parked changes', async () => {
    const f = await setup();
    f.git('switch', '-c', 'has-parked');
    f.write('wip.md', 'wip\n');
    await f.parked.park(f.repo.id, 'has-parked');
    f.git('switch', 'main');

    expect(await f.branches.describeDelete(f.repo.id, 'has-parked')).toMatchObject({ hasParked: true });
    await f.branches.delete(f.repo.id, 'has-parked', { discardUnmerged: false, deleteRemote: false });
    // The parked changes are not deleted with the branch.
    expect(stashCount(f)).toBe(1);
  });
});
