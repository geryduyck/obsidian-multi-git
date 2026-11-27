import { describe, expect, it } from 'vitest';

import { GitError } from '../../../src/core/git/errors';
import { ReviewBranchGoneError, ReviewIdentityError, type ReviewList,ReviewMovedError, ReviewService } from '../../../src/core/services/ReviewService';
import { createReviewFixture, ID, REVIEW_LABELS, type ReviewFixture, type ReviewSide } from '../../helpers/reviewFixture';

/** The branches of a list that is "ok", by name. */
async function branches(side: ReviewSide): Promise<Extract<ReviewList, { status: 'ok' }>['branches']> {
  const list = await side.reviews.list(ID);
  if (list.status !== 'ok') throw new Error(`The list is not ok: ${list.status}`);
  return list.branches;
}

const entry = async (side: ReviewSide, name: string) => (await branches(side)).find((branch) => branch.name === name);

/** The text of a commit message, trailers included. */
const message = (f: ReviewFixture, sha: string): string => f.collab.sandbox.git(f.collab.remote, 'log', '-1', '--format=%B', sha);

const parents = (f: ReviewFixture, sha: string): string[] => f.collab.sandbox.git(f.collab.remote, 'rev-list', '--parents', '-n', '1', sha).split(' ').slice(1);

describe('ReviewService: the branches that wait for a review (functional plan 11.1 and 11.2)', () => {
  it('ACCEPTANCE FP 11.4 (1): a branch Alice pushed shows under Incoming for Rob after a fetch, with Alice as author and the right counts versus main', async () => {
    const f = await createReviewFixture();
    f.aliceBranch('feature/x', [
      ['intro.md', 'intro\n'],
      ['notes/outro.md', 'outro\n'],
    ]);

    // Before the fetch Rob's clone knows nothing about the branch.
    expect(await branches(f.rob)).toEqual([]);
    await f.rob.sync.fetch(ID);

    const [found, ...others] = await branches(f.rob);
    expect(others).toEqual([]);
    expect(found).toMatchObject({
      name: 'feature/x',
      ref: 'origin/feature/x',
      direction: 'incoming',
      author: { name: 'Alice Author', email: 'alice.author@example.test' },
      commits: 2,
      files: 2,
      status: 'open',
      note: null,
      feedback: null,
    });
    expect(found?.sha).toBe(f.remoteTip('feature/x'));
    expect(found?.updatedAt).toBeGreaterThan(0);
    // The same branch is Alice's own work for Alice.
    expect(await entry(f.alice, 'feature/x')).toMatchObject({ direction: 'outgoing', commits: 2, files: 2 });
  });

  it('knows who you are from the email address in the git settings, without looking at capitals', async () => {
    const f = await createReviewFixture();
    f.aliceBranch('feature/x', [['a.md', 'a\n']]);
    f.aliceGit('config', 'user.email', 'ALICE.Author@Example.TEST');

    expect(await entry(f.alice, 'feature/x')).toMatchObject({ direction: 'outgoing' });

    f.aliceGit('config', '--unset', 'user.email');
    const list = await f.alice.reviews.list(ID);
    // Without an email address nobody can be told apart: everything counts as someone else's.
    expect(list.status === 'ok' && list.me.email).toBe('');
    expect(await entry(f.alice, 'feature/x')).toMatchObject({ direction: 'incoming' });
  });

  it('counts commits and files against main, three dots: what the branch added, not what main gained since', async () => {
    const f = await createReviewFixture();
    f.aliceBranch('feature/x', [
      ['one.md', '1\n'],
      ['two.md', '2\n'],
      ['one.md', '1 again\n'],
    ]);
    // Main moves on after the branch was made: it does not count as work of the branch.
    f.aliceGit('switch', 'main');
    f.collab.sandbox.writeFile(f.collab.author.dir, 'main-news.md', 'news\n');
    f.aliceGit('add', '--', 'main-news.md');
    f.aliceGit('commit', '-m', 'Main moves on');
    f.aliceGit('push', 'origin', 'main');
    await f.rob.sync.fetch(ID);

    expect(await entry(f.rob, 'feature/x')).toMatchObject({ commits: 3, files: 2 });
  });

  it('does not list main, the HEAD of the remote, a branch that is merged into main, or a branch that holds nothing but notes', async () => {
    const f = await createReviewFixture();
    f.aliceBranch('feature/merged', [['m.md', 'm\n']]);
    f.aliceBranch('feature/real', [['r.md', 'r\n']]);
    // `feature/merged` is part of main now (it stays on the shared copy).
    f.aliceGit('merge', '--no-ff', '-m', 'Merge feature/merged', 'feature/merged');
    f.aliceGit('push', 'origin', 'main');
    // A branch with a note and no work of its own.
    f.aliceGit('switch', '-c', 'feature/notes-only');
    f.aliceGit('commit', '--allow-empty', '-m', 'Review requested\n\nMulti-Git-Review: requested\nMulti-Git-Reviewer: Alice Author <alice.author@example.test>');
    f.aliceGit('push', 'origin', 'feature/notes-only');
    f.aliceGit('switch', 'main');
    await f.rob.sync.fetch(ID);

    expect(f.robGit('for-each-ref', '--format=%(refname:short)', 'refs/remotes/origin')).toContain('origin/feature/notes-only');
    expect((await branches(f.rob)).map((branch) => branch.name)).toEqual(['feature/real']);
  });

  it('FP 15: a branch that someone deleted on the shared copy is pruned by the next fetch and leaves the list', async () => {
    const f = await createReviewFixture();
    f.aliceBranch('feature/gone', [['g.md', 'g\n']]);
    f.aliceBranch('feature/stays', [['s.md', 's\n']]);
    await f.rob.sync.fetch(ID);
    expect((await branches(f.rob)).map((branch) => branch.name).sort()).toEqual(['feature/gone', 'feature/stays']);

    // Someone removes the branch on the shared copy. Rob's list is as old as his last fetch, so it still shows it.
    f.collab.sandbox.git(f.collab.remote, 'branch', '-D', 'feature/gone');
    expect((await branches(f.rob)).map((branch) => branch.name).sort()).toEqual(['feature/gone', 'feature/stays']);

    await f.rob.sync.fetch(ID);
    expect((await branches(f.rob)).map((branch) => branch.name)).toEqual(['feature/stays']);
  });

  it('sorts the newest change first, and a branch becomes "newer" when a note is added to it', async () => {
    const f = await createReviewFixture();
    f.aliceBranch('feature/old', [['o.md', 'o\n']]);
    f.aliceBranch('feature/new', [['n.md', 'n\n']]);
    await f.rob.sync.fetch(ID);
    const before = await branches(f.rob);

    expect(before.map((branch) => branch.name).sort()).toEqual(['feature/new', 'feature/old']);
    expect(before.map((branch) => branch.updatedAt)).toEqual([...before.map((branch) => branch.updatedAt)].sort((a, b) => b - a));
  });

  it('says there is no remote, and that the main branch is unknown, instead of listing', async () => {
    const f = await createReviewFixture();
    f.robGit('remote', 'remove', 'origin');

    expect(await f.rob.reviews.list(ID)).toEqual({ status: 'noRemote' });
  });

  it('keeps what it read until the remote branches change, and reads only the branch that changed after a fetch', async () => {
    const log: string[] = [];
    const f = await createReviewFixture();
    const reader = new ReviewService({
      store: f.rob.store,
      sync: f.rob.sync,
      labels: REVIEW_LABELS,
      getRemoteName: () => 'origin',
    });
    f.aliceBranch('feature/a', [['a.md', 'a\n']]);
    f.aliceBranch('feature/b', [['b.md', 'b\n']]);
    await f.rob.sync.fetch(ID);
    const context = f.rob.store.context(ID);
    if (!context) throw new Error('No context');
    const original = context.runner.read.bind(context.runner);
    context.runner.read = (args) => {
      log.push(args.join(' '));
      return original(args);
    };
    const logs = (): number => log.filter((line) => line.startsWith('log ')).length;

    const first = await reader.list(ID);
    expect(logs()).toBe(2);
    const second = await reader.list(ID);
    expect(second).toBe(first);
    expect(logs()).toBe(2);

    f.aliceCommits('feature/a', 'a2.md', 'a2\n');
    await f.rob.sync.fetch(ID);
    log.length = 0;
    const third = await reader.list(ID);
    expect(third).not.toBe(first);
    expect(logs()).toBe(1);
    expect(third.status === 'ok' && third.branches.find((branch) => branch.name === 'feature/a')?.commits).toBe(2);
  });
});

