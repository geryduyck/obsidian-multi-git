// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { PopoverGroup } from '../../../src/shared/PopoverGroup';
import { BranchChip } from '../../../src/ui/sidebar/BranchChip';
import { local, sampleSnapshot, snapshot } from '../../helpers/branchData';
import { createFakeChangesHost, type FakeChangesHost } from '../../helpers/fakeHost';
import { createFakeStore, fakeRepo, type FakeStore, statusOutput } from '../../helpers/fakeStore';
import { installObsidianDomHelpers } from '../../stubs/obsidian';

const settle = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));

function press(target: Element, key: string, options: KeyboardEventInit = {}): KeyboardEvent {
  const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...options });
  target.dispatchEvent(event);
  return event;
}

describe('BranchChip (functional plan 5 and 15, technical plan 4.2)', () => {
  let container: HTMLElement;
  let chip: BranchChip | null = null;

  beforeEach(() => {
    installObsidianDomHelpers();
    container = document.createElement('div');
    document.body.appendChild(container);
  });

  afterEach(() => {
    chip?.destroy();
    chip = null;
    container.remove();
  });

  async function mount(options: { status?: string; branches?: ReturnType<typeof sampleSnapshot>; colours?: Record<string, string> } = {}): Promise<{ fake: FakeStore; host: FakeChangesHost }> {
    const fake = createFakeStore([fakeRepo('project')]);
    fake.status.set('project', options.status ?? statusOutput('feature/intro'));
    fake.branches.set('project', options.branches ?? sampleSnapshot());
    await fake.store.rescan();
    await fake.store.refreshStatus('project');
    await fake.store.refreshBranches('project');
    const host = createFakeChangesHost();
    Object.assign(host.colours, options.colours ?? {});
    chip = new BranchChip(container, { store: fake.store, ...host.members }, new PopoverGroup());
    return { fake, host };
  }

  const button = (): HTMLButtonElement => container.querySelector<HTMLButtonElement>('.mgit-chip') as HTMLButtonElement;
  const popover = (): HTMLElement => container.querySelector<HTMLElement>('.mgit-popover') as HTMLElement;
  const search = (): HTMLInputElement => container.querySelector<HTMLInputElement>('.mgit-popover__filter') as HTMLInputElement;
  const options = (): HTMLElement[] => Array.from(container.querySelectorAll<HTMLElement>('[role="option"]'));
  const optionNames = (): string[] => options().map((el) => el.dataset.branch ?? '');
  const headings = (): string[] => Array.from(container.querySelectorAll('.mgit-list__heading')).map((el) => el.textContent ?? '');
  const actions = (): HTMLElement[] => Array.from(container.querySelectorAll<HTMLElement>('.mgit-popover__actions button'));
  const open = (): void => button().click();
  const typeInSearch = (value: string): void => {
    search().value = value;
    search().dispatchEvent(new Event('input', { bubbles: true }));
  };

  describe('the chip', () => {
    it('shows the colour and the name of the current branch, and opens a popup', async () => {
      await mount({ colours: { 'feature/intro': '#3b82f6' } });

      expect(button().getAttribute('aria-label')).toBe('Current branch');
      expect(button().querySelector('.mgit-chip__label')?.textContent).toBe('feature/intro');
      expect(button().querySelector<HTMLElement>('.mgit-dot')?.style.getPropertyValue('--mgit-branch-colour')).toBe('#3b82f6');
      expect(button().getAttribute('aria-haspopup')).toBe('dialog');
      expect(button().getAttribute('aria-expanded')).toBe('false');
      expect(popover().hidden).toBe(true);
    });

    it('shows main in the neutral colour', async () => {
      await mount({ status: statusOutput('main'), branches: sampleSnapshot('main') });

      expect(button().querySelector<HTMLElement>('.mgit-dot')?.style.getPropertyValue('--mgit-branch-colour')).toBe('');
    });

    it('shows "Detached at abc1234" on a detached HEAD, and still lets the user create a branch', async () => {
      await mount({ status: '# branch.oid abc1234def5678abc1234def5678abc1234def56\n# branch.head (detached)\n' });

      expect(button().querySelector('.mgit-chip__label')?.textContent).toBe('Detached at abc1234');
      open();
      expect(container.querySelector('.mgit-list__note')?.textContent).toContain('You are at commit abc1234');
      expect(actions()[0]?.textContent).toBe('New branch...');
      expect(actions()[0]?.getAttribute('aria-disabled')).toBeNull();
    });

    it('shows "No commits yet" and cannot be opened in a repository without commits', async () => {
      await mount({ status: '# branch.oid (initial)\n# branch.head main\n', branches: snapshot({ local: [] }) });

      expect(button().querySelector('.mgit-chip__label')?.textContent).toBe('No commits yet');
      expect(button().disabled).toBe(true);
    });

    it('follows the status: a branch switched in a terminal shows up', async () => {
      const { fake } = await mount();

      fake.status.set('project', statusOutput('main'));
      await fake.store.refreshStatus('project');

      expect(button().querySelector('.mgit-chip__label')?.textContent).toBe('main');
    });
  });

  describe('the popover', () => {
    it('opens with a search field that has the focus, the recent branches, all branches with main first, and the actions', async () => {
      await mount();

      open();

      expect(popover().hidden).toBe(false);
      expect(button().getAttribute('aria-expanded')).toBe('true');
      expect(document.activeElement).toBe(search());
      expect(headings()).toEqual(['Recent', 'All branches']);
      // Recent: the branches you were on before, not the current one.
      expect(optionNames()).toEqual(['feature/old', 'main', 'main', 'feature/intro', 'only-behind', 'same-as-main', 'feature/old']);
      expect(actions().map((el) => el.textContent)).toEqual(['New branch...', 'Merge into main', 'Request review']);
    });

    it('marks the current branch and the branches with parked changes', async () => {
      await mount();
      open();

      const current = options().filter((el) => el.getAttribute('aria-selected') === 'true');
      expect(current.map((el) => el.dataset.branch)).toEqual(['feature/intro']);
      expect(current[0]?.querySelector('.mgit-option__check')).not.toBeNull();
      expect(options().filter((el) => el.querySelector('.mgit-option__icon[aria-label="Has parked changes"]')).map((el) => el.dataset.branch)).toEqual(['feature/old', 'feature/old']);
    });

    it('filters with the search field, without headings', async () => {
      await mount();
      open();

      typeInSearch('INTRO');
      expect(optionNames()).toEqual(['feature/intro']);
      expect(headings()).toEqual([]);

      typeInSearch('nothing like this');
      expect(optionNames()).toEqual([]);
      expect(container.querySelector('.mgit-list__empty')?.textContent).toBe('No branches match.');
    });

    it('switches to a branch when it is clicked, and closes', async () => {
      const { host } = await mount();
      open();

      options().find((el) => el.dataset.branch === 'only-behind')?.click();

      expect(host.branchCalls).toEqual(['switch:only-behind']);
      expect(popover().hidden).toBe(true);
    });

    it('does not switch when the current branch is clicked, but closes', async () => {
      const { host } = await mount();
      open();

      options().find((el) => el.getAttribute('aria-selected') === 'true')?.click();

      expect(host.branchCalls).toEqual([]);
      expect(popover().hidden).toBe(true);
    });

    it('offers "New branch..." that opens the dialog for the selected repository', async () => {
      const { host } = await mount();
      open();

      actions()[0]?.click();

      expect(host.branchCalls).toEqual(['create:project']);
      expect(popover().hidden).toBe(true);
    });

    it('has "Merge into main" and "Request review" enabled for the branch you are on, and each runs for exactly that branch', async () => {
      const { host } = await mount();
      open();

      const [, merge, review] = actions();
      expect(merge?.getAttribute('aria-disabled')).toBeNull();
      expect(review?.getAttribute('aria-disabled')).toBeNull();

      review?.click();
      expect(host.reviewCalls).toEqual(['request:project:feature/intro']);
      expect(host.mergeCalls).toEqual([]);
      expect(popover().hidden).toBe(true);

      open();
      actions()[1]?.click();
      expect(host.mergeCalls).toEqual(['merge:feature/intro']);
      expect(popover().hidden).toBe(true);
    });

    it('switches "Request review" off on main, on a detached HEAD and without a remote, and says why', async () => {
      const onMain = await mount({ status: statusOutput('main'), branches: sampleSnapshot('main') });
      open();
      expect(actions()[2]?.getAttribute('aria-disabled')).toBe('true');
      expect(actions()[2]?.getAttribute('title')).toBe('main is the main branch: only other branches are shared for review');
      actions()[2]?.click();
      expect(onMain.host.reviewCalls).toEqual([]);
      chip?.destroy();

      await mount({ status: '# branch.oid abc1234def5678abc1234def5678abc1234def56\n# branch.head (detached)\n' });
      open();
      expect(actions()[2]?.getAttribute('title')).toBe('You are not on a branch. Switch to the branch you want to share first.');
      chip?.destroy();

      const noRemote = await mount();
      const state = noRemote.fake.store.getState('project');
      if (state) state.remotes = [];
      open();
      expect(actions()[2]?.getAttribute('aria-disabled')).toBe('true');
      expect(actions()[2]?.getAttribute('title')).toBe('This repository has no remote, so there is nowhere to share the branch');
    });

    it('switches "Merge into main" off on main, and on a detached HEAD, and says why', async () => {
      await mount({ status: statusOutput('main'), branches: sampleSnapshot('main') });
      open();
      const onMain = actions()[1];
      expect(onMain?.getAttribute('aria-disabled')).toBe('true');
      expect(onMain?.getAttribute('title')).toBe('main is the main branch: there is nothing to merge it into');
      chip?.destroy();

      const detached = await mount({ status: '# branch.oid abc1234def5678abc1234def5678abc1234def56\n# branch.head (detached)\n' });
      open();
      expect(actions()[1]?.getAttribute('aria-disabled')).toBe('true');
      expect(actions()[1]?.getAttribute('title')).toBe('You are not on a branch. Switch to the branch you want to merge first.');
      actions()[1]?.click();
      expect(detached.host.mergeCalls).toEqual([]);
    });

    it('names the real main branch in the merge entry', async () => {
      await mount({ status: statusOutput('x'), branches: snapshot({ defaultBranch: 'trunk', local: [local('trunk'), local('x', { current: true })] }) });
      open();

      expect(actions()[1]?.textContent).toBe('Merge into trunk');
    });
  });

  describe('keyboard', () => {
    it('opens from the chip with Down, and moves from the search field into the list and back', async () => {
      await mount();

      press(button(), 'ArrowDown');
      expect(popover().hidden).toBe(false);
      expect(document.activeElement).toBe(search());

      press(search(), 'ArrowDown');
      expect(document.activeElement).toBe(options()[0]);
      press(document.activeElement as Element, 'ArrowDown');
      expect(document.activeElement).toBe(options()[1]);
      press(document.activeElement as Element, 'ArrowUp');
      press(document.activeElement as Element, 'ArrowUp');
      // Up from the first entry wraps to the last one: the actions are part of the list for the keyboard.
      expect(document.activeElement).toBe(actions().at(-1));
    });

    it('Home and End jump to the first and last entry, Enter picks the focused one', async () => {
      const { host } = await mount();
      open();
      press(search(), 'ArrowDown');

      press(document.activeElement as Element, 'End');
      expect(document.activeElement).toBe(actions().at(-1));
      press(document.activeElement as Element, 'Home');
      expect(document.activeElement).toBe(options()[0]);
      press(document.activeElement as Element, 'Enter');

      expect(host.branchCalls).toEqual(['switch:feature/old']);
    });

    it('Enter in the search field picks the first match', async () => {
      const { host } = await mount();
      open();
      typeInSearch('same');

      press(search(), 'Enter');

      expect(host.branchCalls).toEqual(['switch:same-as-main']);
    });

    it('Escape closes the popover and gives the focus back to the chip', async () => {
      await mount();
      open();

      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));

      expect(popover().hidden).toBe(true);
      expect(document.activeElement).toBe(button());
    });

    it('typing while a branch has the focus goes to the search field', async () => {
      await mount();
      open();
      press(search(), 'ArrowDown');

      press(document.activeElement as Element, 'x');

      expect(document.activeElement).toBe(search());
    });
  });

  it('shows the new list when the branches change while the popover is open', async () => {
    const { fake } = await mount();
    open();

    fake.branches.set('project', snapshot({ local: [local('main'), local('feature/intro', { current: true }), local('just-created')] }));
    await fake.store.refreshBranches('project');
    await settle();

    expect(optionNames()).toContain('just-created');
  });
});
