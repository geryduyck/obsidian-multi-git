import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import type { MergeOutcome } from '../../../src/core/services/MergeFlow';
import type { ReviewList } from '../../../src/core/services/ReviewService';
import { choices, fakeMergeUi } from '../../helpers/mergeFixture';
import { createReviewFixture, ID, type ReviewFixture, type ReviewSide } from '../../helpers/reviewFixture';

const branchesOf = async (side: ReviewSide): Promise<Extract<ReviewList, { status: 'ok' }>['branches']> => {
  const list = await side.reviews.list(ID);
  if (list.status !== 'ok') throw new Error(`The list is not ok: ${list.status}`);
  return list.branches;
};

const isMerged = (outcome: Awaited<ReturnType<ReviewSide['reviewFlow']['approve']>>): Extract<MergeOutcome, { status: 'merged' }> => {
  if (outcome.status !== 'merge' || outcome.merge.status !== 'merged') throw new Error(`Not merged: ${JSON.stringify(outcome)}`);
  return outcome.merge;
};

const robFile = (f: ReviewFixture, path: string): string | null => {
  const file = join(f.collab.reviewer.dir, path);
  return existsSync(file) ? readFileSync(file, 'utf8') : null;
};

const subjects = (f: ReviewFixture, rev: string): string[] => f.robGit('log', '--format=%s', rev).split('\n');

/** Alice shares `feature/x` with two commits; Rob has fetched it and is on main. */
async function robSeesFeatureX(): Promise<ReviewFixture> {
  const f = await createReviewFixture();
  f.aliceBranch('feature/x', [
    ['intro.md', 'intro\n'],
    ['outro.md', 'outro\n'],
  ]);
  await f.rob.sync.fetch(ID);
  return f;
}

