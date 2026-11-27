// @vitest-environment jsdom
import type { App } from 'obsidian';
import { beforeEach, describe, expect, it, type Mock, vi } from 'vitest';

import { GitError } from '../../../src/core/git/errors';
import type { PullOutcome, PullUi } from '../../../src/core/services/PullFlow';
import { type PushResult, type SyncActivity, SyncBlockedError } from '../../../src/core/services/SyncService';
import { PendingSwitch } from '../../../src/ui/integration/BranchActions';
import { type NoticeAction, SyncActions, type SyncActionsDeps } from '../../../src/ui/integration/SyncActions';
import { createFakeStore, fakeRepo, type FakeStore } from '../../helpers/fakeStore';
import { installObsidianDomHelpers, Modal, Notice } from '../../stubs/obsidian';

const ID = 'project';
const app = {} as unknown as App;

interface Harness {
  actions: SyncActions;
  fake: FakeStore;
  notices: string[];
  withActions: { message: string; actions: NoticeAction[] }[];
  sync: { fetch: ReturnType<typeof vi.fn>; push: ReturnType<typeof vi.fn>; cancel: ReturnType<typeof vi.fn>; running: { value: SyncActivity | null } };
  pullFlow: { run: Mock<(id: string, ui: PullUi) => Promise<PullOutcome>> };
  pending: PendingSwitch;
  staged: string[];
  focused: number[];
}

async function setup(options: { remotes?: string[] } = {}): Promise<Harness> {
  const fake = createFakeStore([fakeRepo(ID)]);
  await fake.store.rescan();
  if (options.remotes) {
    fake.remotes.length = 0;
    fake.remotes.push(...options.remotes);
  }
  await fake.store.refreshSelected();

  const notices: string[] = [];
  const withActions: Harness['withActions'] = [];
  const running: { value: SyncActivity | null } = { value: null };
  const sync = {
    fetch: vi.fn(() => Promise.resolve({ status: 'fetched' })),
    push: vi.fn(() => Promise.resolve({ status: 'pushed', branch: 'main', remote: 'origin', setUpstream: false, ahead: 1 } as PushResult)),
    cancel: vi.fn(() => true),
    running,
  };
  const pullFlow = { run: vi.fn<(id: string, ui: PullUi) => Promise<PullOutcome>>(() => Promise.resolve({ status: 'upToDate', parkedFrom: null, restore: null })) };
  const pending = new PendingSwitch(fake.store);
  const staged: string[] = [];
  const focused: number[] = [];
  const deps: SyncActionsDeps = {
    app,
    store: fake.store,
    sync: { ...sync, activity: () => running.value, onActivityChange: () => () => undefined } as unknown as SyncActionsDeps['sync'],
    pullFlow,
    pending,
    changes: {
      stageAll: (id) => {
        staged.push(id);
        return Promise.resolve();
      },
    },
    getRemoteName: () => 'origin',
    notify: (message) => notices.push(message),
    notifyWithActions: (message, actions) => withActions.push({ message, actions }),
    focusCommitBox: () => {
      focused.push(1);
      return Promise.resolve();
    },
  };
  return { actions: new SyncActions(deps), fake, notices, withActions, sync, pullFlow, pending, staged, focused };
}

