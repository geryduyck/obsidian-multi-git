// @vitest-environment jsdom
/**
 * Acceptance criteria of functional plan 10.4 (conflict resolution), driven through the real sidebar banner, the real
 * resolver view and the real services on real repositories (two clones and a shared copy). Only Obsidian itself is faked.
 */
import type { WorkspaceLeaf } from 'obsidian';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { ConflictActions } from '../../../src/ui/integration/ConflictActions';
import type { ConfirmOptions } from '../../../src/ui/modals/ConfirmModal';
import { Sidebar } from '../../../src/ui/sidebar/Sidebar';
import type { SidebarHost } from '../../../src/ui/sidebar/SidebarHost';
import { ConflictResolverView } from '../../../src/ui/views/ConflictResolverView';
import { commit, read } from '../../helpers/branchHelpers';
import { createFakeChangesHost } from '../../helpers/fakeHost';
import { createSyncFixture, type SyncFixture } from '../../helpers/syncFixture';
import { createStubApp, installObsidianDomHelpers, type ItemView as StubItemView, Notice, WorkspaceLeaf as StubLeaf } from '../../stubs/obsidian';

const ID = 'project';
const MARKERS = /^(<{7}|={7}|>{7}|\|{7})/m;

/** Waits until `condition` is true: the services answer after git has finished. */
async function waitFor(condition: () => boolean, what: string): Promise<void> {
  const deadline = Date.now() + 15_000;
  while (!condition()) {
    if (Date.now() > deadline) throw new Error(`Timed out waiting for ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

const BASE_LINES = Array.from({ length: 20 }, (_, i) => `line ${i + 1}`);
const withChanges = (prefix: string, ...numbers: number[]): string =>
  `${BASE_LINES.map((line, i) => (numbers.includes(i + 1) ? `${prefix} ${line}` : line)).join('\n')}\n`;

describe('Conflict resolution acceptance (functional plan 10.4)', () => {
  let container: HTMLElement;
  let sidebar: Sidebar | null = null;
  let resolver: ConflictResolverView | null = null;
  let confirmations: ConfirmOptions[];

  beforeEach(() => {
    installObsidianDomHelpers();
    Notice.reset();
    document.body.empty();
    container = document.createElement('div');
    document.body.appendChild(container);
    confirmations = [];
  });

  afterEach(async () => {
    sidebar?.destroy();
    sidebar = null;
    await resolver?.onClose();
    resolver = null;
  });

  /** The colleague and I changed the same lines of `notes.md`; my pull stopped on the conflict, and the sidebar shows it. */
  async function pullThatConflicts(sections: 1 | 3): Promise<{ f: SyncFixture; before: string }> {
    const f = await createSyncFixture();
    f.colleaguePush('notes.md', sections === 3 ? `${BASE_LINES.join('\n')}\n` : 'one\ntwo\nthree\n');
    await f.sync.pull(ID);
    commit(f, 'notes.md', sections === 3 ? withChanges('mine', 2, 10, 18) : 'one\nMY two\nthree\n', 'My change');
    f.colleaguePush('notes.md', sections === 3 ? withChanges('their', 2, 10, 18) : 'one\nTHEIR two\nthree\n', 'Their change');
    const before = f.git('rev-parse', 'HEAD');

    const actions = new ConflictActions({
      store: f.store,
      conflicts: f.conflicts,
      notify: (message) => {
        new Notice(message);
      },
      confirm: (options) => {
        confirmations.push(options);
        return Promise.resolve({ confirmed: true, remember: false });
      },
      openResolver: () => undefined,
    });
    const host: SidebarHost = {
      store: f.store,
      getActiveTab: () => 'changes',
      setActiveTab: () => undefined,
      getScanSettings: () => ({ maxDepth: 4 }),
      rescan: () => undefined,
      openSettings: () => undefined,
      openRepoFolder: () => undefined,
      switchToSingleMode: () => undefined,
      ...createFakeChangesHost().members,
      conflicts: actions,
    };
    sidebar = new Sidebar(container, host);

    const outcome = await f.pullFlow.run(ID, { guard: () => Promise.resolve('cancel'), commitFirst: () => Promise.resolve(false) });
    expect(outcome.status).toBe('conflict');
    await waitFor(() => bannerVisible(), 'the banner');
    return { f, before };
  }

  const banner = (): HTMLElement | null => container.querySelector('.mgit-conflict-banner');
  const bannerVisible = (): boolean => banner() !== null && !banner()?.hasAttribute('hidden');
  const bannerText = (selector: string): string => container.querySelector(selector)?.textContent ?? '';
  const bannerButton = (label: string): HTMLButtonElement => {
    const found = Array.from(banner()?.querySelectorAll('button') ?? []).find((el) => el.textContent === label);
    if (!found) throw new Error(`No button "${label}" in the banner`);
    return found;
  };
  const available = (el: HTMLElement): boolean => el.getAttribute('aria-disabled') !== 'true';

  it('FP 10.4 (1): two clones changed the same line, the second pulls: the banner appears, no raw markers are needed, and "Use theirs" + "Finish merge" gives a merge commit with the remote line', async () => {
    const { f, before } = await pullThatConflicts(1);

    // The banner says what is happening, in plain words, and the user never sees a conflict marker.
    expect(bannerText('.mgit-conflict-banner__title')).toBe('Bringing in the latest changes from origin/main.');
    expect(bannerText('.mgit-conflict-banner__summary')).toBe('1 file needs your decision.');
    expect(bannerText('.mgit-conflict-banner__progress-text')).toBe('0 of 1 file resolved');
    expect(container.textContent).not.toMatch(/<{7}|>{7}/);
    expect(container.querySelector('.mgit-changes')?.hasAttribute('hidden')).toBe(true);
    expect(available(bannerButton('Finish merge'))).toBe(false);

    bannerButton('Use theirs').click();
    await waitFor(() => bannerText('.mgit-conflict-banner__progress-text') === '1 of 1 file resolved', 'the file to be resolved');
    await waitFor(() => available(bannerButton('Finish merge')), 'the Finish button to be ready');
    bannerButton('Finish merge').click();
    await waitFor(() => !bannerVisible(), 'the merge to be finished');

    const parents = f.git('rev-list', '--parents', '-n', '1', 'HEAD').split(' ').slice(1);
    expect(parents).toEqual([before, f.remoteBranch('main')]);
    expect(read(f, 'notes.md')).toBe('one\nTHEIR two\nthree\n');
    expect(f.git('status', '--porcelain')).toBe('');
    expect(container.querySelector('.mgit-changes')?.hasAttribute('hidden')).toBe(false);
    await waitFor(() => Notice.shown.some((message) => /^The merge is finished \(/.test(message)), 'the notice that the merge is finished');
  });

  it('FP 10.4 (2): a resolver with three sections, each decided and saved: the file has no conflict markers, is staged, and the banner updates', async () => {
    const { f } = await pullThatConflicts(3);
    expect(bannerText('.mgit-conflict-banner__title')).toBe('Bringing in the latest changes from origin/main.');

    resolver = new ConflictResolverView(new StubLeaf(createStubApp()) as unknown as WorkspaceLeaf, {
      store: f.store,
      conflicts: f.conflicts,
      notify: (message) => {
        new Notice(message);
      },
      openFile: () => undefined,
    });
    await resolver.onOpen();
    await resolver.setState({ repoId: ID, path: 'notes.md' }, { history: false });
    const { contentEl } = resolver as unknown as StubItemView;
    const cards = Array.from(contentEl.querySelectorAll<HTMLElement>('.mgit-conflict-card'));
    expect(cards).toHaveLength(3);
    const press = (card: HTMLElement | undefined, label: string): void => {
      Array.from(card?.querySelectorAll('button') ?? [])
        .find((el) => el.textContent === label)
        ?.click();
    };
    const save = Array.from(contentEl.querySelectorAll('button')).find((el) => el.textContent === 'Save and mark resolved') as HTMLButtonElement;

    press(cards[0], 'Keep mine');
    press(cards[1], 'Use theirs');
    expect(available(save)).toBe(false);
    press(cards[2], 'Keep both');
    expect(contentEl.querySelector('.mgit-resolver__progress')?.textContent).toBe('3 of 3 sections decided');
    expect(available(save)).toBe(true);
    save.click();
    await waitFor(() => contentEl.querySelector('.mgit-resolver__done') !== null && Notice.shown.includes('notes.md is resolved.'), 'the file to be saved');
    await waitFor(() => bannerText('.mgit-conflict-banner__progress-text') === '1 of 1 file resolved', 'the banner to update');

    const text = read(f, 'notes.md') ?? '';
    expect(text).not.toMatch(MARKERS);
    expect(text).toBe(
      BASE_LINES.map((line, i) => (i === 1 ? `mine ${line}` : i === 9 ? `their ${line}` : i === 17 ? `mine ${line}\ntheir ${line}` : line)).join('\n') + '\n',
    );
    expect(f.git('diff', '--name-only', '--diff-filter=U')).toBe('');
    expect(f.git('diff', '--cached', '--name-only')).toBe('notes.md');
    expect(f.store.getState(ID)?.status?.conflicted).toEqual([]);
    expect(bannerText('.mgit-conflict-banner__summary')).toBe('Every file is decided. Finish the merge to save the result.');
    await waitFor(() => available(bannerButton('Finish merge')), 'the Finish button to be ready');
    expect(contentEl.querySelector('.mgit-resolver__done')?.textContent).toContain('This file is resolved.');
  });

  it('FP 10.4 (3): "Cancel merge" with a confirmation returns the repository to its pre-merge state', async () => {
    const { f, before } = await pullThatConflicts(1);
    expect(f.git('rev-parse', '-q', '--verify', 'MERGE_HEAD')).toHaveLength(40);

    bannerButton('Cancel merge').click();
    await waitFor(() => !bannerVisible(), 'the merge to be cancelled');

    expect(confirmations).toHaveLength(1);
    expect(confirmations[0]).toMatchObject({ title: 'Cancel the merge?', destructive: true, items: ['notes.md'] });
    expect(confirmations[0]?.message).toContain('Undo the merge and return to how things were before.');
    expect(f.git('rev-parse', 'HEAD')).toBe(before);
    expect(read(f, 'notes.md')).toBe('one\nMY two\nthree\n');
    expect(f.git('status', '--porcelain')).toBe('');
    expect(() => f.git('rev-parse', '-q', '--verify', 'MERGE_HEAD')).toThrow();
    await waitFor(() => Notice.shown.includes('The merge was cancelled. Everything is back as it was before.'), 'the notice that the merge was cancelled');
  });
});
