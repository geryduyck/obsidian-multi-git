// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { BranchesPanel } from '../../../src/ui/sidebar/BranchesPanel';
import { local, NOW_SECONDS, sampleSnapshot, snapshot } from '../../helpers/branchData';
import { createFakeChangesHost, type FakeChangesHost } from '../../helpers/fakeHost';
import { createFakeStore, fakeRepo, type FakeStore, statusOutput } from '../../helpers/fakeStore';
import { installObsidianDomHelpers, Menu } from '../../stubs/obsidian';

const settle = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));

describe('BranchesPanel (functional plan 7.1)', () => {
  let container: HTMLElement;
  let panel: BranchesPanel | null = null;

  beforeEach(() => {
    installObsidianDomHelpers();
    Menu.reset();
    container = document.createElement('div');
    document.body.appendChild(container);
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(NOW_SECONDS * 1000);
  });

  afterEach(() => {
    panel?.destroy();
    panel = null;
    container.remove();
    vi.useRealTimers();
  });

  interface Mounted {
    fake: FakeStore;
    host: FakeChangesHost;
  }

  async function mount(
    branches: ReturnType<typeof sampleSnapshot> | null = sampleSnapshot(),
    statusBranch = 'feature/intro',
    remotes: string[] | null = ['origin'],
    colours: Record<string, string> = {},
  ): Promise<Mounted> {
    const fake = createFakeStore([fakeRepo('project')]);
    fake.status.set('project', statusOutput(statusBranch));
    if (branches) fake.branches.set('project', branches);
    await fake.store.rescan();
    if (branches) {
      await fake.store.refreshStatus('project');
      await fake.store.refreshBranches('project');
    }
    const state = fake.store.getState('project');
    if (state) state.remotes = remotes;
    const host = createFakeChangesHost();
    Object.assign(host.colours, colours);
    panel = new BranchesPanel(container, { store: fake.store, ...host.members });
    return { fake, host };
  }

  const rows = (): HTMLElement[] => Array.from(container.querySelectorAll<HTMLElement>('.mgit-branch:not(.mgit-branch--remote)'));
  const names = (): string[] => rows().map((row) => row.querySelector('.mgit-branch__name')?.textContent ?? '');
  const row = (name: string): HTMLElement => rows().find((el) => el.dataset.branch === name) as HTMLElement;
  const lines = (name: string): string[] => Array.from(row(name).querySelectorAll('.mgit-branch__line')).map((el) => el.textContent ?? '');
  const menuTitles = (): string[] => Menu.shown.at(-1)?.items.map((item) => item.title) ?? [];
  const menuItem = (title: string) => Menu.shown.at(-1)?.items.find((item) => item.title === title);

  describe('the local branches', () => {
    it('lists them with main pinned on top and the others by the date of their last commit', async () => {
      await mount();

      expect(names()).toEqual(['main', 'feature/intro', 'only-behind', 'same-as-main', 'feature/old']);
      expect(container.querySelector('.mgit-collapsible__title')?.textContent).toBe('Local branches');
      expect(container.querySelector('.mgit-collapsible .mgit-badge')?.textContent).toBe('5');
    });

    it('marks the current branch', async () => {
      await mount();

      expect(row('feature/intro').classList.contains('mgit-branch--current')).toBe(true);
      expect(row('feature/intro').querySelector('.mgit-branch__tag')?.textContent).toBe('Current');
      expect(row('main').querySelector('.mgit-branch__tag')).toBeNull();
      expect(row('feature/intro').querySelector('.mgit-branch__main')?.getAttribute('aria-label')).toBe('feature/intro (the branch you are on)');
    });

    it('says how far a branch is ahead of and behind main, in words', async () => {
      await mount();

      expect(lines('feature/intro')[0]).toBe('3 ahead of main, 1 behind');
      expect(lines('feature/old')[0]).toBe('1 ahead of main');
      expect(lines('only-behind')[0]).toBe('4 behind main');
      expect(lines('same-as-main')[0]).toBe('Up to date with main');
      expect(lines('main').some((line) => line.includes('ahead of'))).toBe(false);
    });

    it('says how far a branch is from its upstream, and says nothing without an upstream (functional plan 15)', async () => {
      await mount();

      expect(lines('feature/intro')[1]).toBe('1 outgoing, 2 incoming');
      expect(lines('main')).not.toContain('1 outgoing');
      expect(lines('main')[0]).toBe('In sync with the shared copy');
      expect(lines('feature/old').some((line) => /outgoing|incoming|shared copy/.test(line))).toBe(false);
    });

    it('says when the upstream of a branch is gone', async () => {
      await mount(snapshot({ local: [local('main', { current: true, aheadOfDefault: null, behindDefault: null }), local('x', { upstream: 'origin/x', upstreamGone: true })] }), 'main');

      expect(lines('x')).toContain('No longer on the shared copy');
    });

    it('shows the parked-changes icon only on branches that have parked changes', async () => {
      await mount();

      const icon = row('feature/old').querySelector('.mgit-branch__parked');
      expect(icon?.getAttribute('aria-label')).toBe('Has parked changes');
      expect(icon?.getAttribute('data-icon')).toBe('archive');
      expect(row('main').querySelector('.mgit-branch__parked')).toBeNull();
      expect(container.querySelectorAll('.mgit-branch__parked')).toHaveLength(1);
    });

    it('shows the date of the last commit as people say it, with the exact time as a tooltip', async () => {
      await mount();

      expect(lines('feature/intro').at(-1)).toBe('Last commit 10 minutes ago');
      expect(lines('feature/old').at(-1)).toBe('Last commit 3 days ago');
      expect(row('feature/intro').querySelector('.mgit-branch__date')?.getAttribute('title')).toMatch(/2023/);
    });

    it('draws the colour of each branch on its dot, and main without one', async () => {
      await mount(sampleSnapshot(), 'feature/intro', ['origin'], { 'feature/intro': '#3b82f6' });

      const dot = (name: string): string => row(name).querySelector<HTMLElement>('.mgit-dot')?.style.getPropertyValue('--mgit-branch-colour') ?? '';
      expect(dot('feature/intro')).toBe('#3b82f6');
      expect(dot('main')).toBe('');
    });
  });

  describe('switching and the row menu', () => {
    it('switches when a row is clicked, and does nothing for the branch you are on', async () => {
      const { host } = await mount();

      row('feature/old').querySelector<HTMLButtonElement>('.mgit-branch__main')?.click();
      row('feature/intro').querySelector<HTMLButtonElement>('.mgit-branch__main')?.click();

      expect(host.branchCalls).toEqual(['switch:feature/old']);
    });

    it('has the menu Switch, Merge into main, Request review, Rename, Change colour and Delete', async () => {
      await mount();

      row('feature/old').querySelector<HTMLButtonElement>('.mgit-branch__more')?.click();

      expect(menuTitles()).toEqual(['Switch', 'Merge into main', 'Request review', 'Rename', 'Change colour', 'Delete']);
      expect(Menu.shown.at(-1)?.items.map((item) => item.disabled)).toEqual([false, false, false, false, false, false]);
      expect(menuItem('Delete')?.warning).toBe(true);
    });

    it('has "Merge into main" enabled for a branch, and runs the merge for exactly that branch', async () => {
      const { host } = await mount();

      row('feature/old').querySelector<HTMLButtonElement>('.mgit-branch__more')?.click();
      const item = menuItem('Merge into main');
      expect(item?.disabled).toBe(false);
      void item?.callback?.();

      // Also for a branch that is not the one you are on: the flow switches to main by itself.
      row('only-behind').querySelector<HTMLButtonElement>('.mgit-branch__more')?.click();
      void menuItem('Merge into main')?.callback?.();

      expect(host.mergeCalls).toEqual(['merge:feature/old', 'merge:only-behind']);
    });

    it('does not offer to merge main into itself, and says why', async () => {
      await mount();

      row('main').querySelector<HTMLButtonElement>('.mgit-branch__more')?.click();

      const item = menuItem('Merge into main');
      expect(item?.disabled).toBe(true);
      expect(item?.dom.getAttribute('title')).toBe('main is the main branch: there is nothing to merge it into');
    });

    it('has "Request review" enabled for a branch, and asks for the review of exactly that branch (also one you are not on)', async () => {
      const { host } = await mount();

      row('feature/old').querySelector<HTMLButtonElement>('.mgit-branch__more')?.click();
      const item = menuItem('Request review');
      expect(item?.disabled).toBe(false);
      void item?.callback?.();
      row('only-behind').querySelector<HTMLButtonElement>('.mgit-branch__more')?.click();
      void menuItem('Request review')?.callback?.();

      expect(host.reviewCalls).toEqual(['request:project:feature/old', 'request:project:only-behind']);
    });

    it('does not offer a review of main, nor without a remote, and says why', async () => {
      await mount();
      row('main').querySelector<HTMLButtonElement>('.mgit-branch__more')?.click();
      const onMain = menuItem('Request review');
      expect(onMain?.disabled).toBe(true);
      expect(onMain?.dom.getAttribute('title')).toBe('main is the main branch: only other branches are shared for review');

      panel?.destroy();
      container.empty();
      await mount(sampleSnapshot(), 'feature/intro', []);
      row('feature/old').querySelector<HTMLButtonElement>('.mgit-branch__more')?.click();
      const withoutRemote = menuItem('Request review');
      expect(withoutRemote?.disabled).toBe(true);
      expect(withoutRemote?.dom.getAttribute('title')).toBe('This repository has no remote, so there is nowhere to share the branch');
    });

    it('each enabled entry does its job', async () => {
      const { host } = await mount();

      row('feature/old').querySelector<HTMLButtonElement>('.mgit-branch__more')?.click();
      for (const title of ['Switch', 'Rename', 'Change colour', 'Delete']) void menuItem(title)?.callback?.();

      expect(host.branchCalls).toEqual(['switch:feature/old', 'rename:feature/old', 'colour:feature/old', 'delete:feature/old']);
    });

    it('does not allow main to be renamed, recoloured or deleted, and explains why', async () => {
      await mount();

      row('main').querySelector<HTMLButtonElement>('.mgit-branch__more')?.click();

      expect(menuItem('Rename')?.disabled).toBe(true);
      expect(menuItem('Change colour')?.disabled).toBe(true);
      expect(menuItem('Delete')?.disabled).toBe(true);
      expect(menuItem('Delete')?.dom.getAttribute('title')).toBe('The main branch cannot be deleted');
    });

    it('does not allow the branch you are on to be deleted or switched to', async () => {
      await mount();

      row('feature/intro').querySelector<HTMLButtonElement>('.mgit-branch__more')?.click();

      expect(menuItem('Switch')?.disabled).toBe(true);
      expect(menuItem('Delete')?.disabled).toBe(true);
      expect(menuItem('Delete')?.dom.getAttribute('title')).toBe('You cannot delete the branch you are on');
      expect(menuItem('Rename')?.disabled).toBe(false);
    });

    it('opens the same menu with a right click', async () => {
      await mount();

      row('feature/old').dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 10, clientY: 20 }));

      expect(menuTitles()).toContain('Rename');
      expect(Menu.shown.at(-1)?.position).toEqual({ x: 10, y: 20 });
    });

    it('names the real main branch in the merge entry when it is not called main', async () => {
      await mount(snapshot({ defaultBranch: 'trunk', local: [local('trunk', { aheadOfDefault: null, behindDefault: null }), local('x', { current: true })] }), 'x');

      row('x').querySelector<HTMLButtonElement>('.mgit-branch__more')?.click();

      expect(menuTitles()[1]).toBe('Merge into trunk');
      expect(lines('x')[0]).toBe('Up to date with trunk');
    });
  });

  describe('the remote branches', () => {
    const remoteRows = (): HTMLElement[] => Array.from(container.querySelectorAll<HTMLElement>('.mgit-branch--remote'));
    const remoteToggle = (): HTMLButtonElement =>
      Array.from(container.querySelectorAll<HTMLButtonElement>('.mgit-collapsible__toggle')).find((el) => el.textContent?.startsWith('Remote branches')) as HTMLButtonElement;

    it('is a collapsed group, and opens to a list without main, each with Check out', async () => {
      const { host } = await mount();
      expect(remoteToggle().getAttribute('aria-expanded')).toBe('false');
      expect(remoteToggle().querySelector('.mgit-badge')?.textContent).toBe('2');

      remoteToggle().click();

      expect(remoteRows().map((el) => el.querySelector('.mgit-branch__name')?.textContent)).toEqual(['feature/intro', 'colleague/work']);
      expect(remoteRows()[1]?.querySelector('.mgit-branch__date')?.textContent).toBe('Last commit yesterday');
      remoteRows()[1]?.querySelector<HTMLButtonElement>('.mgit-branch__check-out')?.click();
      expect(host.branchCalls).toEqual(['checkout:origin/colleague/work']);
    });

    it('stays open or closed across redraws', async () => {
      const { fake } = await mount();
      remoteToggle().click();

      await fake.store.refreshBranches('project');
      fake.store.notifyBranchesChanged('project');

      expect(remoteToggle().getAttribute('aria-expanded')).toBe('true');
    });

    it('says that there is no remote, and lists nothing, when the repository has none (functional plan 4.3)', async () => {
      await mount(sampleSnapshot(), 'feature/intro', []);
      remoteToggle().click();

      expect(container.textContent).toContain('This repository has no remote.');
      expect(remoteRows()).toEqual([]);
      expect(remoteToggle().querySelector('.mgit-badge')?.classList.contains('mgit-hidden')).toBe(true);
    });

    it('says when the shared copy has no other branches', async () => {
      await mount(snapshot({ local: [local('main', { current: true })], remote: [] }), 'main');
      remoteToggle().click();

      expect(container.textContent).toContain('No branches on the shared copy.');
    });
  });

  describe('states (functional plan 4.3 and 15)', () => {
    it('says it is reading the branches before they are known', async () => {
      await mount(null);

      expect(container.querySelector('.mgit-branches__lists')?.textContent).toBe('Reading your branches...');
    });

    it('says "No commits yet, make your first commit" and switches New branch off in a repository without commits', async () => {
      const fake = createFakeStore([fakeRepo('project')]);
      fake.status.set('project', '# branch.oid (initial)\n# branch.head main\n? first.md\n');
      await fake.store.rescan();
      await fake.store.refreshSelected();
      const host = createFakeChangesHost();
      panel = new BranchesPanel(container, { store: fake.store, ...host.members });

      expect(container.querySelector('.mgit-branches__lists')?.textContent).toBe('No commits yet, make your first commit.');
      const newButton = container.querySelector<HTMLButtonElement>('.mgit-branches__toolbar button');
      expect(newButton?.getAttribute('aria-disabled')).toBe('true');
      newButton?.click();
      expect(host.branchCalls).toEqual([]);
    });

    it('has a New branch button that opens the dialog for the selected repository', async () => {
      const { host } = await mount();

      const newButton = container.querySelector<HTMLButtonElement>('.mgit-branches__toolbar button');
      expect(newButton?.textContent).toBe('New branch');
      newButton?.click();

      expect(host.branchCalls).toEqual(['create:project']);
    });

    it('redraws when the branches change, and not when nothing changed', async () => {
      const { fake } = await mount();
      const before = row('main');

      fake.store.notifyBranchesChanged('project');
      await settle();
      expect(row('main')).toBe(before);

      fake.branches.set('project', snapshot({ local: [local('main', { current: true }), local('brand-new')], defaultBranch: 'main' }));
      await fake.store.refreshBranches('project');
      expect(names()).toEqual(['main', 'brand-new']);
    });
  });
});
