// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { CommitBox, type CommitBoxHandlers, type CommitBoxModel } from '../../../src/ui/sidebar/CommitBox';
import { installObsidianDomHelpers } from '../../stubs/obsidian';

const settle = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));

const model = (patch: Partial<CommitBoxModel> = {}): CommitBoxModel => ({
  branch: 'feature/intro',
  detachedAt: null,
  colour: null,
  stagedCount: 1,
  changedCount: 0,
  conflictCount: 0,
  onDefaultBranch: false,
  busyLabel: null,
  ...patch,
});

interface Harness {
  box: CommitBox;
  commits: { message: string; stageAll: boolean }[];
  notices: string[];
  confirmStageAll: ReturnType<typeof vi.fn<() => Promise<boolean>>>;
  createBranch: ReturnType<typeof vi.fn<() => void>>;
}

describe('CommitBox (functional plan 6.2)', () => {
  let container: HTMLElement;
  let box: CommitBox | null = null;

  beforeEach(() => {
    installObsidianDomHelpers();
    container = document.createElement('div');
    document.body.appendChild(container);
  });

  afterEach(() => {
    box?.destroy();
    box = null;
    container.remove();
  });

  function mount(initial: CommitBoxModel, options: { createBranch?: boolean; commitResult?: boolean } = {}): Harness {
    const commits: Harness['commits'] = [];
    const notices: string[] = [];
    const confirmStageAll = vi.fn<() => Promise<boolean>>(() => Promise.resolve(true));
    const createBranch = vi.fn<() => void>();
    const handlers: CommitBoxHandlers = {
      commit: (message, stageAll) => {
        commits.push({ message, stageAll });
        return Promise.resolve(options.commitResult ?? true);
      },
      confirmStageAll,
      createBranch: options.createBranch === false ? null : createBranch,
      notify: (message) => notices.push(message),
    };
    box = new CommitBox(container, handlers, initial);
    return { box, commits, notices, confirmStageAll, createBranch };
  }

  const type = (target: CommitBox, text: string): void => {
    target.messageEl.value = text;
    target.messageEl.dispatchEvent(new Event('input', { bubbles: true }));
  };
  const press = (target: CommitBox, init: KeyboardEventInit): void => {
    target.messageEl.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true, ...init }));
  };

  describe('the message and the button', () => {
    it('has a multi-line field with the placeholder "Describe what you changed"', () => {
      const h = mount(model());

      expect(h.box.messageEl.tagName).toBe('TEXTAREA');
      expect(h.box.messageEl.placeholder).toBe('Describe what you changed');
      expect(h.box.messageEl.rows).toBeGreaterThan(1);
    });

    it('names the branch on the button and shows its colour through the custom property', () => {
      const h = mount(model({ colour: '#3b82f6' }));

      expect(h.box.buttonEl.textContent).toBe('Commit to feature/intro');
      expect(h.box.buttonEl.querySelector<HTMLElement>('.mgit-dot')?.style.getPropertyValue('--mgit-branch-colour')).toBe('#3b82f6');
    });

    it('uses the neutral colour (no custom property) when the branch has no colour yet', () => {
      const h = mount(model());

      expect(h.box.buttonEl.querySelector<HTMLElement>('.mgit-dot')?.style.getPropertyValue('--mgit-branch-colour')).toBe('');
    });

    it('is disabled while the message is empty or only white space, and says why', () => {
      const h = mount(model());

      expect(h.box.buttonEl.disabled).toBe(true);
      expect(h.box.buttonEl.title).toBe('Describe what you changed first');
      type(h.box, '   \n ');
      expect(h.box.buttonEl.disabled).toBe(true);
      type(h.box, 'Add the plan');
      expect(h.box.buttonEl.disabled).toBe(false);
      type(h.box, '');
      expect(h.box.buttonEl.disabled).toBe(true);
    });

    it('is disabled when there is nothing to commit, and while conflicts or an operation block it', () => {
      const h = mount(model({ stagedCount: 0, changedCount: 0 }));
      type(h.box, 'message');
      expect(h.box.buttonEl.disabled).toBe(true);
      expect(h.box.buttonEl.title).toBe('There are no changes to commit');

      h.box.update(model({ conflictCount: 2 }));
      expect(h.box.buttonEl.disabled).toBe(true);
      expect(h.box.buttonEl.title).toBe('Resolve the conflicts before you commit');

      h.box.update(model({ busyLabel: 'Staging changes' }));
      expect(h.box.buttonEl.disabled).toBe(true);
      expect(h.box.buttonEl.title).toBe('Staging changes');

      h.box.update(model());
      expect(h.box.buttonEl.disabled).toBe(false);
    });

    it('says what a detached HEAD commits to', () => {
      const h = mount(model({ branch: null, detachedAt: 'abc1234' }));

      expect(h.box.buttonEl.textContent).toBe('Commit at abc1234');
    });

    it('keeps the text the user typed when the model is updated', () => {
      const h = mount(model());
      type(h.box, 'half written');

      h.box.update(model({ stagedCount: 3 }));

      expect(h.box.message).toBe('half written');
    });
  });

  describe('committing', () => {
    it('commits the typed message when the button is pressed, and clears the field', async () => {
      const h = mount(model());
      type(h.box, 'Add the plan\n\nWith details');

      h.box.buttonEl.click();
      await settle();

      expect(h.commits).toEqual([{ message: 'Add the plan\n\nWith details', stageAll: false }]);
      expect(h.box.message).toBe('');
      expect(h.confirmStageAll).not.toHaveBeenCalled();
    });

    it('commits on Ctrl+Enter and on Cmd+Enter, but not on a plain Enter (that is a new line)', async () => {
      const h = mount(model());
      type(h.box, 'first');

      press(h.box, {});
      press(h.box, { shiftKey: true });
      await settle();
      expect(h.commits).toEqual([]);

      press(h.box, { ctrlKey: true });
      await settle();
      expect(h.commits).toEqual([{ message: 'first', stageAll: false }]);

      type(h.box, 'second');
      press(h.box, { metaKey: true });
      await settle();
      expect(h.commits.map((commit) => commit.message)).toEqual(['first', 'second']);
    });

    it('prevents the default of Ctrl or Cmd with Enter, so no extra line break is typed', () => {
      const h = mount(model());
      type(h.box, 'x');
      const event = new KeyboardEvent('keydown', { key: 'Enter', ctrlKey: true, bubbles: true, cancelable: true });

      h.box.messageEl.dispatchEvent(event);

      expect(event.defaultPrevented).toBe(true);
    });

    it('refuses an empty message on the shortcut too, and tells the user', async () => {
      const h = mount(model());

      press(h.box, { ctrlKey: true });
      type(h.box, '  \n ');
      press(h.box, { metaKey: true });
      await settle();

      expect(h.commits).toEqual([]);
      expect(h.notices).toEqual(['Describe what you changed first.', 'Describe what you changed first.']);
    });

    it('keeps the message when the commit fails', async () => {
      const h = mount(model(), { commitResult: false });
      type(h.box, 'important words');

      h.box.buttonEl.click();
      await settle();

      expect(h.commits).toHaveLength(1);
      expect(h.box.message).toBe('important words');
      expect(h.box.buttonEl.disabled).toBe(false);
    });

    it('cannot commit twice at the same time', async () => {
      let finish: (done: boolean) => void = () => undefined;
      const commits: string[] = [];
      box = new CommitBox(
        container,
        {
          commit: (message) => {
            commits.push(message);
            return new Promise<boolean>((resolve) => {
              finish = resolve;
            });
          },
          confirmStageAll: () => Promise.resolve(true),
          createBranch: null,
          notify: () => undefined,
        },
        model(),
      );
      type(box, 'once');

      press(box, { ctrlKey: true });
      press(box, { ctrlKey: true });
      box.buttonEl.click();
      await settle();
      expect(commits).toEqual(['once']);
      expect(box.buttonEl.disabled).toBe(true);

      finish(true);
      await settle();
      expect(commits).toEqual(['once']);
      expect(box.message).toBe('');
    });
  });

  describe('"Stage all and commit" when nothing is staged', () => {
    it('changes the button to "Stage all and commit"', () => {
      const h = mount(model({ stagedCount: 0, changedCount: 3 }));

      expect(h.box.stagesAll).toBe(true);
      expect(h.box.buttonEl.textContent).toBe('Stage all and commit');
    });

    it('asks first, and stages everything when the user agrees', async () => {
      const h = mount(model({ stagedCount: 0, changedCount: 3 }));
      type(h.box, 'Everything');

      h.box.buttonEl.click();
      await settle();

      expect(h.confirmStageAll).toHaveBeenCalledTimes(1);
      expect(h.commits).toEqual([{ message: 'Everything', stageAll: true }]);
    });

    it('does nothing and keeps the message when the user says no', async () => {
      const h = mount(model({ stagedCount: 0, changedCount: 3 }));
      h.confirmStageAll.mockResolvedValue(false);
      type(h.box, 'Everything');

      press(h.box, { ctrlKey: true });
      await settle();

      expect(h.confirmStageAll).toHaveBeenCalledTimes(1);
      expect(h.commits).toEqual([]);
      expect(h.box.message).toBe('Everything');
    });

    it('does not ask when something is staged', async () => {
      const h = mount(model({ stagedCount: 2, changedCount: 3 }));
      type(h.box, 'Only the staged ones');

      h.box.buttonEl.click();
      await settle();

      expect(h.confirmStageAll).not.toHaveBeenCalled();
      expect(h.commits).toEqual([{ message: 'Only the staged ones', stageAll: false }]);
    });
  });

  describe('the warning about committing on main (functional plan 6.2 and 6.3)', () => {
    it('is visible on the main branch, with "Create a branch instead"', () => {
      const h = mount(model({ branch: 'main', onDefaultBranch: true }), { createBranch: false });

      expect(h.box.warningEl.hidden).toBe(false);
      expect(h.box.warningEl.textContent).toContain('You are about to commit directly on main.');
      expect(h.box.warningEl.querySelector('button')?.textContent).toBe('Create a branch instead');
    });

    it('is hidden on any other branch', () => {
      const h = mount(model({ branch: 'feature/intro', onDefaultBranch: false }));

      expect(h.box.warningEl.hidden).toBe(true);
    });

    it('follows the branch when the model changes', () => {
      const h = mount(model({ branch: 'main', onDefaultBranch: true }));
      expect(h.box.warningEl.hidden).toBe(false);

      h.box.update(model({ branch: 'feature/x', onDefaultBranch: false }));
      expect(h.box.warningEl.hidden).toBe(true);

      h.box.update(model({ branch: 'master', onDefaultBranch: true }));
      expect(h.box.warningEl.hidden).toBe(false);
      expect(h.box.warningEl.textContent).toContain('directly on master.');
    });

    it('calls the create-branch handler of the host when it is available', () => {
      const h = mount(model({ branch: 'main', onDefaultBranch: true }));
      const button = h.box.warningEl.querySelector('button');

      expect(button?.getAttribute('aria-disabled')).toBeNull();
      button?.click();

      expect(h.createBranch).toHaveBeenCalledTimes(1);
    });

    it('is switched off, with a tooltip, when the host cannot create a branch', () => {
      const h = mount(model({ branch: 'main', onDefaultBranch: true }), { createBranch: false });
      const button = h.box.warningEl.querySelector('button');

      expect(button?.getAttribute('aria-disabled')).toBe('true');
      expect(button?.title).toBe('Creating a branch is not available right now');
      expect(() => button?.click()).not.toThrow();
    });
  });
});
