// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import type { TabId } from '../../../src/constants';
import type { MergeContextRequest } from '../../../src/core/conflicts/mergeContext';
import { ConflictBanner } from '../../../src/ui/sidebar/ConflictBanner';
import { Sidebar } from '../../../src/ui/sidebar/Sidebar';
import type { SidebarHost } from '../../../src/ui/sidebar/SidebarHost';
import { createFakeChangesHost, type FakeChangesHost } from '../../helpers/fakeHost';
import { createFakeStore, fakeRepo, type FakeStore, statusOutput } from '../../helpers/fakeStore';
import { installObsidianDomHelpers } from '../../stubs/obsidian';

const settle = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));

const conflictLine = (path: string, code = 'UU'): string => `u ${code} N... 100644 100644 100644 100644 aaaa bbbb cccc ${path}\n`;
const conflictStatus = (...paths: string[]): string => statusOutput('main') + paths.map((path) => conflictLine(path)).join('');

describe('ConflictBanner (functional plan 10.1)', () => {
  let container: HTMLElement;
  let fake: FakeStore;
  let host: FakeChangesHost;
  let banner: ConflictBanner | null = null;
  let activeChanges: boolean[];

  beforeEach(async () => {
    installObsidianDomHelpers();
    container = document.createElement('div');
    document.body.appendChild(container);
    fake = createFakeStore([fakeRepo('project')]);
    await fake.store.rescan();
    host = createFakeChangesHost();
    activeChanges = [];
  });

  afterEach(() => {
    banner?.destroy();
    banner = null;
    container.remove();
  });

  /** Reads the status (with the given conflicts), announces the merge, and shows the banner. */
  async function show(paths: string[], request: MergeContextRequest | null = { context: 'merge', theirsLabel: 'feature/intro' }): Promise<ConflictBanner> {
    fake.status.set('project', conflictStatus(...paths));
    await fake.store.refreshStatus('project');
    if (request) fake.store.setMergeContext('project', request);
    banner = new ConflictBanner(container, { store: fake.store, conflicts: host.members.conflicts }, { onActiveChange: (active) => activeChanges.push(active) });
    await settle();
    return banner;
  }

  const text = (selector: string): string | undefined => container.querySelector(selector)?.textContent ?? undefined;
  const rows = (): HTMLElement[] => Array.from(container.querySelectorAll<HTMLElement>('.mgit-conflict-file'));
  const unresolvedRows = (): HTMLElement[] => rows().filter((row) => !row.classList.contains('mgit-conflict-file--resolved'));
  const button = (label: string, parent: ParentNode = container): HTMLButtonElement => {
    const found = Array.from(parent.querySelectorAll('button')).find((el) => el.textContent === label);
    if (!found) throw new Error(`No button "${label}"`);
    return found;
  };
  const available = (el: HTMLElement): boolean => el.getAttribute('aria-disabled') !== 'true';

  it('says what is happening and how many files need a decision: "Merging feature/intro into main. 3 files need your decision."', async () => {
    await show(['a.md', 'b.md', 'c.md']);

    expect(text('.mgit-conflict-banner__title')).toBe('Merging feature/intro into main.');
    expect(text('.mgit-conflict-banner__summary')).toBe('3 files need your decision.');
    expect(text('.mgit-conflict-banner__progress-text')).toBe('0 of 3 files resolved');
    expect(container.querySelector('.mgit-conflict-banner')?.hasAttribute('hidden')).toBe(false);
    expect(activeChanges).toEqual([true]);
  });

  it('words a pull and a restore of parked changes as the functional plan says', async () => {
    await show(['a.md'], { context: 'pull', theirsLabel: 'origin/main' });
    expect(text('.mgit-conflict-banner__title')).toBe('Bringing in the latest changes from origin/main.');
    expect(text('.mgit-conflict-banner__summary')).toBe('1 file needs your decision.');
    banner?.destroy();

    fake.store.setParkedRestore('project', { branch: 'feature/intro', sha: 'abc', files: ['a.md'] });
    banner = new ConflictBanner(container, { store: fake.store, conflicts: host.members.conflicts }, { onActiveChange: () => undefined });
    expect(text('.mgit-conflict-banner__title')).toBe('Restoring your parked changes on feature/intro.');
    expect(button('Finish restoring')).toBeTruthy();
    expect(button('Cancel restoring')).toBeTruthy();
    expect(container.querySelector('.mgit-conflict-banner__message')?.hasAttribute('hidden')).toBe(true);
  });

  it('F13: something that was started outside Multi Git (where "mine" and "theirs" can swap) lists its files with a note, and offers no choice, Finish or Cancel', async () => {
    await show(['notes/a.md', 'b.md'], { context: 'otherOperation' });

    expect(text('.mgit-conflict-banner__title')).toBe('Git is busy with something that was started outside Multi Git.');
    expect(text('.mgit-conflict-banner__summary')).toBe(
      '2 files have a conflict. Finish or cancel it where you started it (for example in a terminal). Multi Git does not settle it, because it could keep the wrong version.',
    );
    expect(rows()).toHaveLength(2);
    expect(text('.mgit-conflict-file__note')).toBe('This file has a conflict.');
    // No way to choose a version, to open the resolver, to finish or to cancel.
    expect(container.querySelectorAll('.mgit-conflict-file button')).toHaveLength(0);
    expect(container.querySelector<HTMLElement>('.mgit-conflict-banner__actions')?.hidden).toBe(true);
    expect(container.querySelector<HTMLElement>('.mgit-conflict-banner__progress-text')?.hidden).toBe(true);
    expect(container.querySelector<HTMLElement>('.mgit-conflict-banner__message')?.hidden).toBe(true);
  });

  it('lists the files with "Keep mine", "Use theirs" and "Decide per section", and tooltips that spell the sides out', async () => {
    await show(['notes/a.md', 'b.md']);

    expect(unresolvedRows()).toHaveLength(2);
    const first = unresolvedRows()[0] as HTMLElement;
    expect(first.querySelector('.mgit-conflict-file__open')?.textContent).toContain('a.md');
    expect(first.querySelector('.mgit-conflict-file__note')?.textContent).toBe('Both versions changed this file.');
    expect(Array.from(first.querySelectorAll('.mgit-conflict-file__actions button')).map((el) => el.textContent)).toEqual(['Keep mine', 'Use theirs', 'Decide per section']);
    expect(button('Keep mine', first).getAttribute('title')).toBe('Keep mine = the version on main (your current branch)');
    expect(button('Use theirs', first).getAttribute('title')).toBe('Use theirs = the version from feature/intro');
  });

  it('settles a file with one click, and opens the resolver for the third button and for the file name', async () => {
    await show(['notes/a.md', 'b.md']);
    const first = unresolvedRows()[0] as HTMLElement;

    button('Keep mine', first).click();
    await settle();
    button('Use theirs', first).click();
    await settle();
    button('Decide per section', first).click();
    (first.querySelector('.mgit-conflict-file__open') as HTMLElement).click();

    expect(host.conflictCalls).toEqual(['keepMine:project:notes/a.md', 'useTheirs:project:notes/a.md', 'open:project:notes/a.md', 'open:project:notes/a.md']);
  });

  it('shows the progress "1 of 3 files resolved", with the resolved file marked and the open ones first', async () => {
    await show(['a.md', 'b.md', 'c.md']);

    fake.status.set('project', conflictStatus('b.md', 'c.md'));
    await fake.store.refreshStatus('project');

    expect(text('.mgit-conflict-banner__progress-text')).toBe('1 of 3 files resolved');
    expect(text('.mgit-conflict-banner__summary')).toBe('2 files need your decision.');
    expect(rows()).toHaveLength(3);
    expect(rows().map((row) => row.classList.contains('mgit-conflict-file--resolved'))).toEqual([false, false, true]);
    expect(rows()[2]?.textContent).toContain('Resolved');
    expect(rows()[2]?.querySelectorAll('button')).toHaveLength(0);
    expect((container.querySelector('.mgit-conflict-banner__bar-fill') as HTMLElement).style.getPropertyValue('--mgit-progress')).toBe('33%');
  });

  it('words a file that was deleted on one side with the names of the sides, and says "Compare versions" for files that are chosen as a whole', async () => {
    host.conflictFiles = [
      { path: 'gone.md', code: 'DU', kind: 'deletedByUs', keeper: 'theirs' },
      { path: 'image.png', code: 'UU', kind: 'binary', keeper: null },
    ];
    await show(['gone.md', 'image.png']);

    const [gone, image] = unresolvedRows();
    expect(gone?.querySelector('.mgit-conflict-file__note')?.textContent).toBe('Deleted in main, but changed in feature/intro.');
    expect(button('Keep mine', gone as HTMLElement).getAttribute('title')).toContain('That version has no such file, so choosing it deletes the file.');
    expect(button('Use theirs', gone as HTMLElement).getAttribute('title')).toBe('Use theirs = the version from feature/intro');
    expect(button('Compare versions', gone as HTMLElement)).toBeTruthy();
    expect(image?.querySelector('.mgit-conflict-file__note')?.textContent).toBe('This file is not text, so you choose one whole version.');
  });

  it('switches Finish on only when every file is decided, and says why it is off', async () => {
    await show(['a.md', 'b.md']);
    expect(available(button('Finish merge'))).toBe(false);
    expect(button('Finish merge').getAttribute('title')).toBe('Decide every file first');
    button('Finish merge').click();
    await settle();
    expect(host.conflictCalls).toEqual([]);

    // Every file is decided, and git still has the merge waiting (the fake status cannot say so itself).
    fake.status.set('project', statusOutput('main'));
    await fake.store.refreshStatus('project');
    const state = fake.store.getState('project');
    if (state?.status) state.status.mergeInProgress = true;
    fake.store.setMergeContext('project', { context: 'merge', theirsLabel: 'feature/intro' });

    expect(text('.mgit-conflict-banner__summary')).toBe('Every file is decided. Finish the merge to save the result.');
    expect(available(button('Finish merge'))).toBe(true);
  });

  it('finishes with the prefilled message, which the user can change, and cancels on request', async () => {
    await show(['a.md']);
    fake.status.set('project', statusOutput('main'));
    await fake.store.refreshStatus('project');
    const state = fake.store.getState('project');
    if (state?.status) state.status.mergeInProgress = true;
    fake.store.setMergeContext('project', { context: 'merge', theirsLabel: 'feature/intro' });
    await settle();

    const input = container.querySelector<HTMLTextAreaElement>('.mgit-conflict-banner__message-input') as HTMLTextAreaElement;
    expect(container.querySelector('.mgit-conflict-banner__message')?.hasAttribute('hidden')).toBe(false);
    expect(input.value).toBe("Merge branch 'feature/intro'");
    input.value = 'My own description';
    input.dispatchEvent(new Event('input', { bubbles: true }));
    button('Finish merge').click();
    await settle();
    button('Cancel merge').click();
    await settle();

    expect(host.conflictCalls).toEqual(['finish:project:My own description', 'cancel:project']);
  });

  it('is gone when nothing waits any more, and tells the sidebar', async () => {
    await show(['a.md']);

    fake.status.set('project', statusOutput('main'));
    await fake.store.refreshStatus('project');

    expect(container.querySelector('.mgit-conflict-banner')?.hasAttribute('hidden')).toBe(true);
    expect(activeChanges).toEqual([true, false]);
  });

  it('a squash merge has no MERGE_HEAD, yet it shows the commit message, and the banner stays after every file is decided', async () => {
    await show(['a.md'], { context: 'merge', theirsLabel: 'feature/intro', squash: { message: 'Squashed feature' } });

    expect(fake.store.getState('project')?.mergeInProgress).toBe(false);
    expect(container.querySelector('.mgit-conflict-banner__message')?.hasAttribute('hidden')).toBe(false);
    expect(text('.mgit-conflict-banner__title')).toBe('Merging feature/intro into main.');

    // The last file is settled: no conflict is left, no MERGE_HEAD exists, and still the merge waits for its commit.
    fake.status.set('project', statusOutput('main'));
    await fake.store.refreshStatus('project');
    await settle();

    expect(banner?.isActive).toBe(true);
    expect(text('.mgit-conflict-banner__summary')).toBe('Every file is decided. Finish the merge to save the result.');
    expect(available(button('Finish merge'))).toBe(true);
  });

  it('follows the selected repository: no banner for a repository without a merge', async () => {
    await show(['a.md']);
    expect(banner?.isActive).toBe(true);

    fake.store.clearMergeState('project');
    fake.status.set('project', statusOutput('main'));
    await fake.store.refreshStatus('project');

    expect(banner?.isActive).toBe(false);
  });
});

