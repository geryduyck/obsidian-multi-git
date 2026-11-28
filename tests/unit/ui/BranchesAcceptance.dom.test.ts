// @vitest-environment jsdom
/**
 * Acceptance criteria of functional plan 7 (branches), driven through the real dialogs and the real
 * services on a real repository. Only Obsidian itself is faked: dialogs are the real classes on the stub.
 */
import type { App } from 'obsidian';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { DEFAULT_PALETTE } from '../../../src/settings/types';
import { BranchActions, PendingSwitch } from '../../../src/ui/integration/BranchActions';
import type { ConfirmOptions, ConfirmResult } from '../../../src/ui/modals/ConfirmModal';
import { currentBranch, localBranches, read, stashCount } from '../../helpers/branchHelpers';
import { type ChangesFixture, createChangesFixture } from '../../helpers/changesFixture';
import { commitFile, setIdentity } from '../../helpers/gitFixtures';
import { createSyncFixture } from '../../helpers/syncFixture';
import { createStubApp, installObsidianDomHelpers, Modal, type Modal as StubModal,Notice } from '../../stubs/obsidian';

/** Waits until `condition` is true: the services answer after git has finished. */
async function waitFor(condition: () => boolean, what: string): Promise<void> {
  const deadline = Date.now() + 8_000;
  while (!condition()) {
    if (Date.now() > deadline) throw new Error(`Timed out waiting for ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

const PALETTE = DEFAULT_PALETTE;

describe('Branches acceptance (functional plan 7)', () => {
  let pending: PendingSwitch | null = null;
  let focused: number;
  let confirmations: ConfirmOptions[];
  let confirmAnswer: ConfirmResult;

  beforeEach(() => {
    installObsidianDomHelpers();
    document.body.empty();
    Modal.reset();
    Notice.reset();
    focused = 0;
    confirmations = [];
    confirmAnswer = { confirmed: true, remember: false };
  });

  afterEach(() => {
    pending?.destroy();
    pending = null;
  });

  async function setup(existing?: ChangesFixture): Promise<{ f: ChangesFixture; actions: BranchActions }> {
    const f = existing ?? (await createChangesFixture());
    await f.store.refreshSelected();
    pending = new PendingSwitch(f.store);
    const actions = new BranchActions({
      app: createStubApp() as unknown as App,
      store: f.store,
      branches: f.branches,
      switchFlow: f.switchFlow,
      colours: f.colours,
      pending,
      changes: f.changes,
      getPalette: () => PALETTE,
      getRemoteName: () => 'origin',
      notify: (message) => {
        new Notice(message);
      },
      confirm: (options) => {
        confirmations.push(options);
        return Promise.resolve(confirmAnswer);
      },
      focusCommitBox: () => {
        focused += 1;
        return Promise.resolve();
      },
    });
    return { f, actions };
  }

  /** The dialog that was opened last. It is put in the page so that the focus works. */
  const lastModal = (): StubModal => {
    const modal = Modal.opened.at(-1) as StubModal;
    document.body.appendChild(modal.contentEl);
    return modal;
  };
  const modalButton = (label: string): HTMLButtonElement | undefined =>
    Array.from(lastModal().contentEl.querySelectorAll('button')).find((el) => el.textContent === label);
  const notices = (): string[] => [...Notice.shown];
  const typeName = (name: string): void => {
    const input = lastModal().contentEl.querySelector<HTMLInputElement>('input[type="text"]') as HTMLInputElement;
    input.value = name;
    input.dispatchEvent(new Event('input', { bubbles: true }));
  };

  describe('7.2 Create branch', () => {
    it('creates a branch from main, moves the uncommitted changes along, uses the next palette colour and confirms with a notice', async () => {
      const { f, actions } = await setup();
      f.git('switch', '-c', 'somewhere-else');
      f.write('README.md', '# my changes\n');
      f.write('new-note.md', 'new\n');

      const done = actions.createBranch();
      await waitFor(() => Modal.opened.length > 0, 'the dialog');
      expect(lastModal().contentEl.querySelector('.mgit-modal__message')?.textContent).toBe('Your 2 uncommitted changes will move to this branch.');
      const selected = lastModal().contentEl.querySelector('.mgit-swatch[aria-checked="true"]');
      // The branch you are on already took the first colour: the dialog suggests the next one.
      expect(selected?.getAttribute('title')).toBe(PALETTE[1]);
      typeName('feature/intro');
      modalButton('Create branch')?.click();
      await done;

      expect(currentBranch(f)).toBe('feature/intro');
      expect(f.git('rev-parse', 'HEAD')).toBe(f.git('rev-parse', 'main'));
      expect(read(f, 'README.md')).toBe('# my changes\n');
      expect(read(f, 'new-note.md')).toBe('new\n');
      expect(stashCount(f)).toBe(0);
      expect(f.colours.colourOf(f.repo.id, 'feature/intro')).toBe(PALETTE[1]);
      expect(notices()).toEqual(['Created feature/intro and switched to it.']);
      expect(f.store.getState(f.repo.id)?.status?.branch.head).toBe('feature/intro');
    });

    it('uses the colour the user picked in the dialog', async () => {
      const { f, actions } = await setup();

      const done = actions.createBranch();
      await waitFor(() => Modal.opened.length > 0, 'the dialog');
      typeName('colourful');
      lastModal().contentEl.querySelectorAll<HTMLButtonElement>('.mgit-swatch')[2]?.click();
      modalButton('Create branch')?.click();
      await done;

      expect(f.colours.colourOf(f.repo.id, 'colourful')).toBe(PALETTE[2]);
    });

    it('starts from the current branch when asked', async () => {
      const { f, actions } = await setup();
      f.git('switch', '-c', 'other');
      f.write('other.md', 'other\n');
      f.git('add', 'other.md');
      f.git('commit', '-m', 'other commit');
      const tip = f.git('rev-parse', 'HEAD');

      const done = actions.createBranch();
      await waitFor(() => Modal.opened.length > 0, 'the dialog');
      typeName('next');
      const select = lastModal().contentEl.querySelector('select') as HTMLSelectElement;
      select.selectedIndex = Array.from(select.options).findIndex((option) => option.textContent === 'Current branch (other)');
      modalButton('Create branch')?.click();
      await done;

      expect(f.git('rev-parse', 'HEAD')).toBe(tip);
    });

    it('starts from the commit that was chosen in the History tab: it is the preselected start, and the new branch begins there', async () => {
      const { f, actions } = await setup();
      const first = f.git('rev-parse', 'HEAD');
      f.write('later.md', 'later\n');
      f.git('add', 'later.md');
      f.git('commit', '-m', 'A later commit');

      const done = actions.createBranch(f.repo.id, { from: { sha: first, subject: 'Initial commit' } });
      await waitFor(() => Modal.opened.length > 0, 'the dialog');
      const select = lastModal().contentEl.querySelector('select') as HTMLSelectElement;
      expect(select.options[select.selectedIndex]?.textContent).toBe(`Commit ${first.slice(0, 7)}: Initial commit`);
      typeName('from-the-past');
      modalButton('Create branch')?.click();
      await done;

      expect(currentBranch(f)).toBe('from-the-past');
      expect(f.git('rev-parse', 'HEAD')).toBe(first);
      expect(notices()).toEqual(['Created from-the-past and switched to it.']);
    });

    it('opens the dialog for the repository it is given (the file explorer menu selects the repository first)', async () => {
      const { f, actions } = await setup();

      void actions.createBranch(f.repo.id);
      await waitFor(() => Modal.opened.length > 0, 'the dialog');

      expect(lastModal().titleEl.textContent).toBe('New branch');
    });

    it('says what is wrong in the dialog and creates nothing for a name that git does not accept', async () => {
      const { f, actions } = await setup();

      const done = actions.createBranch();
      await waitFor(() => Modal.opened.length > 0, 'the dialog');
      typeName('bad name?');
      expect(lastModal().contentEl.querySelector('.mgit-field__message')?.textContent).toContain('cannot contain spaces');
      expect(modalButton('Create branch')?.disabled).toBe(true);
      modalButton('Cancel')?.click();
      await done;

      expect(localBranches(f)).toEqual(['main']);
    });

    it('does not open the dialog in a repository without commits, and says why', async () => {
      const f = await createChangesFixture({ commits: false });
      await f.store.refreshSelected();
      const actions = new BranchActions({
        app: createStubApp() as unknown as App,
        store: f.store,
        branches: f.branches,
        switchFlow: f.switchFlow,
        colours: f.colours,
        pending: new PendingSwitch(f.store),
        changes: f.changes,
        getPalette: () => PALETTE,
        getRemoteName: () => 'origin',
        notify: (message) => {
          new Notice(message);
        },
        confirm: () => Promise.resolve({ confirmed: true, remember: false }),
        focusCommitBox: () => Promise.resolve(),
      });

      await actions.createBranch();

      expect(Modal.opened).toHaveLength(0);
      expect(notices()).toEqual(['No commits yet, make your first commit.']);
    });
  });

  describe('7.3 Switch branch with the dirty guard', () => {
    it('Cancel: nothing happens', async () => {
      const { f, actions } = await setup();
      f.git('branch', 'other');
      f.write('README.md', '# unfinished\n');

      const done = actions.switchTo(f.repo.id, 'other');
      await waitFor(() => Modal.opened.length > 0, 'the guard');
      expect(lastModal().titleEl.textContent).toBe('You have unfinished changes');
      modalButton('Cancel')?.click();
      await done;

      expect(currentBranch(f)).toBe('main');
      expect(read(f, 'README.md')).toBe('# unfinished\n');
      expect(notices()).toEqual([]);
    });

    it('Park changes and switch: the changes are parked on the branch you leave, and come back with a notice when you return', async () => {
      const { f, actions } = await setup();
      f.git('branch', 'feature/intro');
      f.write('README.md', '# unfinished\n');
      f.write('draft.md', 'draft\n');

      const there = actions.switchTo(f.repo.id, 'feature/intro');
      await waitFor(() => Modal.opened.length > 0, 'the guard');
      modalButton('Park changes and switch')?.click();
      await there;

      expect(currentBranch(f)).toBe('feature/intro');
      expect(f.git('status', '--porcelain')).toBe('');
      expect(read(f, 'draft.md')).toBeNull();
      expect(notices()).toEqual(['Parked your changes on main and switched to feature/intro.']);
      expect(f.store.getState(f.repo.id)?.parked.map((entry) => entry.branch)).toEqual(['main']);

      Notice.reset();
      await actions.switchTo(f.repo.id, 'main');

      expect(currentBranch(f)).toBe('main');
      expect(read(f, 'README.md')).toBe('# unfinished\n');
      expect(read(f, 'draft.md')).toBe('draft\n');
      expect(notices()).toEqual(['Switched to main.', 'Restored your parked changes on main']);
      expect(f.store.getState(f.repo.id)?.parked).toEqual([]);
    });

    it('Commit first: stages the changes, brings the commit box into view, waits for the commit and then continues the switch', async () => {
      const { f, actions } = await setup();
      f.git('branch', 'other');
      f.write('README.md', '# unfinished\n');
      f.write('draft.md', 'draft\n');

      const done = actions.switchTo(f.repo.id, 'other');
      await waitFor(() => Modal.opened.length > 0, 'the guard');
      modalButton('Commit first')?.click();
      await waitFor(() => pending?.get(f.repo.id) !== null && pending?.get(f.repo.id) !== undefined, 'the waiting switch');

      // Everything is staged for the commit box, which is in view, and the switch has not happened yet.
      expect(f.git('diff', '--cached', '--name-only').split('\n').sort()).toEqual(['README.md', 'draft.md']);
      expect(focused).toBe(1);
      expect(pending?.get(f.repo.id)).toEqual({ target: 'other', kind: 'switch' });
      expect(currentBranch(f)).toBe('main');

      await f.changes.commit(f.repo.id, 'Finish the draft');
      await done;

      expect(pending?.get(f.repo.id)).toBeNull();
      expect(currentBranch(f)).toBe('other');
      expect(f.git('log', '-1', '--format=%s', 'main')).toBe('Finish the draft');
      expect(notices()).toEqual(['Switched to other.']);
    });

    it('Commit first can be given up: the branch stays, the changes stay staged', async () => {
      const { f, actions } = await setup();
      f.git('branch', 'other');
      f.write('README.md', '# unfinished\n');

      const done = actions.switchTo(f.repo.id, 'other');
      await waitFor(() => Modal.opened.length > 0, 'the guard');
      modalButton('Commit first')?.click();
      await waitFor(() => pending?.get(f.repo.id) !== null, 'the waiting switch');
      pending?.cancel(f.repo.id);
      await done;

      expect(currentBranch(f)).toBe('main');
      expect(pending?.get(f.repo.id)).toBeNull();
      expect(f.git('diff', '--cached', '--name-only')).toBe('README.md');
    });

    it('reports a restore that clashes, and keeps the parked changes', async () => {
      const { f, actions } = await setup();
      f.git('branch', 'other');
      f.write('README.md', '# parked\n');
      const away = actions.switchTo(f.repo.id, 'other');
      await waitFor(() => Modal.opened.length > 0, 'the guard');
      modalButton('Park changes and switch')?.click();
      await away;
      f.git('switch', 'main');
      f.write('README.md', '# main moved on\n');
      f.git('commit', '-am', 'moved on');

      await actions.switchTo(f.repo.id, 'other');
      Notice.reset();
      await actions.switchTo(f.repo.id, 'main');

      // main has parked changes that clash with its newer file.
      expect(currentBranch(f)).toBe('main');
      expect(notices().at(-1)).toContain('Your parked changes on main clash with the files on this branch');
      expect(stashCount(f)).toBe(1);
      expect(f.store.getState(f.repo.id)?.parkedRestore?.branch).toBe('main');
    });

    it('checks out a remote branch as a local one and keeps its colour', async () => {
      const { f, actions } = await setup();
      const remote = f.sandbox.path('remote.git');
      f.sandbox.git(f.sandbox.root, 'init', '--bare', '--initial-branch=main', remote);
      f.git('remote', 'add', 'origin', remote);
      f.git('push', '-u', 'origin', 'main');
      f.git('switch', '-c', 'colleague/work');
      f.git('push', '-u', 'origin', 'colleague/work');
      f.git('switch', 'main');
      f.git('branch', '-D', 'colleague/work');
      await f.store.refreshBranches(f.repo.id);
      const shown = f.colours.colourOfRemote(f.repo.id, 'origin/colleague/work');

      await actions.checkoutRemote(f.repo.id, { remote: 'origin', name: 'colleague/work', sha: '', date: 0 });

      expect(currentBranch(f)).toBe('colleague/work');
      expect(f.colours.colourOf(f.repo.id, 'colleague/work')).toBe(shown);
      expect(notices()).toEqual(['Switched to colleague/work.']);
    });
  });

  describe('11.2 Check out to test, when a copy of the branch exists already', () => {
    it('C2: says that a copy that was behind is up to date now, and that a diverged copy was left alone and needs a Pull', async () => {
      const shared = await createSyncFixture();
      const colleague = (path: string): void => {
        const { sandbox, author } = shared.collab;
        try {
          sandbox.git(author.dir, 'switch', 'feature/x');
        } catch {
          sandbox.git(author.dir, 'switch', '-c', 'feature/x');
        }
        commitFile(sandbox, author.dir, path, 'work\n', `Add ${path}`);
        sandbox.git(author.dir, 'push', '-u', 'origin', 'feature/x');
      };
      colleague('one.md');
      shared.git('fetch', 'origin');
      shared.git('switch', '--track', '-c', 'feature/x', 'origin/feature/x');
      shared.git('switch', 'main');
      const { f, actions } = await setup(shared);
      const remote = { remote: 'origin', name: 'feature/x', sha: '', date: 0 };

      colleague('two.md');
      colleague('three.md');
      shared.git('fetch', 'origin');
      await actions.checkoutRemote(f.repo.id, remote);

      expect(read(f, 'three.md')).toBe('work\n');
      expect(notices()).toEqual([
        'Switched to feature/x.',
        'Your copy of feature/x was 2 save points behind the shared copy, so it was brought up to date. You are looking at the latest work.',
      ]);

      // My own work on the copy, and more work from the colleague: the two have diverged.
      Notice.reset();
      commitFile(f.sandbox, f.dir, 'mine.md', 'mine\n', 'My own work');
      f.git('switch', 'main');
      colleague('four.md');
      shared.git('fetch', 'origin');
      const mine = f.git('rev-parse', 'feature/x');
      await actions.checkoutRemote(f.repo.id, remote);

      expect(f.git('rev-parse', 'HEAD')).toBe(mine);
      expect(read(f, 'four.md')).toBeNull();
      expect(notices()).toEqual([
        'Switched to feature/x.',
        'Your copy of feature/x has diverged from the shared copy: each has save points the other lacks. Nothing was changed. Press Pull to bring them together.',
      ]);
    });
  });

  describe('7.4 Rename, recolour, delete', () => {
    it('renames a branch with a validated name, and explains that the shared copy keeps the old name', async () => {
      const { f, actions } = await setup();
      f.git('switch', '-c', 'old-name');
      await f.store.refreshStatus(f.repo.id);

      const done = actions.renameBranch(f.repo.id, 'old-name');
      await waitFor(() => Modal.opened.length > 0, 'the dialog');
      typeName('main');
      expect(modalButton('Rename')?.disabled).toBe(true);
      typeName('new-name');
      modalButton('Rename')?.click();
      await done;

      expect(localBranches(f)).toEqual(['main', 'new-name']);
      expect(notices()).toEqual(['Renamed old-name to new-name.']);
    });

    it('changes the colour of a branch, which applies at once', async () => {
      const { f, actions } = await setup();
      f.git('branch', 'feature/x');
      await f.store.refreshBranches(f.repo.id);
      f.colourChanges.length = 0;

      const done = actions.changeColour(f.repo.id, 'feature/x');
      await waitFor(() => Modal.opened.length > 0, 'the dialog');
      lastModal().contentEl.querySelectorAll<HTMLButtonElement>('.mgit-swatch')[2]?.click();
      modalButton('Save colour')?.click();
      await done;

      expect(f.colours.colourOf(f.repo.id, 'feature/x')).toBe(PALETTE[2]);
      expect(f.colourChanges).toEqual([f.repo.id]);
    });

    it('warns with the number of save points that are not in main, and deletes after the confirmation', async () => {
      const { f, actions } = await setup();
      f.git('switch', '-c', 'unfinished');
      for (const name of ['a.md', 'b.md', 'c.md', 'd.md']) {
        f.write(name, name);
        f.git('add', name);
        f.git('commit', '-m', `add ${name}`);
      }
      f.git('switch', 'main');

      await actions.deleteBranch(f.repo.id, 'unfinished');

      expect(confirmations).toHaveLength(1);
      expect(confirmations[0]?.title).toBe('Delete unfinished?');
      expect(confirmations[0]?.message).toContain('This branch has 4 save points that are not in main. They will be lost.');
      expect(confirmations[0]?.destructive).toBe(true);
      expect(confirmations[0]?.rememberLabel).toBeUndefined();
      expect(localBranches(f)).toEqual(['main']);
      expect(notices()).toEqual(['Deleted unfinished.']);
    });

    it('keeps the branch when the user does not confirm', async () => {
      const { f, actions } = await setup();
      f.git('switch', '-c', 'unfinished');
      f.write('a.md', 'a');
      f.git('add', 'a.md');
      f.git('commit', '-m', 'a');
      f.git('switch', 'main');
      confirmAnswer = { confirmed: false, remember: false };

      await actions.deleteBranch(f.repo.id, 'unfinished');

      expect(localBranches(f)).toEqual(['main', 'unfinished']);
      expect(notices()).toEqual([]);
    });

    it('says how many save points exist only on the shared copy, and ticking the shared copy is the confirmation to lose them', async () => {
      const { f, actions } = await setup();
      const remote = f.sandbox.path('remote.git');
      f.sandbox.git(f.sandbox.root, 'init', '--bare', '--initial-branch=main', remote);
      f.git('remote', 'add', 'origin', remote);
      f.git('push', '-u', 'origin', 'main');
      f.git('switch', '-c', 'shared');
      f.git('push', '-u', 'origin', 'shared');
      f.git('switch', 'main');
      const colleague = f.sandbox.path('colleague');
      f.sandbox.git(f.sandbox.root, 'clone', remote, colleague);
      setIdentity(f.sandbox, colleague, { name: 'Colleague', email: 'colleague@example.test' });
      f.sandbox.git(colleague, 'switch', 'shared');
      commitFile(f.sandbox, colleague, 'c1.md', '1', 'Colleague one');
      commitFile(f.sandbox, colleague, 'c2.md', '2', 'Colleague two');
      f.sandbox.git(colleague, 'push', 'origin', 'shared');
      await f.store.refreshBranches(f.repo.id);
      confirmAnswer = { confirmed: true, remember: true };

      await actions.deleteBranch(f.repo.id, 'shared');

      expect(confirmations[0]?.message).toContain('The shared copy (origin) has 2 save points that are not in main. They would be lost if you also delete the branch from there.');
      expect(notices()).toEqual(['Deleted shared from this computer and from origin.']);
      expect(f.git('ls-remote', '--heads', 'origin')).not.toContain('shared');
    });

    it('offers to delete the branch of the shared copy too, as a separate choice, and does so only when ticked', async () => {
      const { f, actions } = await setup();
      const remote = f.sandbox.path('remote.git');
      f.sandbox.git(f.sandbox.root, 'init', '--bare', '--initial-branch=main', remote);
      f.git('remote', 'add', 'origin', remote);
      f.git('push', '-u', 'origin', 'main');
      for (const name of ['keep-remote', 'drop-remote']) {
        f.git('switch', '-c', name);
        f.git('push', '-u', 'origin', name);
        f.git('switch', 'main');
      }
      await f.store.refreshBranches(f.repo.id);

      await actions.deleteBranch(f.repo.id, 'keep-remote');
      confirmAnswer = { confirmed: true, remember: true };
      await actions.deleteBranch(f.repo.id, 'drop-remote');

      expect(confirmations.map((question) => question.rememberLabel)).toEqual(['Also delete this branch from the shared copy (origin)', 'Also delete this branch from the shared copy (origin)']);
      expect(notices()).toEqual(['Deleted keep-remote.', 'Deleted drop-remote from this computer and from origin.']);
      const heads = f.git('ls-remote', '--heads', 'origin');
      expect(heads).toContain('keep-remote');
      expect(heads).not.toContain('drop-remote');
    });

    it('does not ask, and explains, when the branch is main or the branch you are on', async () => {
      const { f, actions } = await setup();
      f.git('switch', '-c', 'here');
      await f.store.refreshStatus(f.repo.id);

      await actions.deleteBranch(f.repo.id, 'main');
      await actions.deleteBranch(f.repo.id, 'here');

      expect(confirmations).toEqual([]);
      expect(notices()).toEqual(['main is the main branch: it cannot be deleted or renamed.', 'You are on here. Switch to another branch first, then delete it.']);
      expect(localBranches(f)).toEqual(['here', 'main']);
    });

    it('mentions parked changes in the question, and the parked changes stay', async () => {
      const { f, actions } = await setup();
      f.git('switch', '-c', 'parked-here');
      f.write('wip.md', 'wip\n');
      await f.parked.park(f.repo.id, 'parked-here');
      f.git('switch', 'main');

      await actions.deleteBranch(f.repo.id, 'parked-here');

      expect(confirmations[0]?.message).toContain('This branch has parked changes. They stay parked and are not deleted.');
      expect(stashCount(f)).toBe(1);
    });
  });
});