describe('SyncActions (functional plan 8)', () => {
  beforeEach(() => {
    installObsidianDomHelpers();
    Modal.reset();
    Notice.reset();
  });

  describe('fetch', () => {
    it('tells the user what happened, and how many save points wait for this branch', async () => {
      const h = await setup();

      await h.actions.fetch();
      expect(h.notices).toEqual(['Fetched from origin.']);

      h.fake.status.set(ID, '# branch.oid 1111111111111111111111111111111111111111\n# branch.head main\n# branch.upstream origin/main\n# branch.ab +0 -2\n');
      await h.fake.store.refreshStatus(ID);
      await h.actions.fetch();
      expect(h.notices.at(-1)).toBe('Fetched from origin. 2 new save points are waiting for this branch. Pull to bring them in.');
    });

    it('says when the user cancelled it', async () => {
      const h = await setup();
      h.sync.fetch.mockResolvedValueOnce({ status: 'cancelled' });

      await h.actions.fetch();

      expect(h.notices).toEqual(['Fetch cancelled.']);
    });

    it('does nothing, and says why, when the repository has no remote', async () => {
      const h = await setup({ remotes: [] });

      await h.actions.fetch();

      expect(h.notices).toEqual(['This repository has no remote.']);
      expect(h.sync.fetch).not.toHaveBeenCalled();
    });

    it('does nothing when no repository is selected', async () => {
      const h = await setup();
      h.fake.discovery.result = { status: 'ok', repos: [] };
      await h.fake.store.rescan();

      await h.actions.fetch();

      expect(h.notices).toEqual(['Select a repository first.']);
    });

    it('does not start a second action while one runs in the same repository', async () => {
      const h = await setup();
      h.sync.running.value = { action: 'fetch', startedAt: 0, lastProgressAt: 0, stalled: false };

      await h.actions.fetch();
      await h.actions.push();

      expect(h.sync.fetch).not.toHaveBeenCalled();
      expect(h.sync.push).not.toHaveBeenCalled();
    });

    it('works on the repository it is given, not only the selected one', async () => {
      const h = await setup();

      await h.actions.fetch(ID);

      expect(h.sync.fetch).toHaveBeenCalledWith(ID);
    });
  });

  describe('pull', () => {
    it('says what the pull did: nothing new, or new changes brought in', async () => {
      const h = await setup();
      h.fake.status.set(ID, '# branch.oid 1111111111111111111111111111111111111111\n# branch.head feature/intro\n');
      await h.fake.store.refreshStatus(ID);

      await h.actions.pull();
      h.pullFlow.run.mockResolvedValueOnce({ status: 'updated', parkedFrom: null, restore: null });
      await h.actions.pull();

      expect(h.notices).toEqual(['Already up to date.', 'Pulled the latest changes into feature/intro.']);
    });

    it('a pull that leaves conflicts says "The pull brought changes you need to decide on" and leaves the rest to the Conflicts group', async () => {
      const h = await setup();
      h.pullFlow.run.mockResolvedValueOnce({ status: 'conflict', files: ['README.md'], alreadyPending: false, parkedFrom: null });

      await h.actions.pull();

      expect(h.notices).toEqual(['The pull brought changes you need to decide on. The files show in the Changes tab.']);
    });

    it('tells the user whose changes stay parked when the pull ended in a conflict, and when a merge was waiting already', async () => {
      const h = await setup();
      h.pullFlow.run.mockResolvedValueOnce({ status: 'conflict', files: ['README.md'], alreadyPending: false, parkedFrom: 'main' });
      h.pullFlow.run.mockResolvedValueOnce({ status: 'conflict', files: ['README.md'], alreadyPending: true, parkedFrom: null });

      await h.actions.pull();
      await h.actions.pull();

      expect(h.notices).toEqual([
        'The pull brought changes you need to decide on. The files show in the Changes tab. Your own changes stay parked on main.',
        'A merge is waiting for your decision. Resolve the conflicts first, then pull again.',
      ]);
    });

    it('after "Park changes and pull" it says the changes are back, or that they clash and stay parked', async () => {
      const h = await setup();
      h.fake.status.set(ID, '# branch.oid 1111111111111111111111111111111111111111\n# branch.head main\n');
      await h.fake.store.refreshStatus(ID);
      h.pullFlow.run.mockResolvedValueOnce({ status: 'updated', parkedFrom: 'main', restore: { status: 'restored', withIndex: true } });
      h.pullFlow.run.mockResolvedValueOnce({ status: 'updated', parkedFrom: 'main', restore: { status: 'conflict', files: ['a.md'] } });

      await h.actions.pull();
      await h.actions.pull();

      expect(h.notices[0]).toBe('Pulled the latest changes into main and brought your parked changes back.');
      expect(h.notices[1]).toBe('Pulled the latest changes into main.');
      expect(h.notices[2]).toContain('Your parked changes on main clash with the files on this branch.');
    });

    it('says nothing when the user cancelled the dialog, and says so when git was stopped', async () => {
      const h = await setup();
      h.pullFlow.run.mockResolvedValueOnce({ status: 'declined' });
      h.pullFlow.run.mockResolvedValueOnce({ status: 'cancelled', parkedFrom: null, restore: null });

      await h.actions.pull();
      expect(h.notices).toEqual([]);
      await h.actions.pull();
      expect(h.notices).toEqual(['Pull cancelled.']);
    });

    it('shows the dialog about unfinished changes with the words of the pull, and "Park changes and pull" is an answer', async () => {
      const h = await setup();
      let ui: PullUi | null = null;
      h.pullFlow.run.mockImplementationOnce((_id, given) => {
        ui = given;
        return Promise.resolve({ status: 'declined' });
      });
      await h.actions.pull();

      const answer = (ui as PullUi | null)?.guard({ repoId: ID, from: 'feature/intro', to: 'origin', changeCount: 2 });
      const modal = Modal.opened.at(-1) as unknown as { titleEl: HTMLElement; contentEl: HTMLElement };

      expect(modal.titleEl.textContent).toBe('Commit or park your changes first');
      expect(Array.from(modal.contentEl.querySelectorAll('button')).map((button) => button.textContent)).toEqual(['Commit first', 'Park changes and pull', 'Cancel']);
      expect(modal.contentEl.textContent).toContain('2 files have unfinished changes on feature/intro');
      Array.from(modal.contentEl.querySelectorAll('button')).find((button) => button.textContent === 'Park changes and pull')?.click();
      await expect(answer).resolves.toBe('park');
    });

    it('"Commit first" stages everything, shows the commit box, and waits for the commit that the pull continues after', async () => {
      const h = await setup();
      let ui: PullUi | null = null;
      h.pullFlow.run.mockImplementationOnce((_id, given) => {
        ui = given;
        return Promise.resolve({ status: 'declined' });
      });
      await h.actions.pull();

      const waiting = (ui as PullUi | null)?.commitFirst(ID, { repoId: ID, from: 'main', to: 'origin', changeCount: 1 });
      await new Promise((resolve) => setTimeout(resolve, 0));

      expect(h.staged).toEqual([ID]);
      expect(h.focused).toHaveLength(1);
      expect(h.pending.get(ID)).toEqual({ target: 'origin', kind: 'pull' });
      h.pending.cancel(ID);
      await expect(waiting).resolves.toBe(false);
    });
  });

  describe('push', () => {
    it('says where the branch went, and that it now follows the branch on the shared copy after the first push', async () => {
      const h = await setup();
      h.sync.push.mockResolvedValueOnce({ status: 'pushed', branch: 'feature/x', remote: 'origin', setUpstream: true, ahead: null });
      h.sync.push.mockResolvedValueOnce({ status: 'pushed', branch: 'feature/x', remote: 'origin', setUpstream: false, ahead: 2 });
      h.sync.push.mockResolvedValueOnce({ status: 'pushed', branch: 'feature/x', remote: 'origin', setUpstream: false, ahead: 0 });
      h.sync.push.mockResolvedValueOnce({ status: 'cancelled' });

      for (let i = 0; i < 4; i++) await h.actions.push();

      expect(h.notices).toEqual([
        'Pushed feature/x to origin. It now follows origin/feature/x.',
        'Pushed feature/x to origin.',
        'Nothing new to push.',
        'Push cancelled.',
      ]);
    });

    it('a rejection because someone else pushed first says so, with a Pull button that pulls, and never forces', async () => {
      const h = await setup();
      h.sync.push.mockRejectedValueOnce(new GitError('nonFastForward', " ! [rejected]        main -> main (fetch first)\nerror: failed to push some refs to 'origin'", ['push', 'origin', 'main']));

      await h.actions.push();

      expect(h.withActions).toHaveLength(1);
      expect(h.withActions[0]?.message).toBe('Someone else pushed first. Pull, then push again.');
      expect(h.withActions[0]?.actions.map((action) => action.label)).toEqual(['Pull', 'Show details']);
      expect(h.pullFlow.run).not.toHaveBeenCalled();

      h.withActions[0]?.actions[0]?.onClick();
      await new Promise((resolve) => setTimeout(resolve, 0));

      expect(h.pullFlow.run).toHaveBeenCalledWith(ID, expect.anything());
      // Nothing in the arguments that were run asks for more than a plain push.
      expect(h.sync.push).toHaveBeenCalledTimes(1);
    });

    it('offers Pull after a rejected push only when the pushed branch is the one you are on (a review branch is not)', async () => {
      const h = await setup();
      const rejected = new GitError('nonFastForward', ' ! [rejected]        feature/x -> feature/x (fetch first)', ['push', 'origin', 'feature/x']);

      // The selected repository is on main: a push of another branch is not helped by pulling main.
      h.actions.reportError(ID, rejected, { pushedBranch: 'feature/x' });
      h.actions.reportError(ID, rejected, { pushedBranch: 'main' });
      h.actions.reportError(ID, rejected);

      expect(h.withActions.map((entry) => entry.actions.map((action) => action.label))).toEqual([['Show details'], ['Pull', 'Show details'], ['Pull', 'Show details']]);
    });
  });

  describe('failures: friendly message and "Show details" with the raw text', () => {
    it('an authentication failure gets the message of the functional plan, and Show details opens what git said, with a copy button', async () => {
      const h = await setup();
      const stderr = "fatal: could not read Username for 'http://127.0.0.1:1234': terminal prompts disabled\n";
      h.sync.fetch.mockRejectedValueOnce(new GitError('auth', stderr, ['fetch', '--prune', 'origin']));

      await h.actions.fetch();

      expect(h.withActions[0]?.message).toBe('Git could not log in to the remote. Check your git credentials outside Obsidian.');
      expect(h.withActions[0]?.actions.map((action) => action.label)).toEqual(['Show details']);

      h.withActions[0]?.actions[0]?.onClick();
      const modal = Modal.opened.at(-1) as unknown as { titleEl: HTMLElement; contentEl: HTMLElement };

      expect(modal.titleEl.textContent).toBe('Details');
      expect(modal.contentEl.querySelector('.mgit-details__command')?.textContent).toBe('git fetch --prune origin');
      expect(modal.contentEl.querySelector('.mgit-details__output')?.textContent).toBe(stderr.trim());
      expect(Array.from(modal.contentEl.querySelectorAll('button')).map((button) => button.textContent)).toEqual(['Copy', 'Close']);
    });

    it('a push that cannot start (detached HEAD) is explained without details', async () => {
      const h = await setup();
      h.sync.push.mockRejectedValueOnce(new SyncBlockedError('detached'));

      await h.actions.push();

      expect(h.notices).toEqual(['You are not on a branch. Switch to a branch first.']);
      expect(h.withActions).toEqual([]);
    });

    it('a pull that fails is reported once, in the same way', async () => {
      const h = await setup();
      h.pullFlow.run.mockRejectedValueOnce(new GitError('timeout', 'block timeout reached', ['pull', '--no-rebase', '--no-edit']));

      await h.actions.pull();

      expect(h.withActions[0]?.message).toBe('The shared copy did not answer in time. Check your internet connection and try again.');
    });
  });

  describe('cancel and activity', () => {
    it('passes Cancel on to the service, and the activity through', async () => {
      const h = await setup();
      h.sync.running.value = { action: 'pull', startedAt: 1, lastProgressAt: 1, stalled: true };

      h.actions.cancel(ID);

      expect(h.sync.cancel).toHaveBeenCalledWith(ID);
      expect(h.actions.activity(ID)).toMatchObject({ action: 'pull', stalled: true });
    });
  });
});