describe('ReviewFlow: approving a review (functional plan 11.2, technical plan 3.6)', () => {
  it('ACCEPTANCE FP 11.4 (3): Rob approves with a merge commit: main has the work, main is pushed, and the branch is no longer Incoming after the next fetch', async () => {
    const f = await robSeesFeatureX();
    const ui = fakeMergeUi();
    const mainBefore = f.remoteTip('main');

    const outcome = await f.rob.reviewFlow.approve(ID, 'feature/x', () => ui);

    const merged = isMerged(outcome);
    expect(outcome).toMatchObject({ status: 'merge', noteWritten: true });
    expect(merged).toMatchObject({ style: 'commit', main: 'main', push: { status: 'pushed' }, branchDelete: { status: 'skipped', reason: 'notAsked' } });

    // The dialog was told it is an approval from the shared copy, what the work is (the note is not counted), and what is ticked.
    expect(ui.requests).toHaveLength(1);
    expect(ui.requests[0]).toMatchObject({
      variant: 'approve',
      source: { ref: 'origin/feature/x', label: 'feature/x', kind: 'remote' },
      commits: 2,
      files: 2,
      subjects: ['Add intro.md', 'Add outro.md'],
      defaults: { push: true, deleteBranch: false, deleteRemoteBranch: false, deleteBranchWhenSquashing: true },
    });

    // Main has the work, in the working tree of Rob and on the shared copy.
    expect(robFile(f, 'intro.md')).toBe('intro\n');
    expect(robFile(f, 'outro.md')).toBe('outro\n');
    expect(f.robGit('branch', '--show-current')).toBe('main');
    expect(f.remoteTip('main')).not.toBe(mainBefore);
    expect(f.remoteTip('main')).toBe(f.robGit('rev-parse', 'HEAD'));
    expect(f.robGit('rev-list', '--parents', '-n', '1', 'HEAD').split(' ')).toHaveLength(3);
    // The note that says "approved" is part of what was merged.
    expect(subjects(f, 'main')).toEqual(expect.arrayContaining(['Approved', 'Add intro.md', 'Add outro.md']));

    // The branch is still on the shared copy, but it is part of main now: it is not a review any more, for anybody.
    expect(f.remoteBranches()).toEqual(['feature/x', 'main']);
    expect(await branchesOf(f.rob)).toEqual([]);
    await f.alice.sync.fetch(ID);
    expect(await branchesOf(f.alice)).toEqual([]);
    await f.rob.sync.fetch(ID);
    expect(await branchesOf(f.rob)).toEqual([]);
  });

  it('squash: main gets one commit with the work, main is pushed, and the branch on the shared copy is deleted when the dialog says so (the default for a squash)', async () => {
    const f = await robSeesFeatureX();
    const ui = fakeMergeUi({
      choose: (request) => choices({ style: 'squash', message: 'Add the intro and the outro', push: true, deleteBranch: request.defaults.deleteBranchWhenSquashing === true }),
    });

    const outcome = await f.rob.reviewFlow.approve(ID, 'feature/x', () => ui);

    expect(isMerged(outcome)).toMatchObject({ style: 'squash', push: { status: 'pushed' }, branchDelete: { status: 'deleted', where: 'remote', remoteDeleted: true } });
    expect(robFile(f, 'intro.md')).toBe('intro\n');
    expect(f.robGit('log', '-1', '--format=%B')).toBe('Add the intro and the outro');
    expect(f.robGit('rev-list', '--parents', '-n', '1', 'HEAD').split(' ')).toHaveLength(2);
    expect(f.remoteTip('main')).toBe(f.robGit('rev-parse', 'HEAD'));
    // Deleted on the shared copy, and gone from Rob's list at once (the push removed his copy of the branch too).
    expect(f.remoteBranches()).toEqual(['main']);
    expect(await branchesOf(f.rob)).toEqual([]);
    await f.alice.sync.fetch(ID);
    expect(await branchesOf(f.alice)).toEqual([]);
  });

  it('the squash message starts from the commits of the work only: the approval note is not one of them', async () => {
    const f = await robSeesFeatureX();
    const ui = fakeMergeUi({ choose: choices({ style: 'squash', message: 'Squashed', push: false }) });

    await f.rob.reviewFlow.approve(ID, 'feature/x', () => ui);

    expect(ui.requests[0]?.subjects).toEqual(['Add intro.md', 'Add outro.md']);
  });

  it('a squash that keeps the branch leaves it on the shared copy as "Approved": it never looks merged', async () => {
    const f = await robSeesFeatureX();
    const ui = fakeMergeUi({ choose: choices({ style: 'squash', message: 'Add the intro and the outro', push: true, deleteBranch: false }) });

    await f.rob.reviewFlow.approve(ID, 'feature/x', () => ui);

    expect(f.remoteBranches()).toEqual(['feature/x', 'main']);
    const [left, ...others] = await branchesOf(f.rob);
    expect(others).toEqual([]);
    expect(left).toMatchObject({ name: 'feature/x', status: 'approved', direction: 'incoming' });
  });

  it('fetches first (the dialog and "pull main first" rely on it): news that arrived on main is seen', async () => {
    const f = await robSeesFeatureX();
    // A colleague pushes to main after Rob's last fetch.
    f.aliceGit('switch', 'main');
    f.collab.sandbox.writeFile(f.collab.author.dir, 'news.md', 'news\n');
    f.aliceGit('add', '--', 'news.md');
    f.aliceGit('commit', '-m', 'News');
    f.aliceGit('push', 'origin', 'main');
    const ui = fakeMergeUi({ pullFirst: true });

    const outcome = await f.rob.reviewFlow.approve(ID, 'feature/x', () => ui);

    expect(ui.pullQuestions).toEqual([{ repoId: ID, main: 'main', upstream: 'origin/main', behind: 1 }]);
    expect(isMerged(outcome)).toMatchObject({ pulled: true, push: { status: 'pushed' } });
    expect(robFile(f, 'news.md')).toBe('news\n');
    expect(f.remoteTip('main')).toBe(f.robGit('rev-parse', 'HEAD'));
  });

  it('closing the dialog leaves the approval note on the branch: it shows as approved and a second try does not write a second note', async () => {
    const f = await robSeesFeatureX();

    const first = await f.rob.reviewFlow.approve(ID, 'feature/x', () => fakeMergeUi({ choose: null }));

    expect(first).toMatchObject({ status: 'merge', noteWritten: true, merge: { status: 'cancelled', stage: 'dialog' } });
    expect(f.robGit('branch', '--show-current')).toBe('main');
    expect(robFile(f, 'intro.md')).toBeNull();
    expect(await branchesOf(f.rob)).toMatchObject([{ name: 'feature/x', status: 'approved' }]);
    const tip = f.remoteTip('feature/x');

    const second = await f.rob.reviewFlow.approve(ID, 'feature/x', () => fakeMergeUi());

    expect(second).toMatchObject({ status: 'merge', noteWritten: false });
    expect(isMerged(second)).toMatchObject({ style: 'commit' });
    expect(subjects(f, 'main').filter((subject) => subject === 'Approved')).toHaveLength(1);
    expect(f.remoteTip('feature/x')).toBe(tip);
  });

  it('a merge that is cancelled in the conflict banner leaves the note too, and main as it was', async () => {
    const f = await createReviewFixture();
    f.aliceBranch('feature/x', [['notes.md', 'one\nFEATURE two\nthree\n']]);
    // Main changes the same line.
    f.aliceGit('switch', 'main');
    f.collab.sandbox.writeFile(f.collab.author.dir, 'notes.md', 'one\nMAIN two\nthree\n');
    f.aliceGit('add', '--', 'notes.md');
    f.aliceGit('commit', '-m', 'Main changes notes');
    f.aliceGit('push', 'origin', 'main');
    await f.rob.sync.fetch(ID);
    f.robGit('pull', '--no-rebase', '--no-edit');
    const mainBefore = f.robGit('rev-parse', 'HEAD');

    const outcome = await f.rob.reviewFlow.approve(ID, 'feature/x', () => fakeMergeUi());

    expect(outcome).toMatchObject({ status: 'merge', merge: { status: 'conflict', stage: 'merge' } });
    const cancelled = await f.rob.conflicts.cancel(ID);
    expect(cancelled.kind).toBe('merge');
    expect(f.robGit('rev-parse', 'HEAD')).toBe(mainBefore);
    expect(f.remoteBranches()).toEqual(['feature/x', 'main']);
    expect(await branchesOf(f.rob)).toMatchObject([{ name: 'feature/x', status: 'approved' }]);
  });

  it('says why nothing was done: the branch is gone, its work is in main already, or a merge waits for the user', async () => {
    const f = await robSeesFeatureX();
    const ui = fakeMergeUi();

    f.aliceGit('push', 'origin', '--delete', 'feature/x');
    expect(await f.rob.reviewFlow.approve(ID, 'feature/x', () => ui)).toEqual({ status: 'blocked', reason: 'gone' });

    const g = await robSeesFeatureX();
    g.aliceGit('switch', 'main');
    g.aliceGit('merge', '--no-ff', '-m', 'Merge feature/x', 'feature/x');
    g.aliceGit('push', 'origin', 'main');
    expect(await g.rob.reviewFlow.approve(ID, 'feature/x', () => ui)).toEqual({ status: 'blocked', reason: 'alreadyMerged' });
    expect(ui.requests).toEqual([]);
    expect(g.remoteBranches()).toEqual(['feature/x', 'main']);

    const h = await robSeesFeatureX();
    h.robGit('remote', 'remove', 'origin');
    expect(await h.rob.reviewFlow.approve(ID, 'feature/x', () => ui)).toEqual({ status: 'blocked', reason: 'noRemote' });
  });

  it('writes no note when git does not know who the reviewer is, and says what to set', async () => {
    const f = await robSeesFeatureX();
    f.robGit('config', '--unset', 'user.email');
    const before = f.remoteTip('feature/x');

    await expect(f.rob.reviewFlow.approve(ID, 'feature/x', () => fakeMergeUi())).rejects.toMatchObject({ name: 'ReviewIdentityError' });

    expect(f.remoteTip('feature/x')).toBe(before);
    expect(f.remoteTip('main')).toBe(f.robGit('rev-parse', 'origin/main'));
  });
});
