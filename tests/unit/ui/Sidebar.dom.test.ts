// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import type { TabId } from '../../../src/constants';
import type { DiscoveryResult } from '../../../src/core/discovery/RepoDiscovery';
import type { RepoInfo } from '../../../src/core/repo/types';
import type { ReviewBranch } from '../../../src/core/services/ReviewService';
import { Sidebar } from '../../../src/ui/sidebar/Sidebar';
import type { SidebarHost } from '../../../src/ui/sidebar/SidebarHost';
import { createFakeChangesHost, type FakeChangesHost } from '../../helpers/fakeHost';
import { createFakeStore, fakeRepo, type FakeStore, statusOutput } from '../../helpers/fakeStore';
import { branchyHistory } from '../../helpers/historyData';
import { installObsidianDomHelpers, Menu } from '../../stubs/obsidian';

const settle = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));

interface Recorder {
  host: SidebarHost;
  calls: string[];
  activeTab: { value: TabId };
  fake: FakeChangesHost;
}

function createHost(fake: FakeStore, activeTab: TabId = 'changes'): Recorder {
  const calls: string[] = [];
  const tab = { value: activeTab };
  const changesHost = createFakeChangesHost();
  const host: SidebarHost = {
    store: fake.store,
    getActiveTab: () => tab.value,
    setActiveTab: (next) => {
      tab.value = next;
      calls.push(`tab:${next}`);
    },
    getScanSettings: () => ({ maxDepth: 4 }),
    rescan: () => calls.push('rescan'),
    openSettings: () => calls.push('settings'),
    openRepoFolder: (repo: RepoInfo) => calls.push(`folder:${repo.vaultPath}`),
    switchToSingleMode: () => calls.push('single'),
    ...changesHost.members,
  };
  return { host, calls, activeTab: tab, fake: changesHost };
}

