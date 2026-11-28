// @vitest-environment jsdom
import type { App } from 'obsidian';
import { beforeEach, describe, expect, it } from 'vitest';

import { GitError } from '../../../src/core/git/errors';
import type { RepoStore } from '../../../src/core/repo/RepoStore';
import type { MergeDefaults, MergeEnding, MergeOutcome, MergeRequest, MergeUi } from '../../../src/core/services/MergeFlow';
import type { MergeSource } from '../../../src/core/services/MergeService';
import { DEFAULT_MERGE_DEFAULTS, MergeActions } from '../../../src/ui/integration/MergeActions';
import type { ConfirmOptions, ConfirmResult } from '../../../src/ui/modals/ConfirmModal';
import { createFakeStore, fakeRepo, type FakeStore, statusOutput } from '../../helpers/fakeStore';
import { createStubApp, installObsidianDomHelpers, Modal } from '../../stubs/obsidian';

const feature: MergeSource = { ref: 'feature/intro', label: 'feature/intro', kind: 'local' };
const ending = (patch: Partial<MergeEnding> = {}): MergeEnding => ({ main: 'main', source: feature, parkedFrom: null, restore: null, ...patch });

describe('MergeActions: the dialogs and notices around the merge flow (functional plan 9)', () => {
  let fake: FakeStore;
  let notices: string[];
  let syncErrors: unknown[];
  let started: { request: MergeRequest; ui: MergeUi }[];
  let outcome: MergeOutcome | Error;
  let confirmations: ConfirmOptions[];
  let answer: ConfirmResult;
  let pendingCalls: string[];
  let actions: MergeActions;
  let build: (store: RepoStore) => MergeActions;

  beforeEach(async () => {
    installObsidianDomHelpers();
    Modal.reset();
    fake = createFakeStore([fakeRepo('project')]);
    fake.status.set('project', statusOutput('feature/intro'));
    await fake.store.rescan();
    await fake.store.refreshStatus('project');
    await fake.store.refreshBranches('project');
    notices = [];
    syncErrors = [];
    started = [];
    confirmations = [];
    pendingCalls = [];
    answer = { confirmed: true, remember: false };
    outcome = { status: 'merged', style: 'commit', sha: 'abc', pulled: false, push: { status: 'skipped' }, branchDelete: { status: 'skipped', reason: 'notAsked' }, ...ending() };
    build = (store) =>
      new MergeActions({
      app: createStubApp() as unknown as App,
      store,
      flow: {
        start: (request, ui) => {
          started.push({ request, ui });
          return outcome instanceof Error ? Promise.reject(outcome) : Promise.resolve(outcome);
        },
      },
      pending: {
        begin: (id, target, kind) => {
          pendingCalls.push(`${id}:${target}:${kind}`);
          return Promise.resolve(true);
        },
      },
      changes: {
        stageAll: () => {
          pendingCalls.push('stageAll');
          return Promise.resolve();
        },
      },
      focusCommitBox: () => {
        pendingCalls.push('focus');
        return Promise.resolve();
      },
      getRemoteName: () => 'origin',
      notify: (message) => notices.push(message),
      confirm: (options) => {
        confirmations.push(options);
        return Promise.resolve(answer);
      },
      reportSyncError: (_id, error) => syncErrors.push(error),
    });
    actions = build(fake.store);
  });

  describe('starting', () => {
    it('merges a branch of the list: a local source and the defaults "push main, keep the branch"', async () => {
      await actions.mergeIntoMain('project', 'feature/intro');

      expect(started.map((entry) => entry.request)).toEqual([{ repoId: 'project', source: feature, defaults: DEFAULT_MERGE_DEFAULTS }]);
      expect(DEFAULT_MERGE_DEFAULTS).toEqual({ push: true, deleteBranch: false, deleteRemoteBranch: false });
    });

    it('takes other defaults and a source from the remote (an approved review)', async () => {
      const defaults: MergeDefaults = { push: true, deleteBranch: true, deleteRemoteBranch: false };
      const source: MergeSource = { ref: 'origin/feature-x', label: 'feature-x', kind: 'remote' };

      await actions.mergeSource('project', source, defaults);

      expect(started[0]?.request).toEqual({ repoId: 'project', source, defaults });
    });

    it('an approval runs the same flow with the approve wording, and the merge dialogs of the source it is given', async () => {
      const source: MergeSource = { ref: 'origin/feature-x', label: 'feature-x', kind: 'remote' };
      const defaults: MergeDefaults = { push: true, deleteBranch: false, deleteRemoteBranch: false, deleteBranchWhenSquashing: true };

      await actions.mergeSource('project', source, defaults, 'approve');
      await actions.mergeSource('project', source, defaults);

      expect(started[0]?.request).toEqual({ repoId: 'project', source, defaults, variant: 'approve' });
      expect(started[1]?.request).toEqual({ repoId: 'project', source, defaults });
    });

    it('the command merges the branch you are on', async () => {
      await actions.mergeCurrentIntoMain();

      expect(started.map((entry) => entry.request.source.ref)).toEqual(['feature/intro']);
    });

    it('the command refuses and explains on main, on a detached HEAD, and without a repository', async () => {
      fake.status.set('project', statusOutput('main'));
      await actions.mergeCurrentIntoMain();
      fake.status.set('project', '# branch.oid abc1234def5678abc1234def5678abc1234def56\n# branch.head (detached)\n');
      await actions.mergeCurrentIntoMain();

      expect(started).toEqual([]);
      expect(notices).toEqual(['You are on main. Switch to the branch you want to merge first.', 'You are not on a branch. Switch to a branch first.']);

      const empty = createFakeStore([]);
      await empty.store.rescan();
      await build(empty.store).mergeCurrentIntoMain();
      expect(notices.at(-1)).toBe('Select a repository first.');
    });

    it('tells the user when the flow itself fails unexpectedly', async () => {
      outcome = new Error('Something broke\nmore');

      expect(await actions.mergeIntoMain('project', 'feature/intro')).toBeUndefined();

      expect(notices).toEqual(['Could not merge. Something broke']);
    });
  });

  describe('the questions the flow asks', () => {
    async function ui(): Promise<MergeUi> {
      await actions.mergeIntoMain('project', 'feature/intro');
      return (started[0] as { ui: MergeUi }).ui;
    }

    it('"Pull main first?" is a plain question with a way to carry on without pulling', async () => {
      const flowUi = await ui();

      expect(await flowUi.askPullFirst({ repoId: 'project', main: 'main', upstream: 'origin/main', behind: 3 })).toBe(true);
      answer = { confirmed: false, remember: false };
      expect(await flowUi.askPullFirst({ repoId: 'project', main: 'main', upstream: 'origin/main', behind: 1 })).toBe(false);

      expect(confirmations[0]).toMatchObject({ title: 'Pull main first?', confirmLabel: 'Pull first', cancelLabel: 'Merge without pulling' });
      expect(confirmations[0]?.message).toContain('main is 3 commits behind origin/main.');
      expect(confirmations[1]?.message).toContain('main is 1 commit behind origin/main.');
    });

    it('"Commit first" stages everything, brings the commit box into view and waits for the commit, telling the commit box what follows', async () => {
      const flowUi = await ui();

      expect(await flowUi.commitFirst('project', { repoId: 'project', from: 'feature/intro', to: 'main', changeCount: 2 })).toBe(true);

      expect(pendingCalls).toEqual(['stageAll', 'project:feature/intro:merge', 'focus']);
    });
  });

  describe('the notices', () => {
    const merged = (patch: Partial<Extract<MergeOutcome, { status: 'merged' }>> = {}): MergeOutcome => ({
      status: 'merged',
      style: 'commit',
      sha: 'abc',
      pulled: false,
      push: { status: 'skipped' },
      branchDelete: { status: 'skipped', reason: 'notAsked' },
      ...ending(),
      ...patch,
    });

    it('success: "feature/intro merged into main." and where main went', () => {
      actions.report('project', merged({ push: { status: 'pushed', setUpstream: false } }));
      actions.report('project', merged());

      expect(notices).toEqual(['feature/intro merged into main.', 'Pushed main to origin.', 'feature/intro merged into main.']);
    });

    it('a push that was rejected keeps the merge, says so, and hands the error to the sync notice (with its Pull button)', () => {
      const error = new GitError('nonFastForward', 'rejected (non-fast-forward)', ['push']);

      actions.report('project', merged({ push: { status: 'failed', error }, branchDelete: { status: 'skipped', reason: 'pushNotDone' } }));

      expect(notices).toEqual([
        'feature/intro merged into main, but main was not sent to the shared copy yet. Nothing is lost: the merge is on this computer.',
        'feature/intro was not deleted, because main has not reached the shared copy yet.',
      ]);
      expect(syncErrors).toEqual([error]);
    });

    it('says what happened to the merged branch', () => {
      actions.report('project', merged({ branchDelete: { status: 'deleted', where: 'local', remoteDeleted: false, remoteError: null, remoteKept: null } }));
      actions.report('project', merged({ branchDelete: { status: 'deleted', where: 'local', remoteDeleted: true, remoteError: null, remoteKept: null } }));
      actions.report('project', merged({ branchDelete: { status: 'deleted', where: 'local', remoteDeleted: false, remoteError: 'denied', remoteKept: null } }));
      actions.report('project', merged({ branchDelete: { status: 'deleted', where: 'remote', remoteDeleted: true, remoteError: null, remoteKept: null } }));
      actions.report('project', merged({ branchDelete: { status: 'failed', error: new Error('not merged\nmore') } }));

      expect(notices.filter((notice) => !notice.endsWith('merged into main.'))).toEqual([
        'Deleted feature/intro.',
        'Deleted feature/intro from this computer and from origin.',
        'Deleted feature/intro from this computer, but not from origin. denied',
        'Deleted feature/intro from origin.',
        'feature/intro was merged, but it could not be deleted. not merged',
      ]);
    });

    it('says why a branch was kept: it holds parked changes, or the shared copy has newer work or could not be looked at', () => {
      actions.report('project', merged({ branchDelete: { status: 'skipped', reason: 'parkedHere' } }));
      actions.report('project', merged({ branchDelete: { status: 'skipped', reason: 'newerWork' } }));
      actions.report('project', merged({ branchDelete: { status: 'deleted', where: 'local', remoteDeleted: false, remoteError: null, remoteKept: 'unreadable' } }));

      const kept = notices.filter((notice) => !notice.endsWith('merged into main.'));
      expect(kept[0]).toBe('feature/intro was not deleted, because it still holds your parked changes. Switch to feature/intro to bring them back, then delete it when you are done.');
      expect(kept[1]).toContain('feature/intro has newer work on the shared copy (origin) that was not merged, so it was kept there.');
      expect(kept[2]).toContain('Deleted feature/intro from this computer. The shared copy of feature/intro (origin) was kept');
    });

    it('mentions the changes that were parked on the way and the parked changes of main that came back', () => {
      actions.report('project', merged({ parkedFrom: 'feature/old', restore: { status: 'restored', withIndex: true } }));

      expect(notices).toEqual(['feature/intro merged into main.', 'Your changes on feature/old are parked. They come back when you switch to it.', 'Restored your parked changes on main']);
    });

    it('is plain about work that is in main already, and about the cases that cannot start', () => {
      actions.report('project', { status: 'upToDate', ...ending() });
      actions.report('project', { status: 'blocked', reason: 'sourceIsMain', main: 'main', source: feature });
      actions.report('project', { status: 'blocked', reason: 'sourceMissing', main: 'main', source: feature });
      actions.report('project', { status: 'blocked', reason: 'waiting', main: 'main', source: feature });
      actions.report('project', { status: 'blocked', reason: 'busy', main: null, source: feature });
      actions.report('project', { status: 'blocked', reason: 'noMain', main: null, source: feature });

      expect(notices).toEqual([
        'feature/intro is already part of main. There is nothing to merge.',
        'main is the main branch: choose another branch to merge into it.',
        'The branch "feature/intro" was not found any more.',
        'Finish the merge or resolve the conflicts first, then merge.',
        'A merge is already running.',
        'Multi Git could not find the main branch of this repository.',
      ]);
    });

    it('a merge that stops on conflicts says that the banner takes over, and that the flow carries on afterwards', () => {
      actions.report('project', { status: 'conflict', stage: 'merge', files: ['a.md'], main: 'main', source: feature, parkedFrom: null });
      actions.report('project', { status: 'conflict', stage: 'pull', files: ['a.md'], main: 'main', source: feature, parkedFrom: null });

      expect(notices).toEqual([
        'Merging feature/intro into main needs your decisions. The files show in the Changes tab. When you finish the merge, Multi Git carries on.',
        'Pulling main needs your decisions first. The files show in the Changes tab. When you finish, Multi Git carries on with the merge.',
      ]);
    });

    it('cancelling says that main is back as it was; closing the dialog or the question about changes says nothing', () => {
      actions.report('project', { status: 'cancelled', stage: 'conflict', ...ending({ restore: { status: 'restored', withIndex: false } }) });
      actions.report('project', { status: 'cancelled', stage: 'dialog', ...ending() });
      actions.report('project', { status: 'cancelled', stage: 'guard', ...ending() });

      expect(notices).toEqual(['The merge of feature/intro into main was cancelled. main is back as it was before.', 'Restored your parked changes on main']);
    });

    it('a merge of a branch from the shared copy that does not happen says that the approval stays on the branch', () => {
      const remote: MergeSource = { ref: 'origin/feature-x', label: 'feature-x', kind: 'remote' };
      actions.report('project', { status: 'cancelled', stage: 'dialog', ...ending({ source: remote }) });
      actions.report('project', { status: 'cancelled', stage: 'conflict', ...ending({ source: remote }) });
      actions.report('project', { status: 'failed', step: 'merge', error: new Error('boom'), onMain: true, ...ending({ source: remote }) });
      // A merge of a local branch has no approval to keep.
      actions.report('project', { status: 'cancelled', stage: 'dialog', ...ending() });

      const stays = 'feature-x stays marked as approved on the shared copy, but it was not merged. Approve it again when you are ready to finish.';
      expect(notices.filter((notice) => notice === stays)).toHaveLength(3);
      expect(notices.filter((notice) => notice.includes('stays marked as approved'))).toHaveLength(3);
    });

    it('a failure after the switch says plainly that nothing was merged and that the user is now on main', () => {
      actions.report('project', { status: 'failed', step: 'merge', error: new GitError('unknown', 'hook said no\nmore', ['commit']), onMain: true, ...ending() });
      actions.report('project', { status: 'failed', step: 'merge', error: new GitError('dirtyTree', 'local changes', ['merge']), onMain: true, ...ending() });
      actions.report('project', { status: 'failed', step: 'switch', error: new GitError('unknown', 'cannot switch', ['switch']), onMain: false, ...ending() });

      expect(notices).toEqual([
        'Nothing was merged and everything is as it was. You are now on main. hook said no',
        'Nothing was merged and everything is as it was. You are now on main. Your files stand in the way. Commit or park your changes first.',
        'Could not switch to the main branch, so nothing was merged. cannot switch',
      ]);
    });
  });
});