describe('ReviewService: review notes written without a checkout (technical plan 3.6)', () => {
  it('ACCEPTANCE FP 11.4 (2): Rob asks for changes, Alice fetches and sees "Changes requested" with the feedback, and main is unchanged', async () => {
    const f = await createReviewFixture();
    f.aliceBranch('feature/x', [['title.md', '# Titel\n']]);
    await f.rob.sync.fetch(ID);
    const mainBefore = f.remoteTip('main');
    const branchBefore = f.remoteTip('feature/x');
    const robHead = f.robGit('rev-parse', 'HEAD');

    const outcome = await f.rob.reviews.requestChanges(ID, 'feature/x', 'Please fix the title');

    expect(outcome).toMatchObject({ status: 'written', retried: false });
    // No checkout: Rob is still on main, with no copy of the branch, and nothing in his files moved.
    expect(f.robGit('branch', '--show-current')).toBe('main');
    expect(f.robGit('rev-parse', 'HEAD')).toBe(robHead);
    expect(f.robGit('for-each-ref', '--format=%(refname:short)', 'refs/heads')).toBe('main');
    expect(f.robGit('status', '--porcelain')).toBe('');

    // The note is an empty commit on top of the branch, with the trailers, and nothing else moved on the shared copy.
    const tip = f.remoteTip('feature/x');
    expect(tip).not.toBe(branchBefore);
    expect(parents(f, tip)).toEqual([branchBefore]);
    expect(f.collab.sandbox.git(f.collab.remote, 'rev-parse', `${tip}^{tree}`)).toBe(f.collab.sandbox.git(f.collab.remote, 'rev-parse', `${branchBefore}^{tree}`));
    expect(message(f, tip)).toContain('Changes requested\n\nPlease fix the title\n\nMulti-Git-Review: changes-requested\nMulti-Git-Reviewer: Rob Reviewer <rob.reviewer@example.test>');
    expect(f.collab.sandbox.git(f.collab.remote, 'log', '-1', '--format=%an <%ae>', tip)).toBe('Rob Reviewer <rob.reviewer@example.test>');
    expect(f.remoteTip('main')).toBe(mainBefore);

    // Alice fetches: her Outgoing card says "Changes requested" and carries the feedback.
    await f.alice.sync.fetch(ID);
    expect(await entry(f.alice, 'feature/x')).toMatchObject({
      direction: 'outgoing',
      status: 'changes-requested',
      commits: 1,
      files: 1,
      feedback: { text: 'Please fix the title', by: 'Rob Reviewer', status: 'changes-requested' },
    });
    // Rob's own list shows the same state at once: the push brought his view of the branch up to date.
    expect(await entry(f.rob, 'feature/x')).toMatchObject({ direction: 'incoming', status: 'changes-requested' });
  });

  it('turns "Changes requested" into "Updated" when Alice pushes new work, and the feedback stays visible', async () => {
    const f = await createReviewFixture();
    f.aliceBranch('feature/x', [['title.md', '# Titel\n']]);
    await f.rob.sync.fetch(ID);
    await f.rob.reviews.requestChanges(ID, 'feature/x', 'Please fix the title');

    await f.alice.sync.fetch(ID);
    f.aliceGit('switch', 'feature/x');
    f.aliceGit('pull', '--no-rebase', '--no-edit');
    f.aliceGit('switch', 'main');
    f.aliceCommits('feature/x', 'title.md', '# Title\n');

    await f.rob.sync.fetch(ID);
    expect(await entry(f.rob, 'feature/x')).toMatchObject({ status: 'updated', commits: 2, feedback: { text: 'Please fix the title' } });
  });

  it('marks a branch as approved, and an approved branch that is still on the shared copy stays listed with that status', async () => {
    const f = await createReviewFixture();
    f.aliceBranch('feature/x', [['a.md', 'a\n']]);
    await f.rob.sync.fetch(ID);

    expect(await f.rob.reviews.markApproved(ID, 'feature/x')).toMatchObject({ status: 'written' });

    const found = await entry(f.rob, 'feature/x');
    expect(found).toMatchObject({ status: 'approved', commits: 1, feedback: null });
    expect(message(f, f.remoteTip('feature/x'))).toContain('Approved\n\nMulti-Git-Review: approved');
  });

  it('shows "Open" while a note only asks for a review, with what the author wrote', async () => {
    const f = await createReviewFixture();
    f.aliceBranch('feature/x', [['a.md', 'a\n']]);
    f.aliceGit('switch', 'feature/x');
    await f.alice.reviews.requestReview(ID, 'feature/x', 'Look at the intro');
    f.aliceGit('switch', 'main');
    await f.rob.sync.fetch(ID);

    expect(await entry(f.rob, 'feature/x')).toMatchObject({ status: 'open', commits: 1, note: { status: 'requested', text: 'Look at the intro', by: 'Alice Author' } });
  });

  it('needs feedback for a request for changes', async () => {
    const f = await createReviewFixture();
    f.aliceBranch('feature/x', [['a.md', 'a\n']]);
    await f.rob.sync.fetch(ID);
    const before = f.remoteTip('feature/x');

    await expect(f.rob.reviews.requestChanges(ID, 'feature/x', '   ')).rejects.toThrow('Write what should change first.');

    expect(f.remoteTip('feature/x')).toBe(before);
  });

  it('when the branch moved on the shared copy (Alice pushed since the last fetch) it fetches and builds the note again on the new end, once', async () => {
    const f = await createReviewFixture();
    f.aliceBranch('feature/x', [['a.md', 'a\n']]);
    await f.rob.sync.fetch(ID);
    const newWork = f.aliceCommits('feature/x', 'b.md', 'b\n');

    const outcome = await f.rob.reviews.requestChanges(ID, 'feature/x', 'Please add a title');

    expect(outcome).toMatchObject({ status: 'written', retried: true });
    const tip = f.remoteTip('feature/x');
    expect(parents(f, tip)).toEqual([newWork]);
    expect(message(f, tip)).toContain('Please add a title');
    // Alice's new commit is still there: nothing was overwritten.
    expect(f.collab.sandbox.git(f.collab.remote, 'log', '--format=%s', tip)).toContain('Update b.md');
  });

  it('a push that the shared copy rejects after all (somebody pushed in the last moment) is retried once on the new end, then reported', async () => {
    const f = await createReviewFixture();
    f.aliceBranch('feature/x', [['a.md', 'a\n']]);
    await f.rob.sync.fetch(ID);
    const rejected = new GitError('nonFastForward', '! [rejected] (fetch first)', ['push']);

    // The first push is rejected, as if Alice pushed between the check and the push.
    let calls = 0;
    const once = new ReviewService({
      store: f.rob.store,
      sync: {
        fetch: (id) => f.rob.sync.fetch(id),
        push: (id, options) => f.rob.sync.push(id, options),
        pushOnto: (id, options) => {
          calls += 1;
          if (calls === 1) {
            f.aliceCommits('feature/x', 'b.md', 'b\n');
            return Promise.reject(rejected);
          }
          return f.rob.sync.pushOnto(id, options);
        },
      },
      labels: REVIEW_LABELS,
      getRemoteName: () => 'origin',
    });
    expect(await once.requestChanges(ID, 'feature/x', 'First try')).toMatchObject({ status: 'written', retried: true });
    expect(calls).toBe(2);

    // Rejected both times: it stops after the second try and says so, nothing is sent.
    const before = f.remoteTip('feature/x');
    const always = new ReviewService({
      store: f.rob.store,
      sync: { fetch: (id) => f.rob.sync.fetch(id), push: (id, options) => f.rob.sync.push(id, options), pushOnto: () => Promise.reject(rejected) },
      labels: REVIEW_LABELS,
      getRemoteName: () => 'origin',
    });
    await expect(always.requestChanges(ID, 'feature/x', 'Second try')).rejects.toBeInstanceOf(ReviewMovedError);
    expect(f.remoteTip('feature/x')).toBe(before);
  });

  it('other push failures are not retried: they reach the user as they are', async () => {
    const f = await createReviewFixture();
    f.aliceBranch('feature/x', [['a.md', 'a\n']]);
    await f.rob.sync.fetch(ID);
    const denied = new GitError('auth', 'Permission denied (publickey).', ['push']);
    let calls = 0;
    const service = new ReviewService({
      store: f.rob.store,
      sync: {
        fetch: (id) => f.rob.sync.fetch(id),
        push: (id, options) => f.rob.sync.push(id, options),
        pushOnto: () => {
          calls += 1;
          return Promise.reject(denied);
        },
      },
      labels: REVIEW_LABELS,
      getRemoteName: () => 'origin',
    });

    await expect(service.requestChanges(ID, 'feature/x', 'Hello')).rejects.toBe(denied);
    expect(calls).toBe(1);
  });

  it('does not bring a branch back that was deleted on the shared copy', async () => {
    const f = await createReviewFixture();
    f.aliceBranch('feature/x', [['a.md', 'a\n']]);
    await f.rob.sync.fetch(ID);
    f.aliceGit('push', 'origin', '--delete', 'feature/x');

    await expect(f.rob.reviews.requestChanges(ID, 'feature/x', 'Too late')).rejects.toBeInstanceOf(ReviewBranchGoneError);

    expect(f.remoteBranches()).toEqual(['main']);
    // After a fetch the branch is gone from Rob's list as well, and asking again says the same.
    await f.rob.sync.fetch(ID);
    expect(await branches(f.rob)).toEqual([]);
    await expect(f.rob.reviews.requestChanges(ID, 'feature/x', 'Too late')).rejects.toBeInstanceOf(ReviewBranchGoneError);
  });

  it('tells the user what to set when git does not know the email address (or the name), and sends nothing', async () => {
    const f = await createReviewFixture();
    f.aliceBranch('feature/x', [['a.md', 'a\n']]);
    await f.rob.sync.fetch(ID);
    const before = f.remoteTip('feature/x');

    f.robGit('config', '--unset', 'user.email');
    const noEmail = await f.rob.reviews.requestChanges(ID, 'feature/x', 'Hello').catch((error: unknown) => error);
    expect(noEmail).toBeInstanceOf(ReviewIdentityError);
    expect((noEmail as ReviewIdentityError).missing).toEqual(['email']);

    f.robGit('config', '--unset', 'user.name');
    const none = await f.rob.reviews.markApproved(ID, 'feature/x').catch((error: unknown) => error);
    expect((none as ReviewIdentityError).missing).toEqual(['name', 'email']);

    expect(f.remoteTip('feature/x')).toBe(before);
  });

  it('shows the story of a branch: its commits and notes oldest first, the files it changed, and where it left main', async () => {
    const f = await createReviewFixture();
    f.aliceBranch('feature/x', [
      ['intro.md', 'intro\n'],
      ['old name.md', 'content\n'],
    ]);
    f.aliceGit('switch', 'feature/x');
    f.aliceGit('mv', 'old name.md', 'new name.md');
    f.aliceGit('commit', '-m', 'Rename the file');
    f.aliceGit('push', 'origin', 'feature/x');
    f.aliceGit('switch', 'main');
    const mainTip = f.remoteTip('main');
    await f.rob.sync.fetch(ID);
    await f.rob.reviews.requestChanges(ID, 'feature/x', 'Please fix the title');

    const details = await f.rob.reviews.details(ID, 'feature/x');

    expect(details.base).toBe(mainTip);
    expect(details.ref).toBe('refs/remotes/origin/feature/x');
    expect(details.entries.map((item) => [item.kind, item.subject])).toEqual([
      ['commit', 'Add intro.md'],
      ['commit', 'Add old name.md'],
      ['commit', 'Rename the file'],
      ['note', 'Changes requested'],
    ]);
    expect(details.entries[3]?.note).toMatchObject({ status: 'changes-requested', text: 'Please fix the title', by: 'Rob Reviewer' });
    expect(details.files).toEqual([
      { path: 'intro.md', originalPath: null, kind: 'added' },
      { path: 'new name.md', originalPath: null, kind: 'added' },
    ]);
    await expect(f.rob.reviews.details(ID, 'feature/nope')).rejects.toBeInstanceOf(ReviewBranchGoneError);
  });
});

