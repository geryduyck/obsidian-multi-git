// @vitest-environment jsdom
import type { App } from 'obsidian';
import { beforeEach, describe, expect, it } from 'vitest';

import { GitError } from '../../../src/core/git/errors';
import type { MergeOutcome, MergeUi } from '../../../src/core/services/MergeFlow';
import type { MergeSource } from '../../../src/core/services/MergeService';
import type { ApproveOutcome } from '../../../src/core/services/ReviewFlow';
import { type NoteOutcome, type RequestReviewOutcome, ReviewBranchGoneError, ReviewIdentityError, ReviewMovedError } from '../../../src/core/services/ReviewService';
import { ReviewActions } from '../../../src/ui/integration/ReviewActions';
import { createFakeStore, fakeRepo, type FakeStore, statusOutput } from '../../helpers/fakeStore';
import { createStubApp, installObsidianDomHelpers, Modal, type Modal as StubModal } from '../../stubs/obsidian';

const settle = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));

describe('ReviewActions: the dialogs and notices around reviews (functional plan 11)', () => {
  let fake: FakeStore;
  let notices: string[];
  let syncErrors: unknown[];
  let calls: string[];
  let reportedMerges: MergeOutcome[];
  let requestAnswer: RequestReviewOutcome | Error;
  let changesAnswer: NoteOutcome | Error;
  let approveAnswer: ApproveOutcome | Error;
  let actions: ReviewActions;

  const mergeUi = {} as MergeUi;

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
    calls = [];
    reportedMerges = [];
    requestAnswer = { status: 'requested', branch: 'feature/intro', remote: 'origin', setUpstream: true, noteAdded: false };
    changesAnswer = { status: 'written', sha: 'a'.repeat(40), retried: false };
    approveAnswer = { status: 'blocked', reason: 'gone' };
    actions = build(fake);
  });

  function build(source: FakeStore): ReviewActions {
    return new ReviewActions({
      app: createStubApp() as unknown as App,
      store: source.store,
      reviews: {
        list: () => Promise.resolve({ status: 'noRemote' }),
        details: () => Promise.reject(new Error('not used')),
        requestReview: (_id, branch, description) => {
          calls.push(`request:${branch}:${description}`);
          return requestAnswer instanceof Error ? Promise.reject(requestAnswer) : Promise.resolve(requestAnswer);
        },
        requestChanges: (_id, branch, feedback) => {
          calls.push(`changes:${branch}:${feedback}`);
          return changesAnswer instanceof Error ? Promise.reject(changesAnswer) : Promise.resolve(changesAnswer);
        },
      },
      flow: {
        approve: (_id, branch, ui) => {
          calls.push(`approve:${branch}`);
          ui({ ref: `origin/${branch}`, label: branch, kind: 'remote' });
          return approveAnswer instanceof Error ? Promise.reject(approveAnswer) : Promise.resolve(approveAnswer);
        },
      },
      merge: {
        createUi: (mergeSource: MergeSource) => {
          calls.push(`ui:${mergeSource.ref}`);
          return mergeUi;
        },
        report: (_id, outcome) => {
          reportedMerges.push(outcome);
        },
      },
      getRemoteName: () => 'origin',
      notify: (message) => notices.push(message),
      reportSyncError: (_id, error) => syncErrors.push(error),
    });
  }

  /** The dialog the action just opened. */
  const dialog = (): StubModal => {
    const modal = Modal.opened.at(-1);
    if (!modal) throw new Error('No dialog is open');
    return modal;
  };
  const type = (value: string): void => {
    const field = dialog().contentEl.querySelector('textarea') as HTMLTextAreaElement;
    field.value = value;
    field.dispatchEvent(new Event('input', { bubbles: true }));
  };
  const press = (label: string): void => {
    const button = Array.from(dialog().contentEl.querySelectorAll('button')).find((el) => el.textContent === label);
    if (!button) throw new Error(`No button "${label}"`);
    button.click();
  };

  describe('request review', () => {
    it('asks "What should the reviewer look at?", then shares the branch with the description', async () => {
      const done = actions.requestReview('project', 'feature/intro');
      expect(dialog().titleEl.textContent).toBe('Request review of feature/intro');
      type('Please look at the intro');
      press('Request review');
      await done;

      expect(calls).toEqual(['request:feature/intro:Please look at the intro']);
      expect(notices).toEqual(['feature/intro is on origin now. Colleagues can find it under Reviews after a fetch.']);
    });

    it('can be sent without a description, and says when a note went along', async () => {
      requestAnswer = { status: 'requested', branch: 'feature/intro', remote: 'origin', setUpstream: false, noteAdded: true };
      const done = actions.requestReview('project', 'feature/intro');
      press('Request review');
      await done;

      expect(calls).toEqual(['request:feature/intro:']);
      expect(notices).toEqual(['feature/intro is on origin now, with your note for the reviewer. Colleagues can find it under Reviews after a fetch.']);
    });

    it('sends nothing when the dialog is cancelled', async () => {
      const done = actions.requestReview('project', 'feature/intro');
      press('Cancel');
      await done;

      expect(calls).toEqual([]);
      expect(notices).toEqual([]);
    });

    it('explains why nothing happened: the main branch, a branch with nothing new, a missing branch, no remote, a cancelled push', async () => {
      const answers: RequestReviewOutcome[] = [
        { status: 'blocked', reason: 'isMain', main: 'main' },
        { status: 'blocked', reason: 'nothingToReview', main: 'main' },
        { status: 'blocked', reason: 'missing', main: 'main' },
        { status: 'blocked', reason: 'noRemote', main: 'main' },
        { status: 'cancelled' },
      ];
      for (const answer of answers) {
        requestAnswer = answer;
        const done = actions.requestReview('project', 'feature/intro');
        press('Request review');
        await done;
      }

      expect(notices).toEqual([
        'main is the main branch: only other branches are shared for review.',
        'feature/intro has nothing that main does not have yet, so there is nothing to review.',
        'The branch "feature/intro" was not found on this computer.',
        'This repository has no remote.',
        'Cancelled. Nothing was sent.',
      ]);
    });

    it('tells a failed push as a failed push is told (with Show details), and a missing email address in plain words', async () => {
      const rejected = new GitError('nonFastForward', 'rejected', ['push']);
      requestAnswer = rejected;
      let done = actions.requestReview('project', 'feature/intro');
      press('Request review');
      await done;
      expect(syncErrors).toEqual([rejected]);

      requestAnswer = new ReviewIdentityError(['email']);
      done = actions.requestReview('project', 'feature/intro');
      press('Request review');
      await done;
      expect(notices).toEqual(['Git does not know your email address yet, so Multi Git cannot sign your note. Set it in your git settings (user.email) and try again.']);

      requestAnswer = new Error('Something broke\nmore');
      done = actions.requestReview('project', 'feature/intro');
      press('Request review');
      await done;
      expect(notices.at(-1)).toBe('Could not share the branch for review. Something broke');
    });

    it('does not start a second request for the same branch while the first one waits', async () => {
      const first = actions.requestReview('project', 'feature/intro');
      const second = actions.requestReview('project', 'feature/intro');
      await second;

      expect(notices).toEqual(['Another review action is still running.']);
      expect(Modal.opened).toHaveLength(1);
      press('Cancel');
      await first;
    });
  });

  describe('the command: share the branch you are on', () => {
    it('asks for the review of the current branch', async () => {
      const done = actions.requestCurrentBranchReview();
      await settle();
      expect(dialog().titleEl.textContent).toBe('Request review of feature/intro');
      press('Cancel');
      await done;
    });

    it('explains on main, on a detached HEAD and without a repository', async () => {
      fake.status.set('project', statusOutput('main'));
      await actions.requestCurrentBranchReview();
      fake.status.set('project', '# branch.oid abc1234def5678abc1234def5678abc1234def56\n# branch.head (detached)\n');
      await actions.requestCurrentBranchReview();
      const empty = createFakeStore([]);
      await empty.store.rescan();
      await build(empty).requestCurrentBranchReview();

      expect(notices).toEqual(['You are on main. Switch to the branch you want to share first.', 'You are not on a branch. Switch to a branch first.', 'Select a repository first.']);
      expect(Modal.opened).toEqual([]);
    });
  });

  describe('request changes', () => {
    it('needs feedback, then adds the note to the branch and says that the author sees it after the next fetch', async () => {
      const done = actions.requestChanges('project', 'feature/x');
      expect(dialog().titleEl.textContent).toBe('Request changes on feature/x');
      press('Request changes');
      expect(calls).toEqual([]);
      type('Please fix the title');
      press('Request changes');
      await done;

      expect(calls).toEqual(['changes:feature/x:Please fix the title']);
      expect(notices).toEqual(['Asked for changes on feature/x. The author sees your feedback after the next fetch.']);
    });

    it('says when the note went on top of newer work, and when the push was cancelled', async () => {
      changesAnswer = { status: 'written', sha: 'a'.repeat(40), retried: true };
      let done = actions.requestChanges('project', 'feature/x');
      type('Fix it');
      press('Request changes');
      await done;
      changesAnswer = { status: 'cancelled' };
      done = actions.requestChanges('project', 'feature/x');
      type('Fix it');
      press('Request changes');
      await done;

      expect(notices).toEqual([
        'Asked for changes on feature/x. The author had added work in the meantime, so your feedback sits on top of the newest version.',
        'Cancelled. Nothing was sent.',
      ]);
    });

    it('tells the problems of a review in plain words: no email address, the branch is gone, the branch kept moving', async () => {
      for (const error of [new ReviewIdentityError(['name', 'email']), new ReviewBranchGoneError('feature/x'), new ReviewMovedError('feature/x')]) {
        changesAnswer = error;
        const done = actions.requestChanges('project', 'feature/x');
        type('Fix it');
        press('Request changes');
        await done;
      }

      expect(notices).toEqual([
        'Git does not know your name and email address yet, so Multi Git cannot sign your note. Set them in your git settings (user.name and user.email) and try again.',
        'feature/x is not on the shared copy any more, so nothing was sent. Fetch to update the list.',
        'feature/x changed again while your note was sent. Nothing was sent. Fetch and try again.',
      ]);
      expect(syncErrors).toEqual([]);
    });
  });

  describe('approve', () => {
    it('hands the merge dialogs to the flow and lets the merge notices say how it ended', async () => {
      const merged: MergeOutcome = {
        status: 'merged',
        style: 'commit',
        sha: 'abc',
        pulled: false,
        push: { status: 'pushed', setUpstream: false },
        branchDelete: { status: 'skipped', reason: 'notAsked' },
        main: 'main',
        source: { ref: 'origin/feature/x', label: 'feature/x', kind: 'remote' },
        parkedFrom: null,
        restore: null,
      };
      approveAnswer = { status: 'merge', merge: merged, noteWritten: true };

      await actions.approve('project', 'feature/x');

      expect(calls).toEqual(['approve:feature/x', 'ui:origin/feature/x']);
      expect(reportedMerges).toEqual([merged]);
      expect(notices).toEqual([]);
    });

    it('explains why nothing happened: a merge waits, the branch is gone, it is part of main already, no remote, a cancelled fetch', async () => {
      const answers: ApproveOutcome[] = [
        { status: 'blocked', reason: 'waiting' },
        { status: 'blocked', reason: 'gone' },
        { status: 'blocked', reason: 'alreadyMerged' },
        { status: 'blocked', reason: 'noRemote' },
        { status: 'cancelled' },
      ];
      for (const answer of answers) {
        approveAnswer = answer;
        await actions.approve('project', 'feature/x');
      }

      expect(notices).toEqual([
        'Finish the merge or resolve the conflicts first, then approve.',
        'feature/x is not on the shared copy any more. Fetch to update the list.',
        'feature/x is already part of main. There is nothing left to approve.',
        'This repository has no remote.',
        'Cancelled. Nothing was sent.',
      ]);
      expect(reportedMerges).toEqual([]);
    });

    it('tells a failure in plain words, and a failed network action as a failed push is told', async () => {
      approveAnswer = new ReviewIdentityError(['email']);
      await actions.approve('project', 'feature/x');
      const denied = new GitError('auth', 'Permission denied', ['push']);
      approveAnswer = denied;
      await actions.approve('project', 'feature/x');
      approveAnswer = new Error('Boom\nmore');
      await actions.approve('project', 'feature/x');

      expect(notices).toEqual([
        'Git does not know your email address yet, so Multi Git cannot sign your note. Set it in your git settings (user.email) and try again.',
        'Could not approve. Boom',
      ]);
      expect(syncErrors).toEqual([denied]);
    });
  });
});
