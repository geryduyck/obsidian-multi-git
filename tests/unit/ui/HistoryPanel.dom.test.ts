// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { BranchSnapshot } from '../../../src/core/repo/types';
import type { GraphCommit } from '../../../src/core/services/GraphService';
import { DEFAULT_VIEWPORT, HistoryPanel, WINDOW_BUFFER } from '../../../src/ui/sidebar/HistoryPanel';
import { local,NOW_SECONDS, snapshot } from '../../helpers/branchData';
import { createFakeChangesHost, type FakeChangesHost } from '../../helpers/fakeHost';
import { FakeIntersectionObserver } from '../../helpers/fakeIntersectionObserver';
import { createFakeStore, fakeRepo, type FakeStore, statusOutput } from '../../helpers/fakeStore';
import { branchyHistory, fakeCommit, linearHistory, sha } from '../../helpers/historyData';
import { installObsidianDomHelpers, Menu } from '../../stubs/obsidian';

const settle = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));

const scrollOf = (container: HTMLElement): HTMLElement => container.querySelector<HTMLElement>('.mgit-history__scroll') as HTMLElement;

describe('HistoryPanel (functional plan 12)', () => {
  let container: HTMLElement;
  let panel: HistoryPanel | null = null;

  beforeEach(() => {
    installObsidianDomHelpers();
    Menu.reset();
    FakeIntersectionObserver.instances = [];
    (globalThis as { IntersectionObserver?: unknown }).IntersectionObserver = FakeIntersectionObserver;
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
    delete (globalThis as { IntersectionObserver?: unknown }).IntersectionObserver;
  });

  interface Mounted {
    fake: FakeStore;
    host: FakeChangesHost;
  }

  async function mount(commits: GraphCommit[], options: { pageSize?: number; visible?: boolean; status?: string; branches?: BranchSnapshot; colours?: Record<string, string>; pagesFail?: boolean } = {}): Promise<Mounted> {
    const fake = createFakeStore([fakeRepo('project')]);
    fake.status.set('project', options.status ?? statusOutput('main'));
    if (options.branches) fake.branches.set('project', options.branches);
    await fake.store.rescan();
    await fake.store.refreshStatus('project');
    await fake.store.refreshBranches('project');
    const host = createFakeChangesHost();
    host.history.commits = commits;
    host.history.pageSize = options.pageSize ?? 200;
    host.history.pagesFail = options.pagesFail ?? false;
    Object.assign(host.colours, options.colours ?? {});
    panel = new HistoryPanel(container, { store: fake.store, ...host.members }, { visible: options.visible ?? true });
    await settle();
    return { fake, host };
  }

  const rows = (): HTMLElement[] => Array.from(container.querySelectorAll<HTMLElement>('.mgit-history-row'));
  const subjectsShown = (): string[] => rows().map((row) => row.querySelector('.mgit-history-row__subject')?.textContent ?? '');
  const rowFor = (subject: string): HTMLElement => rows().find((row) => row.querySelector('.mgit-history-row__subject')?.textContent === subject) as HTMLElement;
  const indexes = (): number[] => rows().map((row) => Number(row.getAttribute('data-index')));
  const message = (): string => container.querySelector('.mgit-history__message')?.textContent ?? '';
  const footer = (): string => container.querySelector('.mgit-history__footer')?.textContent ?? '';
  const details = (): HTMLElement => container.querySelector<HTMLElement>('.mgit-commit-details') as HTMLElement;
  const opened = (host: FakeChangesHost): string[] => host.history.calls.filter((call) => call.startsWith('open:'));
  const pageReads = (host: FakeChangesHost): string[] => host.history.calls.filter((call) => call.startsWith('page:'));
  const sentinelReports = async (): Promise<void> => {
    FakeIntersectionObserver.instances[0]?.report();
    await settle();
  };

  describe('the graph, windowed (technical plan 3.7)', () => {
    it('draws a row per commit, newest first: a graph cell, the subject, the author and the date as people say it', async () => {
      await mount(branchyHistory());

      expect(subjectsShown()).toEqual(['Merge feature/x', 'Work on main', 'Finish the intro', 'Start the intro', 'Second commit', 'First commit']);
      const first = rows()[0];
      expect(first?.querySelector('.mgit-history-row__author')?.textContent).toBe('Alice Author');
      expect(first?.querySelector('.mgit-history-row__date')?.textContent).toBe('10 minutes ago');
      expect(rowFor('Start the intro').querySelector('.mgit-history-row__date')?.textContent).toBe('yesterday');
      expect(rowFor('Start the intro').querySelector('.mgit-history-row__author')?.textContent).toBe('Bob Builder');
      expect(container.querySelector('[role="listbox"]')?.getAttribute('aria-label')).toBe('Commits');
    });

    it('gives every row one inline SVG with its lines and its commit, in the lane the layout chose', async () => {
      await mount(branchyHistory());

      for (const row of rows()) expect(row.querySelectorAll('svg.mgit-graph')).toHaveLength(1);
      const merge = rows()[0];
      // The merge: a dot in lane 0, a line down to the first parent and a bent line to the second parent in lane 1.
      expect(merge?.querySelectorAll('circle.mgit-graph__node')).toHaveLength(1);
      expect(merge?.querySelector('circle')?.getAttribute('cx')).toBe('7');
      expect(Array.from(merge?.querySelectorAll('path.mgit-graph__edge--out') ?? []).map((path) => path.getAttribute('d'))).toEqual(['M 7 14 V 28', 'M 7 14 C 7 21, 21 21, 21 28']);
      // The branch commit sits in lane 1 (the second lane).
      expect(rowFor('Finish the intro').querySelector('circle')?.getAttribute('cx')).toBe('21');
    });

    it('draws the lines in the colour of their branch through a CSS custom property, and main in the neutral colour', async () => {
      await mount(branchyHistory(), { colours: { 'feature/x': '#3b82f6' } });

      const featureNode = rowFor('Finish the intro').querySelector<SVGElement>('circle');
      expect(featureNode?.style.getPropertyValue('--mgit-branch-colour')).toBe('#3b82f6');
      // Main has no colour of its own: the property is not set and the stylesheet falls back to the neutral colour.
      const mainNode = rowFor('Merge feature/x').querySelector<SVGElement>('circle');
      expect(mainNode?.style.getPropertyValue('--mgit-branch-colour')).toBe('');
      expect(rows()[0]?.getAttribute('style') ?? '').toContain('--mgit-row-index: 0');
    });

    it('only puts a window of rows in the page for 1,000 commits, and moves the window when the list is scrolled', async () => {
      await mount(linearHistory(1000), { pageSize: 1000 });
      const scroll = scrollOf(container);

      const expectedLast = Math.ceil(DEFAULT_VIEWPORT / 28) + WINDOW_BUFFER;
      expect(Math.max(...indexes())).toBe(expectedLast);
      expect(Math.min(...indexes())).toBe(0);
      expect(rows().length).toBeLessThan(60);
      // The list is as high as all the rows, so the scroll bar is right.
      expect(container.querySelector('.mgit-history__list')?.getAttribute('style')).toContain('--mgit-history-rows: 1000');
      // ...but only the rows that can be seen cost anything: one SVG each.
      expect(container.querySelectorAll('svg.mgit-graph').length).toBe(rows().length);

      scroll.scrollTop = 28 * 500;
      scroll.dispatchEvent(new Event('scroll'));

      expect(indexes()).toContain(500);
      expect(indexes()).not.toContain(0);
      expect(rows().length).toBeLessThan(60);
      expect(indexes()).toEqual([...indexes()].sort((a, b) => a - b));
      expect(rowFor('Commit 500')).toBeDefined();
      expect(rows().find((row) => row.getAttribute('data-index') === '500')?.querySelector('.mgit-history-row__subject')?.textContent).toBe('Commit 500');
    });

    it('keeps the row that has the keyboard focus in the page while the list is scrolled away from it', async () => {
      await mount(linearHistory(300), { pageSize: 300 });
      const scroll = scrollOf(container);
      rows()[2]?.focus();

      scroll.scrollTop = 28 * 200;
      scroll.dispatchEvent(new Event('scroll'));

      expect(indexes()).toContain(2);
      expect(indexes()).toContain(200);
    });
  });

  describe('paging with a sentinel', () => {
    it('reads the first page, and the next one when the end of the list comes into view, until the history ends', async () => {
      const { host } = await mount(linearHistory(50), { pageSize: 20 });

      expect(pageReads(host)).toEqual(['page:project:0:21']);
      expect(host.history.sessions[0]?.rows).toHaveLength(20);
      expect(footer()).toBe('');

      await sentinelReports();
      expect(host.history.sessions[0]?.rows).toHaveLength(40);
      expect(container.querySelector('.mgit-history__list')?.getAttribute('style')).toContain('--mgit-history-rows: 40');

      await sentinelReports();
      expect(host.history.sessions[0]?.rows).toHaveLength(50);
      expect(pageReads(host)).toEqual(['page:project:0:21', 'page:project:20:21', 'page:project:40:21']);
      expect(footer()).toBe('That is the start of the history.');

      // Nothing more to read, however often the sentinel is seen.
      await sentinelReports();
      expect(pageReads(host)).toHaveLength(3);
    });

    it('does not read the same page twice when the sentinel reports again while a page is coming', async () => {
      const { host } = await mount(linearHistory(50), { pageSize: 20 });
      const observer = FakeIntersectionObserver.instances[0];

      observer?.report();
      observer?.report();
      await settle();

      expect(pageReads(host)).toHaveLength(2);
      expect(host.history.sessions[0]?.rows).toHaveLength(40);
    });

    it('looks at the sentinel again after every page, so a list that is still short keeps loading', async () => {
      await mount(linearHistory(50), { pageSize: 20 });
      const observer = FakeIntersectionObserver.instances[0];
      const before = observer?.observeCalls ?? 0;

      observer?.report();
      await settle();

      expect(observer?.observeCalls).toBeGreaterThan(before);
      expect(observer?.options?.root).toBe(scrollOf(container));
    });

    it('draws the rows of a later page without drawing the earlier ones again', async () => {
      await mount(linearHistory(50), { pageSize: 20 });
      const first = rows()[0];

      await sentinelReports();

      expect(rows()[0]).toBe(first);
      expect(subjectsShown().slice(0, 2)).toEqual(['Commit 50', 'Commit 49']);
    });

    it('says so, with a Try again button that works, when a later page cannot be read', async () => {
      const { host } = await mount(linearHistory(50), { pageSize: 20 });
      host.history.laterPagesFail = true;

      await sentinelReports();
      expect(footer()).toContain('Multi Git could not load more commits.');
      expect(host.history.sessions[0]?.rows).toHaveLength(20);

      host.history.laterPagesFail = false;
      container.querySelector<HTMLButtonElement>('.mgit-history__footer button')?.click();
      await settle();

      expect(host.history.sessions[0]?.rows).toHaveLength(40);
      expect(footer()).toBe('');
    });
  });

  describe('the filter', () => {
    it('offers "All branches" (the default) and "Current branch only", and reads the history again for the other choice', async () => {
      const all = [...branchyHistory()];
      const current = branchyHistory().filter((commit) => commit.sha !== sha(4) && commit.sha !== sha(3));
      const { host } = await mount(all);
      host.history.currentCommits = current;
      const select = container.querySelector<HTMLSelectElement>('select.mgit-history__filter');

      expect(Array.from(select?.options ?? []).map((option) => option.textContent)).toEqual(['All branches', 'Current branch only', 'Branch map']);
      expect(select?.value).toBe('all');
      expect(subjectsShown()).toContain('Finish the intro');

      if (select) select.value = 'current';
      select?.dispatchEvent(new Event('change'));
      await settle();

      expect(opened(host)).toEqual(['open:project:all', 'open:project:current']);
      expect(subjectsShown()).toEqual(['Merge feature/x', 'Work on main', 'Second commit', 'First commit']);

      if (select) select.value = 'all';
      select?.dispatchEvent(new Event('change'));
      await settle();
      expect(subjectsShown()).toContain('Finish the intro');
    });

    it('shows that it is reading while the other choice loads, not the list of the first choice', async () => {
      const { host } = await mount(branchyHistory());
      let release: (commits: GraphCommit[]) => void = () => undefined;
      const original = { ...host.members.history };
      host.members.history.open = (id, options) => {
        if (options.scope !== 'current') return original.open(id, options);
        // The same session, but its first page waits.
        return { rows: [], ended: false, loadNext: () => new Promise((resolve) => { release = () => resolve([]); }) } as never;
      };
      const select = container.querySelector<HTMLSelectElement>('select.mgit-history__filter');

      if (select) select.value = 'current';
      select?.dispatchEvent(new Event('change'));
      await settle();

      expect(message()).toContain('Reading the history...');
      expect(container.querySelector('.mgit-history__message')?.getAttribute('aria-busy')).toBe('true');
      expect(rows()).toHaveLength(0);
      release([]);
    });
  });

  describe('a commit: details (click or Enter), Escape', () => {
    it('opens the details of a clicked commit: the full message, who, when, the full hash with a copy button', async () => {
      const { host } = await mount(branchyHistory());
      host.history.details[sha(4)] = {
        sha: sha(4),
        parents: [sha(3)],
        authorName: 'Bob Builder',
        authorEmail: 'bob.builder@example.test',
        at: NOW_SECONDS - 7200,
        subject: 'Finish the intro',
        body: 'The intro now has a title.\n\nIt also has a "date" line.',
        review: null,
      };
      expect(details().hidden).toBe(true);

      rowFor('Finish the intro').click();
      await settle();

      expect(details().hidden).toBe(false);
      expect(details().getAttribute('aria-label')).toBe('Commit details');
      expect(details().querySelector('.mgit-commit-details__subject')?.textContent).toBe('Finish the intro');
      expect(details().querySelector('.mgit-commit-details__body')?.textContent).toBe('The intro now has a title.\n\nIt also has a "date" line.');
      expect(details().textContent).toContain('Bob Builder <bob.builder@example.test>');
      expect(details().textContent).toContain('2 hours ago');
      expect(details().querySelector('.mgit-commit-details__hash')?.textContent).toBe(sha(4));
      expect(details().querySelector('.mgit-commit-details__copy')?.textContent).toBe('Copy');
      expect(host.history.calls).toContain(`details:project:${sha(4)}`);
      expect(host.history.calls).toContain(`files:project:${sha(4)}`);
    });

    it('marks the clicked row as selected, and moves the mark to the next click', async () => {
      await mount(branchyHistory());

      rowFor('Work on main').click();
      expect(rowFor('Work on main').getAttribute('aria-selected')).toBe('true');
      expect(rowFor('Work on main').classList.contains('mgit-history-row--selected')).toBe(true);
      rowFor('Second commit').click();

      expect(rowFor('Work on main').getAttribute('aria-selected')).toBe('false');
      expect(rows().filter((row) => row.getAttribute('aria-selected') === 'true')).toHaveLength(1);
      expect(details().querySelector('.mgit-commit-details__subject')?.textContent).toBe('Second commit');
    });

    it('lists the files the commit changed; a file opens the comparison of that commit with its parent in the main area', async () => {
      const { host } = await mount(branchyHistory());
      host.history.files[sha(4)] = {
        base: sha(3),
        merge: false,
        files: [
          { path: 'notes/intro.md', originalPath: null, kind: 'modified' },
          { path: 'notes/new.md', originalPath: null, kind: 'added' },
          { path: 'old.md', originalPath: null, kind: 'deleted' },
          { path: 'docs/new name.md', originalPath: 'docs/old name.md', kind: 'renamed' },
        ],
      };

      rowFor('Finish the intro').click();
      await settle();

      expect(details().querySelector('.mgit-commit-details__heading')?.textContent).toBe('4 files changed');
      expect(Array.from(details().querySelectorAll('.mgit-file__name')).map((el) => el.textContent)).toEqual(['intro.md', 'new.md', 'old.md', 'new name.md']);
      Array.from(details().querySelectorAll<HTMLButtonElement>('.mgit-file__main'))[0]?.click();
      Array.from(details().querySelectorAll<HTMLButtonElement>('.mgit-file__main'))[1]?.click();
      Array.from(details().querySelectorAll<HTMLButtonElement>('.mgit-file__main'))[2]?.click();
      Array.from(details().querySelectorAll<HTMLButtonElement>('.mgit-file__main'))[3]?.click();

      expect(host.diffs).toEqual([
        { repoId: 'project', path: 'notes/intro.md', left: { kind: 'revision', rev: sha(3), label: `Before this commit (${sha(3).slice(0, 7)})` }, right: { kind: 'revision', rev: sha(4), label: `This commit (${sha(4).slice(0, 7)})` } },
        { repoId: 'project', path: 'notes/new.md', left: { kind: 'empty', label: 'Nothing (new file)' }, right: { kind: 'revision', rev: sha(4), label: `This commit (${sha(4).slice(0, 7)})` } },
        { repoId: 'project', path: 'old.md', left: { kind: 'revision', rev: sha(3), label: `Before this commit (${sha(3).slice(0, 7)})` }, right: { kind: 'empty', label: 'Nothing (file deleted)' } },
        {
          repoId: 'project',
          path: 'docs/new name.md',
          left: { kind: 'revision', rev: sha(3), path: 'docs/old name.md', label: `Before this commit (${sha(3).slice(0, 7)})` },
          right: { kind: 'revision', rev: sha(4), label: `This commit (${sha(4).slice(0, 7)})` },
        },
      ]);
    });

    it('compares a root commit with nothing, and says so; a merge is compared with its first parent, and says so', async () => {
      const { host } = await mount(branchyHistory());
      host.history.files[sha(1)] = { base: null, merge: false, files: [{ path: 'README.md', originalPath: null, kind: 'added' }] };
      host.history.files[sha(6)] = { base: sha(5), merge: true, files: [{ path: 'notes/intro.md', originalPath: null, kind: 'added' }] };

      rowFor('First commit').click();
      await settle();
      expect(details().textContent).toContain('This is the first commit, so every file is new.');
      details().querySelector<HTMLButtonElement>('.mgit-file__main')?.click();
      expect(host.diffs[0]?.left).toEqual({ kind: 'empty', label: 'Nothing (first commit)' });

      rowFor('Merge feature/x').click();
      await settle();
      expect(details().textContent).toContain('This is a merge. The files are compared with its first parent.');
    });

    it('says when a commit changed no files, and when the message or the files cannot be read', async () => {
      const { host } = await mount(branchyHistory());

      rowFor('Work on main').click();
      await settle();
      expect(details().textContent).toContain('This commit did not change any files.');

      host.history.detailsFail = true;
      host.history.filesFail = true;
      rowFor('Second commit').click();
      await settle();
      expect(details().textContent).toContain('Multi Git could not read this commit.');
      expect(details().textContent).toContain('Multi Git could not read the changed files of this commit.');
    });

    it('opens the details with Enter, closes them with Escape and gives the focus back to the row', async () => {
      await mount(branchyHistory());
      const row = rowFor('Work on main');
      row.focus();

      row.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
      expect(details().hidden).toBe(false);
      expect(row.getAttribute('aria-selected')).toBe('true');

      row.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));

      expect(details().hidden).toBe(true);
      expect(row.getAttribute('aria-selected')).toBe('false');
      expect(document.activeElement).toBe(row);
    });

    it('closes the details with the close button, and with Escape from inside the details', async () => {
      await mount(branchyHistory());
      rowFor('Work on main').click();

      details().querySelector<HTMLButtonElement>('button[aria-label]')?.click();
      expect(details().hidden).toBe(true);

      rowFor('Work on main').click();
      details().dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      expect(details().hidden).toBe(true);
    });

    it('copies the full hash with the copy button and says so', async () => {
      const { host } = await mount(branchyHistory());
      rowFor('Work on main').click();

      details().querySelector<HTMLButtonElement>('.mgit-commit-details__copy')?.click();
      await settle();

      expect(host.copied).toEqual([sha(5)]);
      expect(host.notices).toEqual(['Commit hash copied.']);
    });

    it('offers "Create branch from here" in the details, with the commit as the start', async () => {
      const { host } = await mount(branchyHistory());
      rowFor('Work on main').click();

      details().querySelector<HTMLButtonElement>('.mgit-commit-details__button')?.click();
      await settle();

      expect(host.branchCalls).toEqual([`create:project@${sha(5)}`]);
    });
  });

  describe('keyboard', () => {
    it('makes the rows focusable with one Tab stop, and moves with the arrow keys, Home and End', async () => {
      await mount(branchyHistory());

      expect(rows().map((row) => row.getAttribute('tabindex'))).toEqual(['0', '-1', '-1', '-1', '-1', '-1']);
      expect(rows().every((row) => row.getAttribute('role') === 'option')).toBe(true);
      rows()[0]?.focus();
      const press = (key: string): void => {
        (document.activeElement ?? document.body).dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true }));
      };

      press('ArrowDown');
      expect(document.activeElement).toBe(rows()[1]);
      expect(rows().map((row) => row.getAttribute('tabindex'))).toEqual(['-1', '0', '-1', '-1', '-1', '-1']);
      press('ArrowDown');
      press('ArrowUp');
      expect(document.activeElement).toBe(rows()[1]);
      press('End');
      expect(document.activeElement).toBe(rows()[5]);
      press('ArrowDown');
      expect(document.activeElement).toBe(rows()[5]);
      press('Home');
      expect(document.activeElement).toBe(rows()[0]);
    });

    it('describes a row for a screen reader and gives it its place in the list', async () => {
      await mount(branchyHistory());

      expect(rows()[0]?.getAttribute('aria-label')).toBe('Merge feature/x, by Alice Author, 10 minutes ago');
      expect(rows()[3]?.getAttribute('aria-posinset')).toBe('4');
    });
  });

  describe('ref chips', () => {
    it('shows the branch you are on first with a HEAD marker, remote branches muted, and tags', async () => {
      await mount(branchyHistory(), { colours: { main: '#222222', 'feature/x': '#3b82f6' } });

      const chips = (subject: string): HTMLElement[] => Array.from(rowFor(subject).querySelectorAll<HTMLElement>('.mgit-ref'));
      const merge = chips('Merge feature/x');
      expect(merge.map((chip) => chip.textContent)).toEqual(['main', 'origin/main']);
      expect(merge[0]?.classList.contains('mgit-ref--head')).toBe(true);
      expect(merge[0]?.classList.contains('mgit-ref--local')).toBe(true);
      expect(merge[0]?.querySelector('[data-icon="map-pin"]')).not.toBeNull();
      expect(merge[0]?.getAttribute('title')).toContain('You are here');
      expect(merge[1]?.classList.contains('mgit-ref--remote')).toBe(true);
      expect(merge[1]?.classList.contains('mgit-ref--head')).toBe(false);

      const feature = chips('Finish the intro');
      expect(feature.map((chip) => chip.textContent)).toEqual(['feature/x', 'v1']);
      // A local branch carries its colour (a custom property on the chip, used by its dot and its border).
      expect(feature[0]?.style.getPropertyValue('--mgit-branch-colour')).toBe('#3b82f6');
      expect(feature[1]?.classList.contains('mgit-ref--tag')).toBe(true);
      expect(feature[1]?.querySelector('[data-icon="tag"]')).not.toBeNull();
      expect(chips('Second commit')).toEqual([]);
    });

    it('shows a detached HEAD as a "You are here" chip, and folds more than three chips into "+n"', async () => {
      const commits = [
        fakeCommit(3, [2], { refs: { head: true, headBranch: null, local: ['a', 'b'], tags: ['v1', 'v2'] } }),
        fakeCommit(2, [1], {}),
        fakeCommit(1, [], {}),
      ];
      await mount(commits);

      const chips = Array.from(rows()[0]?.querySelectorAll<HTMLElement>('.mgit-ref') ?? []);

      expect(chips.map((chip) => chip.textContent)).toEqual(['You are here', 'a', 'b', '+2']);
      expect(chips[0]?.classList.contains('mgit-ref--head')).toBe(true);
      expect(chips[3]?.getAttribute('title')).toBe('v1, v2');
    });

    it('redraws the colours when a colour changes, without reading the history again', async () => {
      const branches = snapshot({ local: [local('main', { current: true }), local('feature/x')] });
      const { fake, host } = await mount(branchyHistory(), { branches, colours: { 'feature/x': '#3b82f6' } });

      host.colours['feature/x'] = '#ef4444';
      fake.store.notifyBranchesChanged('project');
      await settle();

      expect(rowFor('Finish the intro').querySelector<HTMLElement>('.mgit-ref--local')?.style.getPropertyValue('--mgit-branch-colour')).toBe('#ef4444');
      expect(rowFor('Finish the intro').querySelector<SVGElement>('circle')?.style.getPropertyValue('--mgit-branch-colour')).toBe('#ef4444');
      expect(opened(host)).toEqual(['open:project:all']);
    });
  });

  describe('review notes', () => {
    it('draws a review note with a review icon and a short label instead of its subject, and its dot as a ring', async () => {
      const commits = [
        fakeCommit(4, [3], { subject: 'Approved', review: 'approved', author: 'Rob Reviewer', ago: 60 }),
        fakeCommit(3, [2], { subject: 'Changes requested', review: 'changes-requested', author: 'Rob Reviewer', ago: 600 }),
        fakeCommit(2, [1], { subject: 'Add the intro' }),
        fakeCommit(1, [], { subject: 'First commit' }),
      ];
      await mount(commits);

      const [approved, requested, work] = rows();
      expect(approved?.querySelector('.mgit-history-row__review')?.textContent).toBe('Review: approved');
      expect(requested?.querySelector('.mgit-history-row__review')?.textContent).toBe('Review: changes requested');
      expect(requested?.querySelector('.mgit-history-row__review [data-icon="message-square"]')).not.toBeNull();
      expect(requested?.classList.contains('mgit-history-row--review')).toBe(true);
      expect(requested?.querySelector('.mgit-graph__node--review')).not.toBeNull();
      // The label says what the subject of a note says, so the subject is not repeated.
      expect(requested?.querySelector('.mgit-history-row__subject')).toBeNull();
      expect(requested?.getAttribute('aria-label')).toBe('Review: changes requested, by Rob Reviewer, 10 minutes ago');
      // Ordinary commits have none of it.
      expect(work?.querySelector('.mgit-history-row__review')).toBeNull();
      expect(work?.querySelector('.mgit-graph__node--review')).toBeNull();
      expect(work?.querySelector('.mgit-history-row__subject')?.textContent).toBe('Add the intro');
    });

    it('keeps the subject of a note that someone wrote by hand, and shows who wrote the note and what they said in the details', async () => {
      const { host } = await mount([fakeCommit(2, [1], { subject: 'Please look at the title', review: 'changes-requested', author: 'Rob Reviewer' }), fakeCommit(1, [])]);
      host.history.details[sha(2)] = {
        sha: sha(2),
        parents: [sha(1)],
        authorName: 'Rob Reviewer',
        authorEmail: 'rob.reviewer@example.test',
        at: NOW_SECONDS - 7200,
        subject: 'Please look at the title',
        body: 'The title is too long.',
        review: { status: 'changes-requested', by: 'Rob Reviewer' },
      };

      expect(rows()[0]?.querySelector('.mgit-history-row__subject')?.textContent).toBe('Please look at the title');
      rows()[0]?.click();
      await settle();

      expect(details().querySelector('.mgit-commit-details__subject')?.textContent).toBe('Review: changes requested');
      expect(details().querySelector('.mgit-commit-details__review')?.textContent).toBe('Review: changes requested, by Rob Reviewer');
      expect(details().querySelector('.mgit-commit-details__body')?.textContent).toBe('The title is too long.');
    });
  });

  describe('the context menu', () => {
    it('offers "Create branch from here" and "Copy commit hash" on a right click', async () => {
      await mount(branchyHistory());

      rowFor('Work on main').dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 40, clientY: 90 }));

      const menu = Menu.shown.at(-1);
      expect(menu?.items.map((item) => item.title)).toEqual(['Create branch from here', 'Copy commit hash']);
      expect(menu?.items.map((item) => item.icon)).toEqual(['git-branch', 'copy']);
      expect(menu?.position).toEqual({ x: 40, y: 90 });
    });

    it('starts the new-branch dialog with the commit as the start point', async () => {
      const { host } = await mount(branchyHistory());
      rowFor('Work on main').dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }));

      Menu.shown.at(-1)?.items[0]?.callback?.();
      await settle();

      expect(host.branchCalls).toEqual([`create:project@${sha(5)}`]);
    });

    it('copies the commit hash and says so, or says that it could not', async () => {
      const { host } = await mount(branchyHistory());
      rowFor('Work on main').dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }));

      Menu.shown.at(-1)?.items[1]?.callback?.();
      await settle();
      expect(host.copied).toEqual([sha(5)]);
      expect(host.notices).toEqual(['Commit hash copied.']);

      host.copyFails = true;
      rowFor('Second commit').dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }));
      Menu.shown.at(-1)?.items[1]?.callback?.();
      await settle();
      expect(host.notices.at(-1)).toBe('The commit hash could not be copied.');
    });

    it('does not offer a menu outside the rows', async () => {
      await mount(branchyHistory());

      container.querySelector('.mgit-history__list')?.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }));

      expect(Menu.shown).toHaveLength(0);
    });
  });

  describe('when the branches change', () => {
    const moved = (): BranchSnapshot => snapshot({ local: [local('main', { current: true, sha: 'b'.repeat(40) })] });

    it('reads the first page again, keeps the list on screen until it is there, and keeps the selected commit', async () => {
      const { fake, host } = await mount(branchyHistory());
      rowFor('Second commit').click();
      await settle();
      expect(opened(host)).toHaveLength(1);

      // A new commit on main: the branches change, and the history has one commit more.
      host.history.commits = [fakeCommit(7, [6], { subject: 'A new commit', ago: 30 }), ...branchyHistory()];
      fake.branches.set('project', moved());
      await fake.store.refreshBranches('project');
      await settle();

      expect(opened(host)).toHaveLength(2);
      expect(subjectsShown()[0]).toBe('A new commit');
      expect(subjectsShown()).toHaveLength(7);
      expect(rowFor('Second commit').getAttribute('aria-selected')).toBe('true');
      expect(details().hidden).toBe(false);
      expect(details().querySelector('.mgit-commit-details__subject')?.textContent).toBe('Second commit');
    });

    it('starts from the first page again: the layout state of the old pages is not reused', async () => {
      const { fake, host } = await mount(linearHistory(50), { pageSize: 20 });
      await sentinelReports();
      expect(host.history.sessions[0]?.rows).toHaveLength(40);

      fake.branches.set('project', moved());
      await fake.store.refreshBranches('project');
      await settle();

      expect(host.history.sessions).toHaveLength(2);
      expect(host.history.sessions[1]?.rows).toHaveLength(20);
      expect(container.querySelector('.mgit-history__list')?.getAttribute('style')).toContain('--mgit-history-rows: 20');
    });

    it('closes the details when the selected commit is gone from the history', async () => {
      const { fake, host } = await mount(branchyHistory());
      rowFor('Second commit').click();
      await settle();

      host.history.commits = branchyHistory().filter((commit) => commit.sha !== sha(2));
      fake.branches.set('project', moved());
      await fake.store.refreshBranches('project');
      await settle();

      expect(details().hidden).toBe(true);
      expect(rows().filter((row) => row.getAttribute('aria-selected') === 'true')).toHaveLength(0);
    });

    it('does not read the history on a change of the status that moves nothing (a note was saved), but does when HEAD is detached and moves', async () => {
      const { fake, host } = await mount(branchyHistory());

      fake.status.set('project', statusOutput('main', true));
      await fake.store.refreshStatus('project');
      await settle();
      expect(opened(host)).toHaveLength(1);

      fake.status.set('project', statusOutput('main', true).replace('branch.head main', 'branch.head (detached)'));
      await fake.store.refreshStatus('project');
      await settle();
      expect(opened(host)).toHaveLength(2);
    });

    it('reads again when the Refresh button is pressed', async () => {
      const { host } = await mount(branchyHistory());

      container.querySelector<HTMLButtonElement>('.mgit-history__toolbar .mgit-icon-button')?.click();
      await settle();

      expect(opened(host)).toHaveLength(2);
      expect(subjectsShown()).toHaveLength(6);
    });

    it('starts over when another repository is selected', async () => {
      const fake = createFakeStore([fakeRepo('one'), fakeRepo('two')]);
      await fake.store.rescan();
      await fake.store.refreshSelected();
      const host = createFakeChangesHost();
      host.history.commits = branchyHistory();
      panel = new HistoryPanel(container, { store: fake.store, ...host.members });
      await settle();
      rowFor('Work on main').click();

      fake.store.select('two');
      await fake.store.refreshSelected();
      await settle();

      expect(opened(host)).toEqual(['open:one:all', 'open:two:all']);
      expect(details().hidden).toBe(true);
    });
  });

  describe('states', () => {
    it('says "No commits yet, make your first commit" in a repository without commits, and reads nothing', async () => {
      const { host } = await mount([], { status: '# branch.oid (initial)\n# branch.head main\n? first.md\n' });

      expect(message()).toBe('No commits yet, make your first commit.');
      expect(container.querySelector<HTMLElement>('.mgit-history__scroll')?.hidden).toBe(true);
      expect(container.querySelector<HTMLElement>('.mgit-history__toolbar')?.hidden).toBe(true);
      expect(host.history.calls).toEqual([]);
    });

    it('says that no repository is selected', async () => {
      const fake = createFakeStore([]);
      await fake.store.rescan();
      const host = createFakeChangesHost();

      panel = new HistoryPanel(container, { store: fake.store, ...host.members });
      await settle();

      expect(message()).toBe('No repository selected.');
      expect(host.history.calls).toEqual([]);
    });

    it('says that it is reading while the first page comes, then shows the list', async () => {
      const fake = createFakeStore([fakeRepo('project')]);
      await fake.store.rescan();
      await fake.store.refreshStatus('project');
      await fake.store.refreshBranches('project');
      const host = createFakeChangesHost();
      let release: () => void = () => undefined;
      host.members.history.open = (id) => {
        host.history.calls.push(`open:${id}`);
        return {
          rows: [],
          ended: false,
          loadNext: () =>
            new Promise<never[]>((resolve) => {
              release = () => resolve([]);
            }),
        } as never;
      };

      panel = new HistoryPanel(container, { store: fake.store, ...host.members });
      await settle();
      expect(message()).toBe('Reading the history...');
      expect(container.querySelector('.mgit-history__message')?.getAttribute('aria-busy')).toBe('true');
      release();
    });

    it('says that the history could not be read, with a Try again button that reads it again', async () => {
      const { host } = await mount(branchyHistory(), { pagesFail: true });

      expect(message()).toContain('Multi Git could not read the history of this repository.');
      expect(container.querySelector<HTMLElement>('.mgit-history__scroll')?.hidden).toBe(true);

      host.history.pagesFail = false;
      container.querySelector<HTMLButtonElement>('.mgit-history__message button')?.click();
      await settle();

      expect(subjectsShown()).toHaveLength(6);
      expect(container.querySelector<HTMLElement>('.mgit-history__message')?.hidden).toBe(true);
    });

    it('keeps the list that is on screen when reading it again fails', async () => {
      const { host } = await mount(branchyHistory());
      host.history.pagesFail = true;

      container.querySelector<HTMLButtonElement>('.mgit-history__toolbar .mgit-icon-button')?.click();
      await settle();

      expect(rows()).toHaveLength(6);
      expect(container.querySelector<HTMLElement>('.mgit-history__scroll')?.hidden).toBe(false);
    });

    it('says that the history starts here, at its end', async () => {
      await mount(branchyHistory());

      expect(footer()).toBe('That is the start of the history.');
    });

    it('reads nothing while the tab is hidden, and reads when it is shown', async () => {
      const { host } = await mount(branchyHistory(), { visible: false });

      expect(host.history.calls).toEqual([]);
      expect(rows()).toHaveLength(0);

      panel?.setVisible(true);
      await settle();

      expect(opened(host)).toEqual(['open:project:all']);
      expect(rows()).toHaveLength(6);
    });

    it('catches up with the changes that happened while it was hidden, once', async () => {
      const { fake, host } = await mount(branchyHistory());
      panel?.setVisible(false);

      host.history.commits = [fakeCommit(7, [6], { subject: 'A new commit' }), ...branchyHistory()];
      fake.branches.set('project', snapshot({ local: [local('main', { current: true, sha: 'c'.repeat(40) })] }));
      await fake.store.refreshBranches('project');
      await settle();
      expect(opened(host)).toHaveLength(1);

      panel?.setVisible(true);
      await settle();

      expect(opened(host)).toHaveLength(2);
      expect(subjectsShown()[0]).toBe('A new commit');
    });
  });
});