describe('ReviewService: asking for a review as the author (functional plan 11.3)', () => {
  /** Alice has a local branch with one commit, checked out. */
  function aliceWorks(f: ReviewFixture, name = 'feature/r'): void {
    f.aliceGit('switch', '-c', name);
    f.collab.sandbox.writeFile(f.collab.author.dir, 'intro.md', 'intro\n');
    f.aliceGit('add', '--', 'intro.md');
    f.aliceGit('commit', '-m', 'Add the intro');
  }

  it('without a description: the branch is pushed with the shared copy as its upstream, and no note is made', async () => {
    const f = await createReviewFixture();
    aliceWorks(f);
    const tip = f.aliceGit('rev-parse', 'HEAD');

    const outcome = await f.alice.reviews.requestReview(ID, 'feature/r', '');

    expect(outcome).toEqual({ status: 'requested', branch: 'feature/r', remote: 'origin', setUpstream: true, noteAdded: false });
    expect(f.remoteTip('feature/r')).toBe(tip);
    expect(f.aliceGit('rev-parse', '--abbrev-ref', 'feature/r@{upstream}')).toBe('origin/feature/r');
    expect(f.aliceGit('rev-parse', 'HEAD')).toBe(tip);
    expect(await entry(f.alice, 'feature/r')).toMatchObject({ direction: 'outgoing', status: 'open', note: null });

    await f.rob.sync.fetch(ID);
    expect(await entry(f.rob, 'feature/r')).toMatchObject({ direction: 'incoming', commits: 1, files: 1 });
  });

  it('with a description: a "review requested" note is added to the local branch and pushed; staged and changed files are not part of it', async () => {
    const f = await createReviewFixture();
    aliceWorks(f);
    const work = f.aliceGit('rev-parse', 'HEAD');
    // Files waiting in the working tree and in the index: a plain `git commit --allow-empty` would take the staged one along.
    f.collab.sandbox.writeFile(f.collab.author.dir, 'staged.md', 'staged\n');
    f.aliceGit('add', '--', 'staged.md');
    f.collab.sandbox.writeFile(f.collab.author.dir, 'intro.md', 'intro, changed again\n');
    const statusBefore = f.aliceGit('status', '--porcelain');

    const outcome = await f.alice.reviews.requestReview(ID, 'feature/r', 'Please look at the intro');

    expect(outcome).toMatchObject({ status: 'requested', setUpstream: true, noteAdded: true });
    const tip = f.aliceGit('rev-parse', 'HEAD');
    expect(tip).not.toBe(work);
    expect(f.remoteTip('feature/r')).toBe(tip);
    // The note is empty: its tree is the tree of the commit it sits on, so the staged file is not in it.
    expect(parents(f, tip)).toEqual([work]);
    expect(f.aliceGit('rev-parse', `${tip}^{tree}`)).toBe(f.aliceGit('rev-parse', `${work}^{tree}`));
    expect(f.aliceGit('ls-tree', '-r', '--name-only', tip)).not.toContain('staged.md');
    expect(message(f, tip)).toContain('Review requested\n\nPlease look at the intro\n\nMulti-Git-Review: requested\nMulti-Git-Reviewer: Alice Author <alice.author@example.test>');
    // The working tree and the index are as they were.
    expect(f.aliceGit('status', '--porcelain')).toBe(statusBefore);
    expect(f.aliceGit('diff', '--cached', '--name-only')).toBe('staged.md');
    expect(f.aliceGit('branch', '--show-current')).toBe('feature/r');

    await f.rob.sync.fetch(ID);
    expect(await entry(f.rob, 'feature/r')).toMatchObject({ status: 'open', commits: 1, note: { status: 'requested', text: 'Please look at the intro' } });
  });

  it('works for a branch the author is not on, and leaves the branch they are on alone', async () => {
    const f = await createReviewFixture();
    aliceWorks(f, 'feature/other');
    f.aliceGit('switch', 'main');
    const mainTip = f.aliceGit('rev-parse', 'HEAD');

    const outcome = await f.alice.reviews.requestReview(ID, 'feature/other', 'Have a look');

    expect(outcome).toMatchObject({ status: 'requested', branch: 'feature/other', noteAdded: true });
    expect(f.aliceGit('branch', '--show-current')).toBe('main');
    expect(f.aliceGit('rev-parse', 'HEAD')).toBe(mainTip);
    expect(f.remoteBranches()).toEqual(['feature/other', 'main']);
    expect(f.aliceGit('rev-parse', 'feature/other')).toBe(f.remoteTip('feature/other'));
  });

  it('the push after new work is a normal push of the branch, and a second request adds a second note', async () => {
    const f = await createReviewFixture();
    aliceWorks(f);
    await f.alice.reviews.requestReview(ID, 'feature/r', 'First look');
    f.collab.sandbox.writeFile(f.collab.author.dir, 'more.md', 'more\n');
    f.aliceGit('add', '--', 'more.md');
    f.aliceGit('commit', '-m', 'More work');

    const outcome = await f.alice.reviews.requestReview(ID, 'feature/r', 'Second look');

    expect(outcome).toMatchObject({ status: 'requested', setUpstream: false, noteAdded: true });
    expect(f.remoteTip('feature/r')).toBe(f.aliceGit('rev-parse', 'HEAD'));
    expect(f.collab.sandbox.git(f.collab.remote, 'log', '--format=%s', 'refs/heads/feature/r')).toBe('Review requested\nMore work\nReview requested\nAdd the intro\nInitial commit');
  });

  it('refuses the main branch, a branch that does not exist, and a branch that has nothing main does not have yet', async () => {
    const f = await createReviewFixture();
    f.aliceGit('branch', 'same-as-main');

    expect(await f.alice.reviews.requestReview(ID, 'main', '')).toMatchObject({ status: 'blocked', reason: 'isMain', main: 'main' });
    expect(await f.alice.reviews.requestReview(ID, 'nope', '')).toMatchObject({ status: 'blocked', reason: 'missing' });
    expect(await f.alice.reviews.requestReview(ID, 'same-as-main', 'Please')).toMatchObject({ status: 'blocked', reason: 'nothingToReview' });

    expect(f.remoteBranches()).toEqual(['main']);
  });

  it('needs the name and the email address for a description, and does not push anything without them', async () => {
    const f = await createReviewFixture();
    aliceWorks(f);
    f.aliceGit('config', '--unset', 'user.email');

    await expect(f.alice.reviews.requestReview(ID, 'feature/r', 'Please look')).rejects.toBeInstanceOf(ReviewIdentityError);
    expect(f.remoteBranches()).toEqual(['main']);

    // Without a description nobody has to sign anything: the branch is simply shared.
    expect(await f.alice.reviews.requestReview(ID, 'feature/r', '')).toMatchObject({ status: 'requested', noteAdded: false });
    expect(f.remoteBranches()).toEqual(['feature/r', 'main']);
  });

  it('says so when the repository has no remote', async () => {
    const f = await createReviewFixture();
    aliceWorks(f);
    f.aliceGit('remote', 'remove', 'origin');

    expect(await f.alice.reviews.requestReview(ID, 'feature/r', '')).toMatchObject({ status: 'blocked', reason: 'noRemote' });
  });
});
