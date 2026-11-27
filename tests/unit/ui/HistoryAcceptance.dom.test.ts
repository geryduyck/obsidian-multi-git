// @vitest-environment jsdom
/**
 * Acceptance criteria of functional plan 12 (History tab), driven through the real panel, the real graph service and real git on a
 * repository with branches, merges, an octopus merge, tags, a remote branch and review notes. Only Obsidian itself is faked.
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { GraphService } from '../../../src/core/services/GraphService';
import { HistoryPanel } from '../../../src/ui/sidebar/HistoryPanel';
import type { HistoryApi } from '../../../src/ui/sidebar/SidebarHost';
import { type ChangesFixture, createChangesFixture } from '../../helpers/changesFixture';
import { createFakeChangesHost, type FakeChangesHost } from '../../helpers/fakeHost';
import { FakeIntersectionObserver } from '../../helpers/fakeIntersectionObserver';
import { createSandbox } from '../../helpers/gitFixtures';
import { addCommit, buildBranchyHistory } from '../../helpers/graphFixture';
import { installObsidianDomHelpers, Menu } from '../../stubs/obsidian';

/** Waits until `condition` is true: git answers after a few milliseconds. */
async function waitFor(condition: () => boolean, what: string): Promise<void> {
  const deadline = Date.now() + 8_000;
  while (!condition()) {
    if (Date.now() > deadline) throw new Error(`Timed out waiting for ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

/** The branchy history, plus a review note on feature/b: 17 commits. Building it takes a few seconds, so the read-only tests share one. */
async function buildRepository(): Promise<ChangesFixture> {
  const f = await createChangesFixture({ sandbox: createSandbox('mgit-history-', { persistent: true }) });
  buildBranchyHistory(f);
  f.git('switch', 'feature/b');
  f.git('commit', '--allow-empty', '-m', 'Changes requested', '-m', 'Please fix the title', '-m', 'Multi-Git-Review: changes-requested\nMulti-Git-Reviewer: Rob Reviewer <rob.reviewer@example.test>');
  f.git('switch', 'main');
  await f.store.refreshSelected();
  return f;
}

describe('History acceptance (functional plan 12)', () => {
  let container: HTMLElement;
  let panel: HistoryPanel | null = null;
  let shared: ChangesFixture;
  const own: ChangesFixture[] = [];

  beforeAll(async () => {
    shared = await buildRepository();
  });

  afterAll(() => {
    shared.sandbox.cleanup();
    for (const f of own) f.sandbox.cleanup();
  });

  beforeEach(() => {
    installObsidianDomHelpers();
    Menu.reset();
    FakeIntersectionObserver.instances = [];
    (globalThis as { IntersectionObserver?: unknown }).IntersectionObserver = FakeIntersectionObserver;
    container = document.createElement('div');
    document.body.appendChild(container);
  });

  afterEach(() => {
    panel?.destroy();
    panel = null;
    container.remove();
    delete (globalThis as { IntersectionObserver?: unknown }).IntersectionObserver;
  });

  /** The panel on top of the real services. A test that changes the repository asks for a repository of its own (`own: true`). */
  async function setup(options: { pageSize?: number; own?: boolean } = {}) {
    const pageSize = options.pageSize ?? 200;
    let f = shared;
    if (options.own) {
      f = await buildRepository();
      own.push(f);
    }

    const graph = new GraphService(f.store);
    const host: FakeChangesHost = createFakeChangesHost();
    const history: HistoryApi = {
      open: (repoId, scope) => graph.open(repoId, { scope: scope.scope, pageSize, main: f.store.getState(repoId)?.defaultBranch ?? null }),
      details: (repoId, sha) => graph.details(repoId, sha),
      files: (repoId, commit) => graph.files(repoId, commit),
    };
    panel = new HistoryPanel(container, {
      store: f.store,
      ...host.members,
      history,
      colours: { colourOf: (id, branch) => f.colours.colourOf(id, branch), colourOfRemote: (id, ref) => f.colours.colourOfRemote(id, ref) },
    });
    await waitFor(() => container.querySelector('.mgit-history-row') !== null, 'the first rows');
    return { f, host, graph };
  }

  const rows = (): HTMLElement[] => Array.from(container.querySelectorAll<HTMLElement>('.mgit-history-row'));
  const subjects = (): string[] => rows().map((row) => row.querySelector('.mgit-history-row__subject')?.textContent ?? row.querySelector('.mgit-history-row__review')?.textContent ?? '');
  const rowFor = (subject: string): HTMLElement => rows().find((row) => row.querySelector('.mgit-history-row__subject')?.textContent === subject) as HTMLElement;
  const details = (): HTMLElement => container.querySelector<HTMLElement>('.mgit-commit-details') as HTMLElement;
  const chips = (row: HTMLElement): string[] => Array.from(row.querySelectorAll('.mgit-ref')).map((chip) => chip.textContent ?? '');

  describe('the graph', () => {
    it('lists the commits of all branches, newest first and never before the commits they build on, each with its own graph cell', async () => {
      const { f } = await setup();

      const expected = f.git('log', '--all', '--topo-order', '--format=%H').split('\n');
      expect(rows().map((row) => row.getAttribute('data-sha'))).toEqual(expected);
      expect(rows()).toHaveLength(17);
      for (const row of rows()) expect(row.querySelectorAll('svg.mgit-graph')).toHaveLength(1);
      expect(rows()[0]?.querySelector('.mgit-history-row__date')?.textContent).toMatch(/ago|now|second/);
    });

    it('draws the merges: a bent line into the lane of the merged branch, and three lines out of the octopus merge', async () => {
      await setup();

      const octopus = rowFor('Octopus merge');
      expect(octopus.querySelectorAll('path.mgit-graph__edge--out')).toHaveLength(3);
      const merge = rowFor('Merge feature/a');
      expect(merge.querySelectorAll('path.mgit-graph__edge--out')).toHaveLength(2);
      expect(Math.max(...rows().map((row) => row.querySelectorAll('.mgit-graph__edge').length))).toBeGreaterThanOrEqual(4);
    });

    it('colours the lanes with the colour of the branch, and keeps main neutral', async () => {
      const { f } = await setup();
      const colour = f.colours.colourOf(f.repo.id, 'feature/a');
      expect(colour).not.toBeNull();

      const featureNode = rowFor('a-2').querySelector<SVGElement>('circle');
      expect(featureNode?.style.getPropertyValue('--mgit-branch-colour')).toBe(colour);
      expect(rowFor('main-4').querySelector<SVGElement>('circle')?.style.getPropertyValue('--mgit-branch-colour')).toBe('');
    });
  });

  describe('ref chips', () => {
    it('shows the branch you are on with the HEAD marker, the remote branch muted, local branches in their colour and the tags', async () => {
      const { f } = await setup();

      const top = rowFor('Octopus merge');
      expect(chips(top)).toEqual(['main', 'origin/main', 'v2']);
      expect(top.querySelector('.mgit-ref--head')?.textContent).toBe('main');
      expect(top.querySelector('.mgit-ref--remote')?.textContent).toBe('origin/main');
      expect(top.querySelector('.mgit-ref--tag [data-icon="tag"]')).not.toBeNull();
      expect(chips(rowFor('Merge feature/a'))).toEqual(['v1']);
      const feature = rowFor('a-2').querySelector<HTMLElement>('.mgit-ref--local');
      expect(feature?.textContent).toBe('feature/a');
      expect(feature?.style.getPropertyValue('--mgit-branch-colour')).toBe(f.colours.colourOf(f.repo.id, 'feature/a'));
    });
  });

  describe('paging', () => {
    it('reads pages of the configured size when the end of the list comes into view, without a duplicate or a gap', async () => {
      await setup({ pageSize: 5 });
      expect(rows()).toHaveLength(5);

      for (let page = 0; page < 5; page++) {
        const before = rows().length;
        FakeIntersectionObserver.instances[0]?.report();
        await waitFor(() => (container.querySelector('.mgit-history__list')?.getAttribute('style') ?? '').includes(`--mgit-history-rows: ${Math.min(17, before + 5)}`), 'the next page');
      }

      expect(container.querySelector('.mgit-history__footer')?.textContent).toBe('That is the start of the history.');
      expect(container.querySelector('.mgit-history__list')?.getAttribute('style')).toContain('--mgit-history-rows: 17');
      const shas = rows().map((row) => row.getAttribute('data-sha'));
      expect(new Set(shas).size).toBe(shas.length);
    });
  });

  describe('the filter', () => {
    it('shows only the commits that lead to the current branch for "Current branch only", and everything again for "All branches"', async () => {
      const { f } = await setup();
      const select = container.querySelector<HTMLSelectElement>('select.mgit-history__filter') as HTMLSelectElement;

      select.value = 'current';
      select.dispatchEvent(new Event('change'));
      await waitFor(() => rows().length === 11, 'the current branch');

      expect(rows().map((row) => row.getAttribute('data-sha'))).toEqual(f.git('log', '--topo-order', '--format=%H', 'HEAD').split('\n'));
      expect(subjects()).not.toContain('orphan-root');
      expect(subjects()).not.toContain('b-1');

      select.value = 'all';
      select.dispatchEvent(new Event('change'));
      await waitFor(() => rows().length === 17, 'all branches');
    });
  });

  describe('the details of a commit', () => {
    it('shows the full message, author, date, hash and the changed files; a file opens a diff of that commit against its parent', async () => {
      const { f, host } = await setup({ own: true });
      f.git('commit', '--allow-empty', '-m', 'Tidy up', '-m', 'A longer explanation\nover two lines.');
      f.write('notes/é plan.md', 'plan\n');
      f.git('add', '-A');
      f.git('commit', '-m', 'Add the plan', '-m', 'With "quotes" and 100% care.');
      const sha = f.git('rev-parse', 'HEAD');
      await f.store.refreshStatus(f.repo.id);
      await f.store.refreshBranches(f.repo.id);
      await waitFor(() => rowFor('Add the plan') !== undefined, 'the new commit');

      rowFor('Add the plan').click();
      await waitFor(() => details().querySelector('.mgit-file') !== null, 'the changed files');

      expect(details().querySelector('.mgit-commit-details__subject')?.textContent).toBe('Add the plan');
      expect(details().querySelector('.mgit-commit-details__body')?.textContent).toBe('With "quotes" and 100% care.');
      expect(details().textContent).toContain('Test Person <test.person@example.test>');
      expect(details().querySelector('.mgit-commit-details__hash')?.textContent).toBe(sha);
      expect(details().querySelector('.mgit-commit-details__heading')?.textContent).toBe('1 file changed');
      expect(details().querySelector('.mgit-file__name')?.textContent).toBe('é plan.md');

      details().querySelector<HTMLButtonElement>('.mgit-file__main')?.click();
      expect(host.diffs).toHaveLength(1);
      expect(host.diffs[0]).toMatchObject({
        repoId: f.repo.id,
        path: 'notes/é plan.md',
        left: { kind: 'empty' },
        right: { kind: 'revision', rev: sha },
      });

      // The diff service reads exactly that comparison from git.
      const content = await f.diff.load({ ...(host.diffs[0] as NonNullable<(typeof host.diffs)[0]>) });
      expect(content).toEqual({ left: '', right: 'plan\n', binary: false });
    });

    it('compares the files of a merge with its first parent, and shows the review note with what the reviewer wrote', async () => {
      const { host } = await setup();

      rowFor('Octopus merge').click();
      await waitFor(() => details().querySelector('.mgit-commit-details__heading') !== null, 'the files');
      expect(details().textContent).toContain('This is a merge. The files are compared with its first parent.');
      expect(Array.from(details().querySelectorAll('.mgit-file__name')).map((el) => el.textContent).sort()).toEqual(['o-1.md', 'o-2.md']);

      const note = rows().find((row) => row.querySelector('.mgit-history-row__review') !== null) as HTMLElement;
      note.click();
      await waitFor(() => details().querySelector('.mgit-commit-details__body') !== null, 'the note');
      expect(details().querySelector('.mgit-commit-details__subject')?.textContent).toBe('Review: changes requested');
      expect(details().querySelector('.mgit-commit-details__review')?.textContent).toBe('Review: changes requested, by Rob Reviewer');
      expect(details().querySelector('.mgit-commit-details__body')?.textContent).toBe('Please fix the title');
      expect(host.diffs).toEqual([]);
    });

    it('opens with Enter and closes with Escape', async () => {
      await setup();
      const row = rowFor('main-4');
      row.focus();

      row.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
      expect(details().hidden).toBe(false);
      row.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));

      expect(details().hidden).toBe(true);
    });
  });

  describe('the context menu', () => {
    it('offers "Create branch from here" with the commit as the start point, and "Copy commit hash"', async () => {
      const { host } = await setup();
      const row = rowFor('main-3');
      const sha = row.getAttribute('data-sha');

      row.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }));
      const menu = Menu.shown.at(-1);
      expect(menu?.items.map((item) => item.title)).toEqual(['Create branch from here', 'Copy commit hash']);
      await menu?.items[0]?.callback?.();
      await menu?.items[1]?.callback?.();
      await waitFor(() => host.copied.length === 1, 'the clipboard');

      expect(host.branchCalls).toEqual([`create:project@${sha}`]);
      expect(host.copied).toEqual([sha]);
      expect(host.notices).toEqual(['Commit hash copied.']);
    });
  });

  describe('review notes', () => {
    it('draws a review note with a review icon and a plain label', async () => {
      await setup();

      const note = rows().find((row) => row.querySelector('.mgit-history-row__review') !== null) as HTMLElement;

      expect(note.querySelector('.mgit-history-row__review')?.textContent).toBe('Review: changes requested');
      expect(note.querySelector('.mgit-history-row__review [data-icon="message-square"]')).not.toBeNull();
      expect(note.querySelector('.mgit-graph__node--review')).not.toBeNull();
      expect(rows().filter((row) => row.classList.contains('mgit-history-row--review'))).toHaveLength(1);
    });
  });

  describe('refreshing', () => {
    it('reads the history again when a commit is made, keeps the selected commit, and does not when only the status changes', async () => {
      const { f } = await setup({ own: true });
      rowFor('main-4').click();
      const reads = vi.spyOn(f.store.context(f.repo.id)?.runner ?? { read: () => Promise.resolve('') }, 'read');

      f.write('README.md', '# Project\nedited\n');
      await f.store.refreshStatus(f.repo.id);
      await new Promise((resolve) => setTimeout(resolve, 50));
      expect(reads.mock.calls.filter(([args]) => (args as string[]).includes('--topo-order'))).toHaveLength(0);

      addCommit(f, 'fresh');
      await f.store.refreshStatus(f.repo.id);
      await f.store.refreshBranches(f.repo.id);
      await waitFor(() => rows().length === 18, 'the new commit');

      // The new commit is on main, above main-4.
      expect(Number(rowFor('fresh').getAttribute('data-index'))).toBeLessThan(Number(rowFor('main-4').getAttribute('data-index')));
      expect(rowFor('main-4').getAttribute('aria-selected')).toBe('true');
      expect(details().hidden).toBe(false);
    });
  });
});