describe('Sidebar', () => {
  let container: HTMLElement;
  let sidebar: Sidebar | null = null;

  beforeEach(() => {
    installObsidianDomHelpers();
    Menu.reset();
    container = document.createElement('div');
    document.body.appendChild(container);
  });

  afterEach(() => {
    sidebar?.destroy();
    sidebar = null;
    container.remove();
  });

  function show(fake: FakeStore, activeTab?: TabId): Recorder {
    const recorder = createHost(fake, activeTab);
    sidebar = new Sidebar(container, recorder.host);
    return recorder;
  }

  const text = (): string => container.textContent ?? '';
  const button = (label: string): HTMLButtonElement | undefined =>
    Array.from(container.querySelectorAll('button')).find((el) => el.textContent === label);

  describe('messages instead of a repository (functional plan 4.3)', () => {
    async function scanWith(result: DiscoveryResult | null, git?: Partial<FakeStore['git']['check']>): Promise<FakeStore> {
      const fake = createFakeStore([]);
      if (result) fake.discovery.result = result;
      if (git) fake.git.check = { ...fake.git.check, ...git };
      await fake.store.rescan();
      return fake;
    }

    it('says it is looking while the first scan has not finished', () => {
      const fake = createFakeStore([fakeRepo('a')]);

      show(fake);

      expect(text()).toBe('Looking for repositories...');
      expect(container.querySelector('[role="tablist"]')).toBeNull();
    });

    it('git not found: explains, links to the install page, and offers Open settings and Rescan', async () => {
      const fake = await scanWith(null, { ok: false, path: null, version: null, error: 'Git was not found in any folder on the search path.' });
      const { calls } = show(fake);

      expect(container.querySelector('.mgit-state__title')?.textContent).toBe('Git was not found on this computer');
      expect(text()).toContain('Git was not found in any folder on the search path.');
      const link = container.querySelector('a');
      expect(link?.textContent).toBe('How to install git');
      expect(link?.getAttribute('href')).toBe('https://git-scm.com/downloads');

      button('Open settings')?.click();
      button('Rescan')?.click();
      expect(calls).toEqual(['settings', 'rescan']);
    });

    it('vault is a repository in multiple mode: warns and offers "Switch to single mode"', async () => {
      const { calls } = show(await scanWith({ status: 'rootIsRepo' }));

      expect(container.querySelector('.mgit-state__title')?.textContent).toBe('Your vault itself is a git repository');
      expect(text()).toContain('Switch to Single repository mode or remove the root repository.');

      button('Switch to single mode')?.click();
      expect(calls).toEqual(['single']);
    });

    it('single mode, folder is not a repository: names the folder and offers Open settings', async () => {
      const { calls } = show(await scanWith({ status: 'singleNotRepo', path: 'clients/acme' }));

      expect(container.querySelector('.mgit-state__title')?.textContent).toBe('This folder is not a git repository');
      expect(text()).toContain('"clients/acme"');

      button('Open settings')?.click();
      expect(calls).toEqual(['settings']);
    });

    it('single mode with the vault folder as path says "the vault folder"', async () => {
      show(await scanWith({ status: 'singleNotRepo', path: '' }));

      expect(text()).toContain('"the vault folder"');
    });

    it('no repositories: explains depth and exclusions and offers Rescan', async () => {
      const { calls } = show(await scanWith({ status: 'ok', repos: [] }));

      expect(container.querySelector('.mgit-state__title')?.textContent).toBe('No repositories found in this vault');
      expect(text()).toContain('up to 4 levels below the vault');
      expect(text()).toContain('excluded');

      button('Rescan')?.click();
      expect(calls).toEqual(['rescan']);
    });

    it('replaces the message by the sidebar as soon as repositories appear, and back again when they vanish', async () => {
      const fake = await scanWith({ status: 'ok', repos: [] });
      show(fake);
      expect(container.querySelector('.mgit-state')).not.toBeNull();

      fake.discovery.result = { status: 'ok', repos: [fakeRepo('a')] };
      await fake.store.rescan();
      expect(container.querySelector('.mgit-state')).toBeNull();
      expect(container.querySelector('[role="tablist"]')).not.toBeNull();

      fake.discovery.result = { status: 'rootIsRepo' };
      await fake.store.rescan();
      expect(container.querySelector('.mgit-state__title')?.textContent).toBe('Your vault itself is a git repository');
      expect(container.querySelector('[role="tablist"]')).toBeNull();
    });
  });

  describe('header', () => {
    async function ready(): Promise<FakeStore> {
      const fake = createFakeStore([fakeRepo('clients/acme'), fakeRepo('clients/beta')]);
      fake.status.set('clients/acme', statusOutput('feature/intro', true));
      await fake.store.rescan();
      return fake;
    }

    it('shows the repository chip, a branch chip with the current branch, and the sync row', async () => {
      const fake = await ready();
      show(fake);
      await settle();

      expect(container.querySelector('.mgit-selector .mgit-chip__label')?.textContent).toBe('acme');
      const branchChip = container.querySelector('[aria-label="Current branch"]');
      expect(branchChip?.querySelector('.mgit-chip__label')?.textContent).toBe('feature/intro');
      expect(branchChip?.getAttribute('aria-haspopup')).toBe('dialog');
    });

    it('follows the selection: the branch chip shows the branch of the newly selected repository', async () => {
      const fake = await ready();
      fake.status.set('clients/beta', statusOutput('main'));
      show(fake);
      await settle();

      fake.store.select('clients/beta');
      await settle();

      expect(container.querySelector('[aria-label="Current branch"] .mgit-chip__label')?.textContent).toBe('main');
    });

    it('has Fetch, Pull and Push switched on (the repository has a remote), with refresh and the overflow button next to them', async () => {
      show(await ready());
      await settle();

      const labels = Array.from(container.querySelectorAll('.mgit-sync__group .mgit-icon-button')).map((el) => [
        el.textContent,
        el.getAttribute('aria-disabled'),
      ]);
      expect(labels).toEqual([
        ['Fetch', null],
        ['Pull', null],
        ['Push', null],
      ]);
      expect(container.querySelector('[aria-label="Refresh"]')).not.toBeNull();
      expect(container.querySelector('[aria-label="More actions"]')).not.toBeNull();
    });

    it('runs the action of the button that is clicked for the selected repository', async () => {
      const { fake } = show(await ready());
      await settle();

      for (const button of Array.from(container.querySelectorAll<HTMLButtonElement>('.mgit-sync__group .mgit-icon-button'))) button.click();

      expect(fake.syncCalls).toEqual(['fetch:clients/acme', 'pull:clients/acme', 'push:clients/acme']);
    });

    it('shows the commits that wait to be fetched or pushed next to the branch chip, and nothing when the branch has no upstream', async () => {
      const fake = await ready();
      fake.status.set(
        'clients/acme',
        '# branch.oid 1111111111111111111111111111111111111111\n# branch.head feature/intro\n# branch.upstream origin/feature/intro\n# branch.ab +1 -2\n',
      );
      show(fake);
      await settle();

      const row = container.querySelector('.mgit-header__branch');
      expect(row?.querySelector('[aria-label="Current branch"]')).not.toBeNull();
      expect(Array.from(row?.querySelectorAll('.mgit-counters__count') ?? []).map((el) => el.textContent)).toEqual(['2', '1']);

      fake.store.select('clients/beta');
      await settle();
      expect(row?.querySelector('.mgit-counters')?.classList.contains('mgit-hidden')).toBe(true);
    });

    it('opens the overflow menu with Rescan, Open repository folder and Settings, and each entry does its job', async () => {
      const { calls } = show(await ready());

      container.querySelector<HTMLButtonElement>('[aria-label="More actions"]')?.click();

      const menu = Menu.shown[0];
      expect(menu?.items.map((item) => item.title)).toEqual(['Rescan repositories', 'Open repository folder in system file manager', 'Settings']);
      for (const item of menu?.items ?? []) void item.callback?.();
      expect(calls).toEqual(['rescan', 'folder:clients/acme', 'settings']);
    });
  });

  describe('tabs', () => {
    async function ready(): Promise<FakeStore> {
      const fake = createFakeStore([fakeRepo('a')]);
      await fake.store.rescan();
      return fake;
    }

    const tabs = (): HTMLElement[] => Array.from(container.querySelectorAll<HTMLElement>('[role="tab"]'));
    const visiblePanels = (): string[] =>
      Array.from(container.querySelectorAll<HTMLElement>('[role="tabpanel"]'))
        .filter((panel) => !panel.hidden)
        .map((panel) => panel.getAttribute('aria-labelledby') ?? '');

    it('has a tablist with Changes, Branches, History and Reviews, each connected to its own empty panel', async () => {
      show(await ready());

      expect(container.querySelector('[role="tablist"]')).not.toBeNull();
      expect(tabs().map((tab) => tab.querySelector('.mgit-tab__label')?.textContent)).toEqual(['Changes', 'Branches', 'History', 'Reviews']);
      expect(tabs().map((tab) => tab.querySelector('[data-icon]')?.getAttribute('data-icon'))).toEqual([
        'git-commit-horizontal',
        'git-branch',
        'history',
        'git-pull-request',
      ]);
      for (const tab of tabs()) {
        const panel = container.querySelector(`#${tab.getAttribute('aria-controls') ?? ''}`);
        expect(panel?.getAttribute('role')).toBe('tabpanel');
        expect(panel?.getAttribute('aria-labelledby')).toBe(tab.id);
      }
      expect(container.querySelectorAll('[role="tabpanel"]')).toHaveLength(4);
    });

    it('starts on the first tab and shows only its panel', async () => {
      show(await ready());

      expect(tabs().map((tab) => tab.getAttribute('aria-selected'))).toEqual(['true', 'false', 'false', 'false']);
      expect(tabs().map((tab) => tab.getAttribute('tabindex'))).toEqual(['0', '-1', '-1', '-1']);
      expect(visiblePanels()).toEqual([tabs()[0]?.id]);
    });

    it('opens the tab that was active last time', async () => {
      show(await ready(), 'history');

      expect(tabs().map((tab) => tab.getAttribute('aria-selected'))).toEqual(['false', 'false', 'true', 'false']);
      expect(visiblePanels()).toEqual([tabs()[2]?.id]);
    });

    it('switches panel on click and remembers the tab through the host', async () => {
      const { calls, activeTab } = show(await ready());

      tabs()[3]?.click();

      expect(visiblePanels()).toEqual([tabs()[3]?.id]);
      expect(tabs()[3]?.getAttribute('aria-selected')).toBe('true');
      expect(calls).toEqual(['tab:reviews']);
      expect(activeTab.value).toBe('reviews');
    });

    it('moves between tabs with Left, Right, Home and End, and activates the tab it lands on', async () => {
      const { calls } = show(await ready());
      const key = (name: string): void => {
        (document.activeElement as HTMLElement).dispatchEvent(new KeyboardEvent('keydown', { key: name, bubbles: true, cancelable: true }));
      };

      tabs()[0]?.focus();
      key('ArrowRight');
      expect(document.activeElement).toBe(tabs()[1]);
      key('ArrowLeft');
      key('ArrowLeft');
      expect(document.activeElement).toBe(tabs()[3]);
      key('Home');
      expect(document.activeElement).toBe(tabs()[0]);
      key('End');
      expect(document.activeElement).toBe(tabs()[3]);
      expect(tabs()[3]?.getAttribute('aria-selected')).toBe('true');
      expect(calls).toEqual(['tab:branches', 'tab:changes', 'tab:reviews', 'tab:changes', 'tab:reviews']);
    });

    it('fills the Changes panel and shows the number of changed files as the badge of the Changes tab', async () => {
      const fake = createFakeStore([fakeRepo('a')]);
      fake.status.set('a', `${statusOutput('feature/intro', true)}? new.md\n`);
      await fake.store.rescan();
      show(fake);
      await settle();

      const changesPanel = container.querySelector<HTMLElement>('[role="tabpanel"]');
      expect(changesPanel?.querySelector('.mgit-changes')).not.toBeNull();
      expect(Array.from(changesPanel?.querySelectorAll('.mgit-file__name') ?? []).map((el) => el.textContent)).toEqual(['new.md', 'plan.md']);
      expect(tabs()[0]?.querySelector('.mgit-badge')?.textContent).toBe('2');
      expect(tabs()[0]?.querySelector('.mgit-badge')?.classList.contains('mgit-hidden')).toBe(false);
      expect(tabs()[1]?.querySelector('.mgit-badge')?.classList.contains('mgit-hidden')).toBe(true);
      // The History and Reviews tabs have their own content (the History tab reads nothing until it is shown).
      expect(container.querySelector('.mgit-history')).not.toBeNull();
      expect(container.querySelector('.mgit-reviews')).not.toBeNull();
    });

    it('shows the number of incoming review branches that are not approved as the badge of the Reviews tab, also while another tab is in front', async () => {
      const fake = createFakeStore([fakeRepo('a')]);
      await fake.store.rescan();
      const { fake: changesHost } = show(fake);
      const branch = (name: string, patch: Partial<ReviewBranch> = {}): ReviewBranch => ({
        name,
        ref: `origin/${name}`,
        sha: 'a'.repeat(40),
        direction: 'incoming',
        author: { name: 'Alice Author', email: 'alice.author@example.test' },
        updatedAt: 1_700_000_000,
        commits: 2,
        files: 1,
        status: 'open',
        note: null,
        feedback: null,
        ...patch,
      });
      changesHost.reviewList = {
        status: 'ok',
        main: 'main',
        remote: 'origin',
        me: { name: 'Rob Reviewer', email: 'rob.reviewer@example.test' },
        branches: [branch('one'), branch('two'), branch('done', { status: 'approved' }), branch('mine', { direction: 'outgoing' })],
      };
      await fake.store.refreshSelected();
      await settle();

      const badge = tabs()[3]?.querySelector('.mgit-badge');
      expect(tabs()[0]?.getAttribute('aria-selected')).toBe('true');
      expect(badge?.textContent).toBe('2');
      expect(badge?.classList.contains('mgit-hidden')).toBe(false);
      expect(tabs()[3]?.getAttribute('aria-controls')).toBeTruthy();
    });

    it('fills the History tab with the graph, but reads nothing until the tab is shown, and reads once when it comes to the front again', async () => {
      const fake = await ready();
      const { fake: host } = show(fake);
      host.history.commits = branchyHistory();
      await settle();
      const reads = (): string[] => host.history.calls.filter((call) => call.startsWith('open:'));

      expect(reads()).toEqual([]);
      expect(container.querySelectorAll('.mgit-history-row')).toHaveLength(0);

      tabs()[2]?.click();
      await settle();
      expect(reads()).toEqual(['open:a:all']);
      expect(container.querySelectorAll('.mgit-history-row')).toHaveLength(6);

      tabs()[0]?.click();
      tabs()[2]?.click();
      await settle();
      expect(reads()).toEqual(['open:a:all']);
    });

    it('reads the history at once when the History tab is the one that was open last time', async () => {
      const fake = await ready();
      const { fake: host } = show(fake, 'history');
      host.history.commits = branchyHistory();
      await settle();

      expect(container.querySelectorAll('.mgit-history-row')).toHaveLength(6);
    });

    it('fills the Branches tab, and says "No commits yet, make your first commit" on Branches, History and Reviews in a repository without commits', async () => {
      const fake = createFakeStore([fakeRepo('a')]);
      fake.status.set('a', '# branch.oid (initial)\n# branch.head main\n? first.md\n');
      await fake.store.rescan();
      show(fake);
      await settle();

      const panels = Array.from(container.querySelectorAll<HTMLElement>('[role="tabpanel"]'));
      expect(panels[1]?.querySelector('.mgit-branches')).not.toBeNull();
      expect(panels.slice(1).map((panel) => panel.textContent?.includes('No commits yet, make your first commit.'))).toEqual([true, true, true]);
    });

    it('keeps the choice between a list and folders when the sidebar is rebuilt after a rescan', async () => {
      const fake = createFakeStore([fakeRepo('a')]);
      fake.status.set('a', statusOutput('feature/intro', true));
      await fake.store.rescan();
      show(fake);
      await settle();

      container.querySelector<HTMLButtonElement>('.mgit-changes__toolbar button')?.click();
      expect(container.querySelector('.mgit-folder')).not.toBeNull();

      fake.discovery.result = { status: 'ok', repos: [fakeRepo('a'), fakeRepo('b')] };
      await fake.store.rescan();
      await settle();

      expect(container.querySelector('.mgit-folder')).not.toBeNull();
    });

    it('keeps the active tab when the sidebar is rebuilt after a rescan', async () => {
      const fake = await ready();
      const { activeTab } = show(fake);
      tabs()[1]?.click();
      expect(activeTab.value).toBe('branches');

      await fake.store.rescan();
      fake.discovery.result = { status: 'ok', repos: [fakeRepo('a'), fakeRepo('b')] };
      await fake.store.rescan();

      expect(tabs().map((tab) => tab.getAttribute('aria-selected'))).toEqual(['false', 'true', 'false', 'false']);
    });
  });
});
