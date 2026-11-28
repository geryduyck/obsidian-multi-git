import { chmodSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import { EditedAfterResolvingError } from '../../../src/core/services/ConflictService';
import type { MergeDefaults, MergeOutcome, MergeSource } from '../../../src/core/services/MergeFlow';
import { commit, read, stashCount } from '../../helpers/branchHelpers';
import { commitFile } from '../../helpers/gitFixtures';
import { choices, createMergeFixture, fakeMergeUi, ID, type MergeFixture, mergeOutcomeOf } from '../../helpers/mergeFixture';
import { until } from '../../helpers/syncFixture';

const DEFAULTS: MergeDefaults = { push: true, deleteBranch: false, deleteRemoteBranch: false };
const local = (name: string): MergeSource => ({ ref: name, label: name, kind: 'local' });
const remoteSource = (name: string): MergeSource => ({ ref: `origin/${name}`, label: name, kind: 'remote' });

const parentsOfHead = (f: MergeFixture): string[] => f.git('rev-list', '--parents', '-n', '1', 'HEAD').split(' ').slice(1);
const subject = (f: MergeFixture, rev = 'HEAD'): string => f.git('log', '-1', '--format=%s', rev);
const isAncestor = (f: MergeFixture, ancestor: string, of = 'HEAD'): boolean => {
  try {
    f.git('merge-base', '--is-ancestor', ancestor, of);
    return true;
  } catch {
    return false;
  }
};
const gitFile = (f: MergeFixture, name: string): string => join(f.dir, '.git', name);
const branches = (f: MergeFixture): string[] => f.git('for-each-ref', '--format=%(refname:short)', 'refs/heads').split('\n').filter(Boolean).sort();
const remoteHeads = (f: MergeFixture): string => f.sandbox.git(f.collab.remote, 'for-each-ref', '--format=%(refname:short)', 'refs/heads');

/** The user is on the branch and asks for "Merge into main". */
function startMerge(f: MergeFixture, source: MergeSource, ui = fakeMergeUi(), defaults: MergeDefaults = DEFAULTS): Promise<MergeOutcome> {
  return f.mergeFlow.start({ repoId: ID, source, defaults }, ui);
}

/**
 * Main and `feature/x` both changed line 2 of `notes.md` (and `other.md`, when `two` is set), so merging stops on conflicts.
 * The user is on `feature/x`. Main has a commit that is not pushed yet.
 */
async function conflicting(options: { two?: boolean } = {}): Promise<MergeFixture> {
  const f = await createMergeFixture();
  f.colleaguePush('notes.md', 'one\ntwo\nthree\n');
  if (options.two) f.colleaguePush('other.md', 'a\nb\nc\n');
  await f.sync.pull(ID);
  f.branchWith('feature/x', [
    ['notes.md', 'one\nFEATURE two\nthree\n'],
    ...(options.two ? ([['other.md', 'a\nFEATURE b\nc\n']] as const) : []),
    ['extra.md', 'extra\n'],
  ]);
  commit(f, 'notes.md', 'one\nMAIN two\nthree\n', 'Main changes notes');
  if (options.two) commit(f, 'other.md', 'a\nMAIN b\nc\n', 'Main changes other');
  f.git('switch', 'feature/x');
  return f;
}

describe('MergeFlow: the default merge (functional plan 9)', () => {
  it('ACCEPTANCE FP 9: a branch with 2 commits and a clean tree, merged with the defaults: a merge commit with both commits in its history, main pushed, the user left on main', async () => {
    const f = await createMergeFixture();
    const [first, second] = f.branchWith('feature/intro', [['intro.md', 'intro\n'], ['outro.md', 'outro\n']]);
    f.git('switch', 'feature/intro');
    const ui = fakeMergeUi();

    const outcome = await startMerge(f, local('feature/intro'), ui);

    expect(outcome).toMatchObject({
      status: 'merged',
      style: 'commit',
      main: 'main',
      push: { status: 'pushed', setUpstream: false },
      branchDelete: { status: 'skipped', reason: 'notAsked' },
      parkedFrom: null,
      restore: null,
    });
    // The dialog was told what the branch brings, and what the defaults are.
    expect(ui.requests).toHaveLength(1);
    expect(ui.requests[0]).toMatchObject({ commits: 2, files: 2, main: 'main', hasRemote: true, defaults: { push: true, deleteBranch: false }, remoteCopy: null });
    expect(ui.requests[0]?.subjects).toEqual(['Add intro.md on feature/intro', 'Add outro.md on feature/intro']);

    expect(f.git('branch', '--show-current')).toBe('main');
    expect(parentsOfHead(f)).toHaveLength(2);
    expect(subject(f)).toBe("Merge branch 'feature/intro'");
    expect(isAncestor(f, first as string)).toBe(true);
    expect(isAncestor(f, second as string)).toBe(true);
    expect(read(f, 'intro.md')).toBe('intro\n');
    expect(read(f, 'outro.md')).toBe('outro\n');
    expect(branches(f)).toContain('feature/intro');
    expect(f.git('status', '--porcelain')).toBe('');
    expect(f.flushed.length).toBeGreaterThan(0);

    // main is on the shared copy: the colleague's clone sees the merge and both commits.
    expect(f.remoteBranch('main')).toBe(f.git('rev-parse', 'HEAD'));
    f.collab.sandbox.git(f.collab.author.dir, 'fetch', 'origin');
    const colleagueLog = f.collab.sandbox.git(f.collab.author.dir, 'log', '--format=%s', 'origin/main');
    expect(colleagueLog).toContain('Add intro.md on feature/intro');
    expect(colleagueLog).toContain('Add outro.md on feature/intro');
    expect(colleagueLog).toContain("Merge branch 'feature/intro'");
    expect(f.store.getState(ID)?.status?.branch.head).toBe('main');
  });

  it('squash: one new commit on main with the chosen message, the commits of the branch are not in the history of main, and main is pushed', async () => {
    const f = await createMergeFixture();
    const [first, second] = f.branchWith('feature/intro', [['intro.md', 'intro\n'], ['outro.md', 'outro\n']]);
    const before = f.git('rev-parse', 'main');
    const ui = fakeMergeUi({ choose: choices({ style: 'squash', message: 'Add the intro and the outro' }) });

    const outcome = await startMerge(f, local('feature/intro'), ui);

    expect(outcome).toMatchObject({ status: 'merged', style: 'squash', push: { status: 'pushed' } });
    expect(parentsOfHead(f)).toEqual([before]);
    expect(f.git('log', '-1', '--format=%B')).toBe('Add the intro and the outro');
    expect(isAncestor(f, first as string)).toBe(false);
    expect(isAncestor(f, second as string)).toBe(false);
    expect(read(f, 'intro.md')).toBe('intro\n');
    expect(read(f, 'outro.md')).toBe('outro\n');
    expect(f.git('status', '--porcelain')).toBe('');
    expect(existsSync(gitFile(f, 'SQUASH_MSG'))).toBe(false);
    expect(f.remoteBranch('main')).toBe(f.git('rev-parse', 'HEAD'));
  });

  it('does not push when the dialog says no, and does not even offer it when there is no remote', async () => {
    const f = await createMergeFixture();
    f.branchWith('feature/a', [['a.md', 'a\n']]);
    const remoteMain = f.remoteBranch('main');

    const outcome = await startMerge(f, local('feature/a'), fakeMergeUi({ choose: choices({ push: false }) }));
    expect(outcome).toMatchObject({ status: 'merged', push: { status: 'skipped' } });
    expect(f.remoteBranch('main')).toBe(remoteMain);

    f.git('remote', 'remove', 'origin');
    f.branchWith('feature/b', [['b.md', 'b\n']]);
    const ui = fakeMergeUi({ choose: choices({ push: true }) });
    const noRemote = await startMerge(f, local('feature/b'), ui);
    expect(ui.requests[0]).toMatchObject({ hasRemote: false, defaults: { push: false } });
    expect(noRemote).toMatchObject({ status: 'merged', push: { status: 'skipped' } });
  });

  it('the first push of main sets its upstream', async () => {
    const f = await createMergeFixture();
    f.branchWith('feature/x', [['x.md', 'x\n']]);
    f.git('branch', '--unset-upstream', 'main');
    await f.store.refreshSelected();

    const outcome = await startMerge(f, local('feature/x'));

    expect(outcome).toMatchObject({ status: 'merged', push: { status: 'pushed', setUpstream: true } });
    expect(f.git('rev-parse', '--abbrev-ref', 'main@{upstream}')).toBe('origin/main');
    expect(f.remoteBranch('main')).toBe(f.git('rev-parse', 'HEAD'));
  });

  it('closing the dialog changes nothing: the user stays where they are', async () => {
    const f = await createMergeFixture();
    f.branchWith('feature/a', [['a.md', 'a\n']]);
    f.git('switch', 'feature/a');

    const outcome = await startMerge(f, local('feature/a'), fakeMergeUi({ choose: null }));

    expect(outcome).toMatchObject({ status: 'cancelled', stage: 'dialog' });
    expect(f.git('branch', '--show-current')).toBe('feature/a');
    expect(read(f, 'a.md')).toBe('a\n');
  });

  it('says plainly when everything is in main already, without asking anything', async () => {
    const f = await createMergeFixture();
    f.branchWith('feature/a', [['a.md', 'a\n']]);
    f.git('branch', 'same-as-main');
    await startMerge(f, local('feature/a'), fakeMergeUi({ choose: choices({ push: false }) }));
    const ui = fakeMergeUi();

    const again = await startMerge(f, local('feature/a'), ui);
    const same = await startMerge(f, local('same-as-main'), ui);

    expect(again).toMatchObject({ status: 'upToDate', main: 'main' });
    expect(same).toMatchObject({ status: 'upToDate' });
    expect(ui.requests).toEqual([]);
  });

  it('refuses main as the source (local and from the remote), and a branch that does not exist', async () => {
    const f = await createMergeFixture();
    const ui = fakeMergeUi();

    expect(await startMerge(f, local('main'), ui)).toMatchObject({ status: 'blocked', reason: 'sourceIsMain', main: 'main' });
    expect(await startMerge(f, remoteSource('main'), ui)).toMatchObject({ status: 'blocked', reason: 'sourceIsMain' });
    expect(await startMerge(f, local('nope'), ui)).toMatchObject({ status: 'blocked', reason: 'sourceMissing' });
    expect(await startMerge(f, remoteSource('nope'), ui)).toMatchObject({ status: 'blocked', reason: 'sourceMissing' });
    expect(ui.requests).toEqual([]);
  });

  it('does not start a second merge while the first one waits for the dialog', async () => {
    const f = await createMergeFixture();
    f.branchWith('feature/a', [['a.md', 'a\n']]);
    let answer: (value: ReturnType<typeof choices> | null) => void = () => undefined;
    const ui = fakeMergeUi();
    // Resolves once the first merge has reached the dialog (git needs a moment to get there).
    const reached = new Promise<void>((resolve) => {
      ui.choose = () =>
        new Promise((respond) => {
          answer = respond;
          resolve();
        });
    });

    const first = startMerge(f, local('feature/a'), ui);
    await reached;
    const second = await startMerge(f, local('feature/a'), fakeMergeUi());
    answer(null);

    expect(second).toMatchObject({ status: 'blocked', reason: 'busy' });
    expect(await first).toMatchObject({ status: 'cancelled', stage: 'dialog' });
  });
});

describe('MergeFlow: uncommitted changes (the dirty guard)', () => {
  it('"Park changes and merge": parks the changes of the branch you leave, merges, and the changes come back when you switch back', async () => {
    const f = await createMergeFixture();
    f.branchWith('feature/x', [['x.md', 'x\n']]);
    f.git('switch', 'feature/x');
    f.write('x.md', 'x, unfinished\n');
    f.write('scratch.md', 'scratch\n');
    const ui = fakeMergeUi({ guard: ['park'] });

    const outcome = await startMerge(f, local('feature/x'), ui);

    expect(ui.guards).toEqual([{ repoId: ID, from: 'feature/x', to: 'main', changeCount: 2 }]);
    expect(outcome).toMatchObject({ status: 'merged', parkedFrom: 'feature/x', restore: null });
    expect(f.git('branch', '--show-current')).toBe('main');
    expect(f.git('status', '--porcelain')).toBe('');
    expect(f.git('stash', 'list')).toContain('multi-git:park:feature/x');
    expect(read(f, 'scratch.md')).toBeNull();

    // Back on the branch, its parked changes are restored on top of the work that was merged.
    const back = await f.switchFlow.run(ID, { type: 'local', name: 'feature/x' }, { guard: () => Promise.resolve('cancel'), commitFirst: () => Promise.resolve(false) });
    expect(back).toMatchObject({ status: 'switched', restore: { status: 'restored' } });
    expect(read(f, 'x.md')).toBe('x, unfinished\n');
    expect(read(f, 'scratch.md')).toBe('scratch\n');
    expect(stashCount(f)).toBe(0);
  });

  it('"Cancel" changes nothing at all', async () => {
    const f = await createMergeFixture();
    f.branchWith('feature/x', [['x.md', 'x\n']]);
    f.git('switch', 'feature/x');
    f.write('x.md', 'unfinished\n');

    const outcome = await startMerge(f, local('feature/x'), fakeMergeUi({ guard: ['cancel'] }));

    expect(outcome).toMatchObject({ status: 'cancelled', stage: 'guard' });
    expect(f.git('branch', '--show-current')).toBe('feature/x');
    expect(read(f, 'x.md')).toBe('unfinished\n');
    expect(stashCount(f)).toBe(0);
  });

  it('"Commit first": waits for the commit, then merges (the commit is part of the branch)', async () => {
    const f = await createMergeFixture();
    f.branchWith('feature/x', [['x.md', 'x\n']]);
    f.git('switch', 'feature/x');
    f.write('late.md', 'late\n');
    const ui = fakeMergeUi({
      guard: ['commit'],
      commitFirst: async (repoId) => {
        await f.changes.stageAllAndCommit(repoId, 'Late work');
        return true;
      },
    });

    const outcome = await startMerge(f, local('feature/x'), ui);

    expect(ui.commitFirstCalls).toBe(1);
    expect(outcome).toMatchObject({ status: 'merged' });
    expect(read(f, 'late.md')).toBe('late\n');
    expect(f.git('log', '--format=%s', 'main')).toContain('Late work');
  });

  it("when you are on main already with unfinished changes, they are parked for the merge and come back after it, outside of the merge", async () => {
    const f = await createMergeFixture();
    f.branchWith('feature/x', [['x.md', 'x\n']]);
    f.write('README.md', '# unfinished on main\n');
    f.write('wip.md', 'wip\n');
    const ui = fakeMergeUi({ guard: ['park'] });

    const outcome = await startMerge(f, local('feature/x'), ui);

    expect(outcome).toMatchObject({ status: 'merged', parkedFrom: 'main', restore: { status: 'restored' } });
    expect(f.git('ls-tree', '-r', '--name-only', 'HEAD')).not.toContain('wip.md');
    expect(read(f, 'wip.md')).toBe('wip\n');
    expect(read(f, 'README.md')).toBe('# unfinished on main\n');
    expect(read(f, 'x.md')).toBe('x\n');
    expect(stashCount(f)).toBe(0);
  });

  it("main's own parked changes come back after the merge, not before it (the merge runs on a clean tree)", async () => {
    const f = await createMergeFixture();
    f.write('main-wip.md', 'wip\n');
    await f.parked.park(ID, 'main');
    f.branchWith('feature/x', [['x.md', 'x\n']]);
    f.git('switch', 'feature/x');
    const ui = fakeMergeUi();

    const outcome = await startMerge(f, local('feature/x'), ui);

    expect(ui.guards).toEqual([]);
    expect(outcome).toMatchObject({ status: 'merged', restore: { status: 'restored' } });
    expect(f.git('ls-tree', '-r', '--name-only', 'HEAD')).not.toContain('main-wip.md');
    expect(read(f, 'main-wip.md')).toBe('wip\n');
    expect(stashCount(f)).toBe(0);
  });
});

describe('MergeFlow: pull main first, and a push that is rejected', () => {
  it('asks "Pull main first?" when main is behind its upstream, and pulls when the answer is yes', async () => {
    const f = await createMergeFixture();
    f.branchWith('feature/x', [['x.md', 'x\n']]);
    f.colleaguePush('news.md', 'news\n');
    await f.sync.fetch(ID);
    const ui = fakeMergeUi({ pullFirst: true });

    const outcome = await startMerge(f, local('feature/x'), ui);

    expect(ui.pullQuestions).toEqual([{ repoId: ID, main: 'main', upstream: 'origin/main', behind: 1 }]);
    expect(outcome).toMatchObject({ status: 'merged', pulled: true, push: { status: 'pushed' } });
    expect(read(f, 'news.md')).toBe('news\n');
    expect(f.remoteBranch('main')).toBe(f.git('rev-parse', 'HEAD'));
  });

  it('merges without pulling when the answer is no: main is pushed later and the push is rejected, the merge stays on this computer', async () => {
    const f = await createMergeFixture();
    f.branchWith('feature/x', [['x.md', 'x\n']]);
    f.colleaguePush('news.md', 'news\n');
    await f.sync.fetch(ID);
    const colleagueMain = f.remoteBranch('main');
    const ui = fakeMergeUi({ pullFirst: false, choose: choices({ deleteBranch: true }) });

    const outcome = await startMerge(f, local('feature/x'), ui);

    expect(outcome).toMatchObject({
      status: 'merged',
      pulled: false,
      push: { status: 'failed', error: { kind: 'nonFastForward' } },
      branchDelete: { status: 'skipped', reason: 'pushNotDone' },
    });
    expect(parentsOfHead(f)).toHaveLength(2);
    expect(read(f, 'x.md')).toBe('x\n');
    expect(f.remoteBranch('main')).toBe(colleagueMain);
    // The branch is kept: main has not reached the shared copy.
    expect(branches(f)).toContain('feature/x');
    expect(f.git('branch', '--show-current')).toBe('main');
  });

  it('does not ask when main is up to date with its upstream', async () => {
    const f = await createMergeFixture();
    f.branchWith('feature/x', [['x.md', 'x\n']]);
    const ui = fakeMergeUi({ pullFirst: true });

    await startMerge(f, local('feature/x'), ui);

    expect(ui.pullQuestions).toEqual([]);
  });

  it("a push that someone else's work rejected is not an error of the merge: the result says so, and a second push after pulling works", async () => {
    const f = await createMergeFixture();
    f.branchWith('feature/x', [['x.md', 'x\n']]);
    const ui = fakeMergeUi({ whileChoosing: () => f.colleaguePush('news.md', 'news\n') });

    const outcome = await startMerge(f, local('feature/x'), ui);

    expect(outcome).toMatchObject({ status: 'merged', push: { status: 'failed', error: { kind: 'nonFastForward' } } });
    await f.sync.pull(ID);
    await f.sync.push(ID);
    expect(f.remoteBranch('main')).toBe(f.git('rev-parse', 'HEAD'));
  });
});

describe('MergeFlow: a merge that stops on conflicts, then resumes', () => {
  it('merge commit: the conflict banner takes over, and when the merge is finished the flow carries on with the push and the delete', async () => {
    const f = await conflicting();
    const ui = fakeMergeUi({ choose: choices({ deleteBranch: true }) });

    const outcome = await startMerge(f, local('feature/x'), ui);

    expect(outcome).toEqual({ status: 'conflict', stage: 'merge', files: ['notes.md'], main: 'main', source: local('feature/x'), parkedFrom: null });
    expect(f.git('branch', '--show-current')).toBe('main');
    // The sides are named by the table: mine is main, theirs is the merged branch.
    expect(f.store.getMergeState(ID)).toMatchObject({ context: 'merge', mineLabel: 'main', theirsLabel: 'feature/x', source: 'started', restoresParked: false });
    expect(f.store.getMergeState(ID)?.squash).toBeUndefined();
    // Nothing was pushed or deleted yet.
    expect(branches(f)).toContain('feature/x');
    expect(remoteHeads(f)).toBe('main');

    await f.conflicts.resolveWhole(ID, 'notes.md', 'theirs');
    const result = await f.conflicts.finish(ID);

    expect(result).toMatchObject({ kind: 'merge', followUpError: null });
    expect(mergeOutcomeOf(result)).toMatchObject({
      status: 'merged',
      style: 'commit',
      push: { status: 'pushed' },
      branchDelete: { status: 'deleted', where: 'local' },
    });
    expect(read(f, 'notes.md')).toBe('one\nFEATURE two\nthree\n');
    expect(parentsOfHead(f)).toHaveLength(2);
    expect(branches(f)).not.toContain('feature/x');
    expect(f.remoteBranch('main')).toBe(f.git('rev-parse', 'HEAD'));
    expect(f.store.getMergeState(ID)).toBeNull();
  });

  it('merge commit: cancelling in the banner ends the flow and leaves main as it was, nothing is pushed or deleted', async () => {
    const f = await conflicting();
    const mainBefore = f.git('rev-parse', 'main');
    const remoteBefore = f.remoteBranch('main');
    await startMerge(f, local('feature/x'), fakeMergeUi({ choose: choices({ deleteBranch: true }) }));

    const result = await f.conflicts.cancel(ID);

    expect(mergeOutcomeOf(result)).toMatchObject({ status: 'cancelled', stage: 'conflict', main: 'main' });
    expect(f.git('rev-parse', 'HEAD')).toBe(mainBefore);
    expect(f.git('status', '--porcelain')).toBe('');
    expect(f.remoteBranch('main')).toBe(remoteBefore);
    expect(branches(f)).toContain('feature/x');
    expect(f.git('branch', '--show-current')).toBe('main');
  });

  it('squash: the conflict has no MERGE_HEAD, the banner offers the message, and Finish commits the settled files with it', async () => {
    const f = await conflicting();
    const mainBefore = f.git('rev-parse', 'main');
    const ui = fakeMergeUi({ choose: choices({ style: 'squash', message: 'Squashed feature x', deleteBranch: true }) });

    const outcome = await startMerge(f, local('feature/x'), ui);

    expect(outcome).toMatchObject({ status: 'conflict', stage: 'merge', files: ['notes.md'] });
    expect(f.store.getState(ID)?.mergeInProgress).toBe(false);
    expect(f.store.getMergeState(ID)).toMatchObject({ context: 'merge', mineLabel: 'main', theirsLabel: 'feature/x', squash: { message: 'Squashed feature x' } });
    expect(await f.conflicts.defaultMessage(ID)).toBe('Squashed feature x');
    // The files git merged without a conflict are staged already: only the conflict needs a decision.
    expect(f.git('status', '--porcelain')).toContain('A  extra.md');

    await f.conflicts.resolveWhole(ID, 'notes.md', 'mine');
    // Every file is decided, yet the merge still waits for its commit: the store keeps it (there is no MERGE_HEAD to say so).
    expect(f.store.getMergeState(ID)).not.toBeNull();
    const result = await f.conflicts.finish(ID, { message: 'Squashed feature x, edited in the banner' });

    expect(mergeOutcomeOf(result)).toMatchObject({ status: 'merged', style: 'squash', push: { status: 'pushed' }, branchDelete: { status: 'deleted', where: 'local' } });
    expect(parentsOfHead(f)).toEqual([mainBefore]);
    expect(f.git('log', '-1', '--format=%B')).toBe('Squashed feature x, edited in the banner');
    expect(read(f, 'notes.md')).toBe('one\nMAIN two\nthree\n');
    expect(read(f, 'extra.md')).toBe('extra\n');
    expect(f.git('status', '--porcelain')).toBe('');
    expect(existsSync(gitFile(f, 'SQUASH_MSG'))).toBe(false);
    expect(existsSync(gitFile(f, 'MERGE_MSG'))).toBe(false);
    expect(branches(f)).not.toContain('feature/x');
    expect(f.remoteBranch('main')).toBe(f.git('rev-parse', 'HEAD'));
    expect(f.store.getMergeState(ID)).toBeNull();
  });

  it('squash: Finish is refused while a file still needs a decision', async () => {
    const f = await conflicting();
    await startMerge(f, local('feature/x'), fakeMergeUi({ choose: choices({ style: 'squash', message: 'Squashed' }) }));

    await expect(f.conflicts.finish(ID)).rejects.toMatchObject({ name: 'ConflictsRemainError' });

    expect(f.store.getMergeState(ID)).not.toBeNull();
  });

  it('squash: Cancel takes everything back, also the files that were settled, and git forgets its squash message; nothing is pushed', async () => {
    const f = await conflicting({ two: true });
    const mainBefore = f.git('rev-parse', 'main');
    const remoteBefore = f.remoteBranch('main');
    const ui = fakeMergeUi({ choose: choices({ style: 'squash', message: 'Squashed', deleteBranch: true }) });
    const outcome = await startMerge(f, local('feature/x'), ui);
    expect(outcome).toMatchObject({ status: 'conflict', files: ['notes.md', 'other.md'] });
    await f.conflicts.resolveWhole(ID, 'notes.md', 'theirs');
    expect(existsSync(gitFile(f, 'SQUASH_MSG'))).toBe(true);

    const result = await f.conflicts.cancel(ID);

    expect(mergeOutcomeOf(result)).toMatchObject({ status: 'cancelled', stage: 'conflict' });
    expect(f.git('rev-parse', 'HEAD')).toBe(mainBefore);
    expect(f.git('status', '--porcelain')).toBe('');
    expect(read(f, 'notes.md')).toBe('one\nMAIN two\nthree\n');
    expect(read(f, 'other.md')).toBe('a\nMAIN b\nc\n');
    expect(read(f, 'extra.md')).toBeNull();
    expect(existsSync(gitFile(f, 'SQUASH_MSG'))).toBe(false);
    expect(existsSync(gitFile(f, 'MERGE_MSG'))).toBe(false);
    expect(f.remoteBranch('main')).toBe(remoteBefore);
    expect(branches(f)).toContain('feature/x');
    expect(f.store.getMergeState(ID)).toBeNull();
    expect(f.store.getState(ID)?.mergeInProgress).toBe(false);
  });

  it.each(['commit', 'squash'] as const)(
    'F12 %s: cancelling after a settled file was edited again lists that file, and with the consent of the user takes the merge back, edits included',
    async (style) => {
      const f = await conflicting({ two: true });
      const mainBefore = f.git('rev-parse', 'main');
      const ui = fakeMergeUi({ choose: choices(style === 'squash' ? { style, message: 'Squashed' } : {}) });
      await startMerge(f, local('feature/x'), ui);
      await f.conflicts.resolveWhole(ID, 'notes.md', 'theirs');
      // The settled file is changed once more (in the editor, or by a sync): git refuses to take the merge back while that stands.
      writeFileSync(join(f.dir, 'notes.md'), 'one\nEDITED AGAIN\nthree\n');

      expect(await f.conflicts.editedAfterResolving(ID)).toEqual(['notes.md']);
      await expect(f.conflicts.cancel(ID)).rejects.toBeInstanceOf(EditedAfterResolvingError);
      // Refused: nothing was changed, the merge still waits and the edit is still there.
      expect(read(f, 'notes.md')).toBe('one\nEDITED AGAIN\nthree\n');
      expect(f.store.getMergeState(ID)).not.toBeNull();

      const result = await f.conflicts.cancel(ID, { discardEdits: true });

      expect(mergeOutcomeOf(result)).toMatchObject({ status: 'cancelled', stage: 'conflict' });
      expect(f.git('rev-parse', 'HEAD')).toBe(mainBefore);
      expect(f.git('status', '--porcelain')).toBe('');
      expect(read(f, 'notes.md')).toBe('one\nMAIN two\nthree\n');
      expect(read(f, 'extra.md')).toBeNull();
      expect(f.store.getMergeState(ID)).toBeNull();
      expect(f.store.getState(ID)?.mergeInProgress).toBe(false);
    },
  );

  it('squash: when every file is settled in favour of main nothing is committed, the leftovers are cleaned and the flow says so', async () => {
    const f = await createMergeFixture();
    f.colleaguePush('notes.md', 'one\ntwo\nthree\n');
    await f.sync.pull(ID);
    f.branchWith('feature/x', [['notes.md', 'one\nFEATURE two\nthree\n']]);
    commit(f, 'notes.md', 'one\nMAIN two\nthree\n', 'Main changes notes');
    const mainBefore = f.git('rev-parse', 'main');
    await startMerge(f, local('feature/x'), fakeMergeUi({ choose: choices({ style: 'squash', message: 'Squashed', deleteBranch: true }) }));

    await f.conflicts.resolveWhole(ID, 'notes.md', 'mine');
    const result = await f.conflicts.finish(ID);

    expect(mergeOutcomeOf(result)).toMatchObject({ status: 'upToDate' });
    expect(f.git('rev-parse', 'HEAD')).toBe(mainBefore);
    expect(existsSync(gitFile(f, 'SQUASH_MSG'))).toBe(false);
    expect(f.git('status', '--porcelain')).toBe('');
    // Nothing was merged, so the branch is not deleted.
    expect(branches(f)).toContain('feature/x');
  });

  it('squash: a squash conflict that starts in a terminal is found as well, and can be finished', async () => {
    const f = await conflicting();
    f.git('switch', 'main');
    await f.store.refreshStatus(ID);
    try {
      f.git('merge', '--squash', 'feature/x');
    } catch {
      // git exits with an error code on conflicts
    }
    await f.store.refreshStatus(ID);
    // The store looks the origin of the merge up in the background.
    await until(() => f.store.getMergeState(ID)?.squash !== undefined, 'the squash merge to be found');

    const state = f.store.getMergeState(ID);
    expect(state).toMatchObject({ context: 'merge', mineLabel: 'main', source: 'detected' });
    expect(state?.squash?.message).toContain('Squashed commit of the following');

    await f.conflicts.resolveWhole(ID, 'notes.md', 'theirs');
    const result = await f.conflicts.finish(ID, { message: 'From the terminal' });

    expect(result).toMatchObject({ kind: 'merge', followUp: null });
    expect(f.git('log', '-1', '--format=%B')).toBe('From the terminal');
    expect(parentsOfHead(f)).toHaveLength(1);
  });

  it('does not start another merge, pull or switch while a squash waits for its commit', async () => {
    const f = await conflicting();
    await startMerge(f, local('feature/x'), fakeMergeUi({ choose: choices({ style: 'squash', message: 'Squashed' }) }));
    await f.conflicts.resolveWhole(ID, 'notes.md', 'mine');
    expect(f.git('diff', '--name-only', '--diff-filter=U')).toBe('');

    expect(await startMerge(f, local('feature/x'))).toMatchObject({ status: 'blocked', reason: 'waiting' });
    expect(await f.sync.pull(ID)).toMatchObject({ status: 'conflict', alreadyPending: true });
    await expect(f.switchFlow.run(ID, { type: 'local', name: 'feature/x' }, { guard: () => Promise.resolve('cancel'), commitFirst: () => Promise.resolve(false) })).rejects.toMatchObject({
      name: 'SwitchBlockedError',
    });
  });

  it('does not start a merge while another one waits for its decisions', async () => {
    const f = await conflicting();
    await startMerge(f, local('feature/x'), fakeMergeUi());

    const second = await startMerge(f, local('feature/x'), fakeMergeUi());

    expect(second).toMatchObject({ status: 'blocked', reason: 'waiting' });
  });

  it('the pull before the merge can stop on a conflict too: finishing it carries the merge on', async () => {
    const f = await createMergeFixture();
    f.colleaguePush('notes.md', 'one\ntwo\nthree\n');
    await f.sync.pull(ID);
    f.branchWith('feature/x', [['x.md', 'x\n']]);
    commit(f, 'notes.md', 'one\nMINE two\nthree\n', 'My change on main');
    f.colleaguePush('notes.md', 'one\nTHEIRS two\nthree\n');
    await f.sync.fetch(ID);
    const ui = fakeMergeUi({ pullFirst: true, choose: choices({ deleteBranch: true }) });

    const outcome = await startMerge(f, local('feature/x'), ui);

    expect(outcome).toMatchObject({ status: 'conflict', stage: 'pull', files: ['notes.md'] });
    expect(f.store.getMergeState(ID)).toMatchObject({ context: 'pull', mineLabel: 'main', theirsLabel: 'origin/main' });
    expect(read(f, 'x.md')).toBeNull();

    await f.conflicts.resolveWhole(ID, 'notes.md', 'theirs');
    const result = await f.conflicts.finish(ID);

    expect(mergeOutcomeOf(result)).toMatchObject({ status: 'merged', pulled: true, push: { status: 'pushed' }, branchDelete: { status: 'deleted' } });
    expect(read(f, 'x.md')).toBe('x\n');
    expect(read(f, 'notes.md')).toBe('one\nTHEIRS two\nthree\n');
    expect(f.remoteBranch('main')).toBe(f.git('rev-parse', 'HEAD'));
  });

  it('cancelling the pull before the merge ends the flow: main is as it was, nothing is merged', async () => {
    const f = await createMergeFixture();
    f.colleaguePush('notes.md', 'one\ntwo\nthree\n');
    await f.sync.pull(ID);
    f.branchWith('feature/x', [['x.md', 'x\n']]);
    commit(f, 'notes.md', 'one\nMINE two\nthree\n', 'My change on main');
    f.colleaguePush('notes.md', 'one\nTHEIRS two\nthree\n');
    await f.sync.fetch(ID);
    const mainBefore = f.git('rev-parse', 'main');
    await startMerge(f, local('feature/x'), fakeMergeUi({ pullFirst: true }));

    const result = await f.conflicts.cancel(ID);

    expect(mergeOutcomeOf(result)).toMatchObject({ status: 'cancelled', stage: 'pull' });
    expect(f.git('rev-parse', 'HEAD')).toBe(mainBefore);
    expect(read(f, 'x.md')).toBeNull();
  });

  it("main's parked changes wait during the conflict and come back after Finish", async () => {
    const f = await conflicting();
    f.git('switch', 'main');
    f.write('main-wip.md', 'wip\n');
    await f.parked.park(ID, 'main');
    f.git('switch', 'feature/x');

    const outcome = await startMerge(f, local('feature/x'), fakeMergeUi());
    expect(outcome).toMatchObject({ status: 'conflict' });
    expect(f.store.getMergeState(ID)).toMatchObject({ restoresParked: true });
    expect(read(f, 'main-wip.md')).toBeNull();

    await f.conflicts.resolveWhole(ID, 'notes.md', 'mine');
    const result = await f.conflicts.finish(ID);

    expect(mergeOutcomeOf(result)).toMatchObject({ status: 'merged', restore: { status: 'restored' } });
    expect(read(f, 'main-wip.md')).toBe('wip\n');
    expect(f.git('ls-tree', '-r', '--name-only', 'HEAD')).not.toContain('main-wip.md');
  });
});

describe('MergeFlow: delete the merged branch', () => {
  it('after a merge commit: the local branch is deleted, main and the current branch never', async () => {
    const f = await createMergeFixture();
    f.branchWith('feature/x', [['x.md', 'x\n']]);

    const outcome = await startMerge(f, local('feature/x'), fakeMergeUi({ choose: choices({ deleteBranch: true }) }));

    expect(outcome).toMatchObject({ status: 'merged', branchDelete: { status: 'deleted', where: 'local', remoteDeleted: false } });
    expect(branches(f)).toEqual(['main']);
  });

  it('after a squash: git never sees the branch as merged, so the explicit delete is used', async () => {
    const f = await createMergeFixture();
    f.branchWith('feature/x', [['x.md', 'x\n']]);
    await expect(f.branches.delete(ID, 'feature/x', { discardUnmerged: false, deleteRemote: false })).rejects.toMatchObject({ name: 'UnmergedBranchError' });

    const outcome = await startMerge(f, local('feature/x'), fakeMergeUi({ choose: choices({ style: 'squash', message: 'Squashed', deleteBranch: true }) }));

    expect(outcome).toMatchObject({ status: 'merged', style: 'squash', branchDelete: { status: 'deleted', where: 'local' } });
    expect(branches(f)).toEqual(['main']);
    expect(read(f, 'x.md')).toBe('x\n');
  });

  it('the copy on the remote is only deleted when asked for separately, and then together with the local branch', async () => {
    const f = await createMergeFixture();
    f.branchWith('feature/x', [['x.md', 'x\n']]);
    f.git('push', '-u', 'origin', 'feature/x');
    f.branchWith('feature/y', [['y.md', 'y\n']]);
    f.git('push', '-u', 'origin', 'feature/y');
    await f.store.refreshSelected();

    const ui = fakeMergeUi();
    const first = await startMerge(f, local('feature/x'), ui);
    expect(ui.requests[0]).toMatchObject({ remoteCopy: 'origin/feature/x' });
    expect(first).toMatchObject({ status: 'merged' });

    const kept = await startMerge(f, local('feature/y'), fakeMergeUi({ choose: choices({ deleteBranch: true, deleteRemoteBranch: false }) }));
    expect(kept).toMatchObject({ branchDelete: { status: 'deleted', remoteDeleted: false } });
    expect(remoteHeads(f)).toContain('feature/y');

    f.branchWith('feature/z', [['z.md', 'z\n']]);
    f.git('push', '-u', 'origin', 'feature/z');
    await f.store.refreshSelected();
    const both = await startMerge(f, local('feature/z'), fakeMergeUi({ choose: choices({ deleteBranch: true, deleteRemoteBranch: true }) }));
    expect(both).toMatchObject({ branchDelete: { status: 'deleted', where: 'local', remoteDeleted: true } });
    expect(remoteHeads(f)).not.toContain('feature/z');
    expect(branches(f)).not.toContain('feature/z');
  });

  it('a remote copy is not deleted when the local branch is kept', async () => {
    const f = await createMergeFixture();
    f.branchWith('feature/x', [['x.md', 'x\n']]);
    f.git('push', '-u', 'origin', 'feature/x');
    await f.store.refreshSelected();

    await startMerge(f, local('feature/x'), fakeMergeUi({ choose: choices({ deleteBranch: false, deleteRemoteBranch: true }) }));

    expect(remoteHeads(f)).toContain('feature/x');
    expect(branches(f)).toContain('feature/x');
  });
});

describe('MergeFlow: park changes and merge, then delete the branch the work was parked on', () => {
  it('keeps the branch, because deleting it would strand the parked work, and the parked work comes back on that branch', async () => {
    const f = await createMergeFixture();
    f.branchWith('feature/x', [['x.md', 'x\n']]);
    f.git('switch', 'feature/x');
    f.write('wip.md', 'unfinished\n');
    const ui = fakeMergeUi({ guard: ['park'], choose: choices({ deleteBranch: true, push: false }) });

    const outcome = await startMerge(f, local('feature/x'), ui);

    expect(outcome).toMatchObject({ status: 'merged', parkedFrom: 'feature/x', branchDelete: { status: 'skipped', reason: 'parkedHere' } });
    expect(branches(f)).toContain('feature/x');
    expect(stashCount(f)).toBe(1);

    // "They come back when you switch to it" is true: the branch is still there.
    f.git('switch', 'feature/x');
    expect(await f.parked.restore(ID, 'feature/x')).toMatchObject({ status: 'restored' });
    expect(read(f, 'wip.md')).toBe('unfinished\n');
  });
});

describe('MergeFlow: a branch from the remote (what an approved review merges)', () => {
  /** The colleague pushes `feature-x`; I fetch it. I have no local branch of that name. */
  async function colleagueBranch(): Promise<MergeFixture> {
    const f = await createMergeFixture();
    const { sandbox, author } = f.collab;
    sandbox.git(author.dir, 'switch', '-c', 'feature-x');
    commitFile(sandbox, author.dir, 'x.md', 'from the colleague\n', 'Colleague adds x');
    commitFile(sandbox, author.dir, 'y.md', 'also\n', 'Colleague adds y');
    sandbox.git(author.dir, 'push', 'origin', 'feature-x');
    await f.sync.fetch(ID);
    return f;
  }

  it('merges origin/feature-x into main, pushes main, and deletes the branch on the remote when asked', async () => {
    const f = await colleagueBranch();
    const ui = fakeMergeUi({ choose: choices({ deleteBranch: true }) });

    const outcome = await startMerge(f, remoteSource('feature-x'), ui);

    expect(ui.requests[0]).toMatchObject({ commits: 2, files: 2, source: { kind: 'remote', ref: 'origin/feature-x' }, remoteCopy: null });
    expect(outcome).toMatchObject({ status: 'merged', push: { status: 'pushed' }, branchDelete: { status: 'deleted', where: 'remote', remoteDeleted: true } });
    expect(subject(f)).toBe("Merge remote-tracking branch 'origin/feature-x'");
    expect(read(f, 'x.md')).toBe('from the colleague\n');
    expect(f.remoteBranch('main')).toBe(f.git('rev-parse', 'HEAD'));
    expect(remoteHeads(f)).toBe('main');
    expect(f.git('for-each-ref', '--format=%(refname)', 'refs/remotes/origin')).not.toContain('feature-x');
    expect(branches(f)).toEqual(['main']);
  });

  it('squash from the remote: one commit with the message, and the branch on the remote stays when it is not asked for', async () => {
    const f = await colleagueBranch();

    const outcome = await startMerge(f, remoteSource('feature-x'), fakeMergeUi({ choose: choices({ style: 'squash', message: 'The colleague work' }) }));

    expect(outcome).toMatchObject({ status: 'merged', style: 'squash', branchDelete: { status: 'skipped' } });
    expect(parentsOfHead(f)).toHaveLength(1);
    expect(f.git('log', '-1', '--format=%B')).toBe('The colleague work');
    expect(remoteHeads(f)).toContain('feature-x');
  });

  it('keeps the branch on the remote, and says so, when its author pushed a late fix while the dialog was open (even after a squash)', async () => {
    const f = await colleagueBranch();
    const { sandbox, author } = f.collab;
    const ui = fakeMergeUi({
      choose: choices({ style: 'squash', message: 'The colleague work', deleteBranch: true }),
      whileChoosing: () => {
        commitFile(sandbox, author.dir, 'late.md', 'a late fix\n', 'Colleague adds a late fix');
        sandbox.git(author.dir, 'push', 'origin', 'feature-x');
      },
    });

    const outcome = await startMerge(f, remoteSource('feature-x'), ui);

    expect(outcome).toMatchObject({ status: 'merged', style: 'squash', branchDelete: { status: 'skipped', reason: 'newerWork' } });
    expect(read(f, 'late.md')).toBeNull();
    expect(remoteHeads(f)).toContain('feature-x');
  });

  it('refuses to delete main on the remote', async () => {
    const f = await createMergeFixture();

    await expect(f.branches.deleteRemote(ID, 'origin', 'main')).rejects.toMatchObject({ name: 'BranchProtectedError' });
    await expect(f.branches.deleteRemote(ID, 'origin', '--all')).rejects.toMatchObject({ name: 'UnusableBranchNameError' });
    expect(remoteHeads(f)).toBe('main');
  });
});

describe('MergeFlow: a failure after the switch', () => {
  it('leaves the repository clean, on main, and says so; nothing is merged, pushed or deleted', async () => {
    const f = await createMergeFixture();
    f.branchWith('feature/x', [['x.md', 'x\n']]);
    f.git('switch', 'feature/x');
    // A commit hook that refuses every commit: the squash cannot be committed.
    const hook = gitFile(f, 'hooks/commit-msg');
    writeFileSync(hook, '#!/bin/sh\necho "no commits today" >&2\nexit 1\n');
    chmodSync(hook, 0o755);
    const mainBefore = f.git('rev-parse', 'main');

    const outcome = await startMerge(f, local('feature/x'), fakeMergeUi({ choose: choices({ style: 'squash', message: 'Squashed', deleteBranch: true }) }));

    expect(outcome).toMatchObject({ status: 'failed', step: 'merge', onMain: true, main: 'main' });
    expect(f.git('branch', '--show-current')).toBe('main');
    expect(f.git('rev-parse', 'HEAD')).toBe(mainBefore);
    expect(f.git('status', '--porcelain')).toBe('');
    expect(read(f, 'x.md')).toBeNull();
    expect(existsSync(gitFile(f, 'SQUASH_MSG'))).toBe(false);
    expect(branches(f)).toContain('feature/x');
    expect(f.remoteBranch('main')).toBe(mainBefore);
    expect(f.store.getMergeState(ID)).toBeNull();
  });

  it('puts main\'s parked changes back even when the merge fails', async () => {
    const f = await createMergeFixture();
    f.write('main-wip.md', 'wip\n');
    await f.parked.park(ID, 'main');
    f.branchWith('feature/x', [['x.md', 'x\n']]);
    f.git('switch', 'feature/x');
    const hook = gitFile(f, 'hooks/commit-msg');
    writeFileSync(hook, '#!/bin/sh\nexit 1\n');
    chmodSync(hook, 0o755);

    const outcome = await startMerge(f, local('feature/x'), fakeMergeUi({ choose: choices({ style: 'squash', message: 'Squashed' }) }));

    expect(outcome).toMatchObject({ status: 'failed', onMain: true, restore: { status: 'restored' } });
    expect(read(f, 'main-wip.md')).toBe('wip\n');
    expect(readFileSync(join(f.dir, 'main-wip.md'), 'utf8')).toBe('wip\n');
  });
});