describe('Sidebar with a merge that waits (functional plan 10.1: the banner replaces the tab content, tabs stay reachable)', () => {
  let container: HTMLElement;
  let fake: FakeStore;
  let sidebar: Sidebar | null = null;
  let tab: { value: TabId };
  let changesHost: FakeChangesHost;

  beforeEach(async () => {
    installObsidianDomHelpers();
    container = document.createElement('div');
    document.body.appendChild(container);
    fake = createFakeStore([fakeRepo('project')]);
    await fake.store.rescan();
    changesHost = createFakeChangesHost();
    tab = { value: 'changes' };
  });

  afterEach(() => {
    sidebar?.destroy();
    sidebar = null;
    container.remove();
  });

  async function mount(active: TabId = 'changes'): Promise<void> {
    tab.value = active;
    fake.status.set('project', conflictStatus('a.md', 'b.md'));
    await fake.store.refreshStatus('project');
    fake.store.setMergeContext('project', { context: 'merge', theirsLabel: 'feature/intro' });
    const host: SidebarHost = {
      store: fake.store,
      getActiveTab: () => tab.value,
      setActiveTab: (next) => {
        tab.value = next;
      },
      getScanSettings: () => ({ maxDepth: 4 }),
      rescan: () => undefined,
      openSettings: () => undefined,
      openRepoFolder: () => undefined,
      switchToSingleMode: () => undefined,
      ...changesHost.members,
    };
    sidebar = new Sidebar(container, host);
    await settle();
  }

  const changesPanel = (): HTMLElement | null => container.querySelector('.mgit-changes');
  const banner = (): HTMLElement | null => container.querySelector('.mgit-conflict-banner');
  const strip = (): HTMLElement | null => container.querySelector('.mgit-conflict-strip');
  const tabButton = (label: string): HTMLButtonElement | undefined => Array.from(container.querySelectorAll<HTMLButtonElement>('.mgit-tab')).find((el) => el.title === label);

  it('shows the banner instead of the lists of the Changes tab', async () => {
    await mount();

    expect(banner()?.hasAttribute('hidden')).toBe(false);
    expect(changesPanel()?.hasAttribute('hidden')).toBe(true);
    expect(container.querySelector('.mgit-conflict-banner__title')?.textContent).toBe('Merging feature/intro into main.');
    expect(strip()?.hasAttribute('hidden')).toBe(true);
  });

  it('keeps the tabs reachable and reminds the user on the other tabs, with a way back to the banner', async () => {
    await mount('branches');

    // A merge that waits brings the Changes tab to the front.
    expect(tab.value).toBe('changes');
    tabButton('Branches')?.click();
    expect(tab.value).toBe('branches');
    expect(strip()?.hasAttribute('hidden')).toBe(false);
    expect(strip()?.textContent).toContain('Merging feature/intro into main. 2 files need your decision.');

    (strip()?.querySelector('button') as HTMLButtonElement).click();
    expect(tab.value).toBe('changes');
    expect(strip()?.hasAttribute('hidden')).toBe(true);
  });

  it('shows the Changes tab again once the merge is done', async () => {
    await mount();

    fake.status.set('project', statusOutput('main'));
    await fake.store.refreshStatus('project');

    expect(banner()?.hasAttribute('hidden')).toBe(true);
    expect(changesPanel()?.hasAttribute('hidden')).toBe(false);
  });
});
