import { describe, expect, it } from 'vitest';

import { GitError } from '../../../src/core/git/errors';
import { SyncBlockedError } from '../../../src/core/services/SyncService';
import { commit } from '../../helpers/branchHelpers';
import { commitFile } from '../../helpers/gitFixtures';
import { createSyncFixture, type SyncFixture } from '../../helpers/syncFixture';

const ID = 'project';

/** A commit on top of `parent` with the same tree, not on any branch (what a review note is). */
function emptyCommitOn(f: SyncFixture, parent: string): string {
  return f.git('commit-tree', `${parent}^{tree}`, '-p', parent, '-m', 'A note');
}

describe('SyncService.push of a named branch (a review is requested for a branch the user is not on)', () => {
  it('pushes that branch, sets its upstream and leaves the branch you are on alone', async () => {
    const f = await createSyncFixture();
    f.git('switch', '-c', 'feature/other');
    commit(f, 'other.md', 'other\n');
    f.git('switch', 'main');
    const mainTip = f.git('rev-parse', 'HEAD');

    const result = await f.sync.push(ID, { branch: 'feature/other' });

    expect(result).toMatchObject({ status: 'pushed', branch: 'feature/other', remote: 'origin', setUpstream: true, ahead: null });
    expect(f.remoteBranch('feature/other')).toBe(f.git('rev-parse', 'feature/other'));
    expect(f.git('rev-parse', '--abbrev-ref', 'feature/other@{upstream}')).toBe('origin/feature/other');
    expect(f.git('branch', '--show-current')).toBe('main');
    expect(f.git('rev-parse', 'HEAD')).toBe(mainTip);

    // The next push of the same branch is a plain one, and says how many commits went.
    f.git('switch', 'feature/other');
    commit(f, 'more.md', 'more\n');
    f.git('switch', 'main');
    expect(await f.sync.push(ID, { branch: 'feature/other' })).toMatchObject({ status: 'pushed', setUpstream: false, ahead: 1 });
  });

  it('refuses a branch that does not exist', async () => {
    const f = await createSyncFixture();

    await expect(f.sync.push(ID, { branch: 'nope' })).rejects.toBeInstanceOf(SyncBlockedError);
    await expect(f.sync.push(ID, { branch: '-x' })).rejects.toMatchObject({ reason: 'missing' });
  });
});

describe('SyncService.pushOnto (a review note is sent without a checkout)', () => {
  it('sends the commit as the new end of the branch when the branch is where it was built on', async () => {
    const f = await createSyncFixture();
    f.collab.sandbox.git(f.collab.author.dir, 'push', 'origin', 'HEAD:refs/heads/feature/x');
    await f.sync.fetch(ID);
    const tip = f.remoteBranch('feature/x');
    const note = emptyCommitOn(f, tip);

    const result = await f.sync.pushOnto(ID, { branch: 'feature/x', commit: note, expectedTip: tip });

    expect(result).toEqual({ status: 'pushed' });
    expect(f.remoteBranch('feature/x')).toBe(note);
    // This computer's view of the branch moved with it.
    expect(f.git('rev-parse', 'origin/feature/x')).toBe(note);
    expect(f.git('branch', '--show-current')).toBe('main');
  });

  it('sends nothing when the branch moved on the shared copy, and says so', async () => {
    const f = await createSyncFixture();
    f.collab.sandbox.git(f.collab.author.dir, 'push', 'origin', 'HEAD:refs/heads/feature/x');
    await f.sync.fetch(ID);
    const stale = f.remoteBranch('feature/x');
    const note = emptyCommitOn(f, stale);
    f.collab.sandbox.git(f.collab.author.dir, 'switch', '-c', 'work');
    const newer = commitFile(f.collab.sandbox, f.collab.author.dir, 'w.md', 'w\n', 'Newer work');
    f.collab.sandbox.git(f.collab.author.dir, 'push', 'origin', 'work:feature/x');

    const result = await f.sync.pushOnto(ID, { branch: 'feature/x', commit: note, expectedTip: stale });

    expect(result).toEqual({ status: 'moved' });
    expect(f.remoteBranch('feature/x')).toBe(newer);
  });

  it('does not bring back a branch that was deleted on the shared copy', async () => {
    const f = await createSyncFixture();
    f.collab.sandbox.git(f.collab.author.dir, 'push', 'origin', 'HEAD:refs/heads/feature/x');
    await f.sync.fetch(ID);
    const tip = f.remoteBranch('feature/x');
    const note = emptyCommitOn(f, tip);
    f.collab.sandbox.git(f.collab.author.dir, 'push', 'origin', '--delete', 'feature/x');

    expect(await f.sync.pushOnto(ID, { branch: 'feature/x', commit: note, expectedTip: tip })).toEqual({ status: 'gone' });

    expect(f.collab.sandbox.git(f.collab.remote, 'for-each-ref', '--format=%(refname:short)', 'refs/heads')).toBe('main');
  });

  it('never forces: a commit that is not built on the branch is rejected, not written over it', async () => {
    const f = await createSyncFixture();
    f.collab.sandbox.git(f.collab.author.dir, 'push', 'origin', 'HEAD:refs/heads/feature/x');
    await f.sync.fetch(ID);
    const tip = f.remoteBranch('feature/x');
    // A commit next to the branch, not on top of it: sending it as the new end would throw the old end away.
    const sideways = f.git('commit-tree', `${tip}^{tree}`, '-m', 'Sideways');

    await expect(f.sync.pushOnto(ID, { branch: 'feature/x', commit: sideways, expectedTip: tip })).rejects.toMatchObject({ kind: 'nonFastForward' });

    expect(f.remoteBranch('feature/x')).toBe(tip);
  });

  it('refuses names and ids it cannot hand to git safely', async () => {
    const f = await createSyncFixture();

    await expect(f.sync.pushOnto(ID, { branch: '-f', commit: 'a'.repeat(40), expectedTip: 'b'.repeat(40) })).rejects.toBeInstanceOf(GitError);
    await expect(f.sync.pushOnto(ID, { branch: 'feature/x', commit: 'HEAD', expectedTip: 'b'.repeat(40) })).rejects.toBeInstanceOf(GitError);
  });
});
