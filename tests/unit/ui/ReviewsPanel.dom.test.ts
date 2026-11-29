// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { ReviewBranch, ReviewDetails, ReviewList } from '../../../src/core/services/ReviewService';
import { countIncoming, FETCHED_REFRESH_MS, ReviewsPanel } from '../../../src/ui/sidebar/ReviewsPanel';
import type { SidebarHost } from '../../../src/ui/sidebar/SidebarHost';
import { NOW_SECONDS } from '../../helpers/branchData';
import { createFakeChangesHost, type FakeChangesHost } from '../../helpers/fakeHost';
import { createFakeStore, fakeRepo, type FakeStore, statusOutput } from '../../helpers/fakeStore';
import { installObsidianDomHelpers } from '../../stubs/obsidian';

const settle = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));

const ALICE = { name: 'Alice Author', email: 'alice.author@example.test' };

function branch(name: string, patch: Partial<ReviewBranch> = {}): ReviewBranch {
  return {
    name,
    ref: `origin/${name}`,
    sha: 'a'.repeat(40),
    direction: 'incoming',
    author: ALICE,
    updatedAt: NOW_SECONDS - 600,
    commits: 4,
    files: 6,
    status: 'open',
    note: null,
    feedback: null,
    ...patch,
  };
}

function okList(branches: ReviewBranch[], patch: Partial<Extract<ReviewList, { status: 'ok' }>> = {}): ReviewList {
  return { status: 'ok', main: 'main', remote: 'origin', me: { name: 'Rob Reviewer', email: 'rob.reviewer@example.test' }, branches, ...patch };
}

const feedbackNote = { sha: 'b'.repeat(40), status: 'changes-requested', text: 'Please fix the title', by: 'Rob Reviewer', at: NOW_SECONDS - 300 } as const;

const DETAILS: ReviewDetails = {
  branch: 'feature/x',
  ref: 'refs/remotes/origin/feature/x',
  base: 'c'.repeat(40),
  entries: [
    { sha: '1'.repeat(40), kind: 'commit', subject: 'Add the intro', author: 'Alice Author', at: NOW_SECONDS - 7200, note: null },
    { sha: '2'.repeat(40), kind: 'note', subject: 'Changes requested', author: 'Rob Reviewer', at: NOW_SECONDS - 300, note: feedbackNote },
  ],
  files: [
    { path: 'notes/intro.md', originalPath: null, kind: 'added' },
    { path: 'plan.md', originalPath: null, kind: 'modified' },
    { path: 'old.md', originalPath: null, kind: 'deleted' },
    { path: 'docs/new name.md', originalPath: 'docs/old name.md', kind: 'renamed' },
  ],
};

describe('ReviewsPanel (functional plan 11.2)', () => {
  let container: HTMLElement;
  let panel: ReviewsPanel | null = null;
  let counts: number[];

  beforeEach(() => {
    installObsidianDomHelpers();
    container = document.createElement('div');
    document.body.appendChild(container);
    counts = [];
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

  async function mount(list: ReviewList = okList([]), options: { remotes?: string[] | null; fetchedAt?: number | null; status?: string; colours?: Record<string, string>; every?: SidebarHost['every'] } = {}): Promise<Mounted> {
    const fake = createFakeStore([fakeRepo('project')]);
    fake.status.set('project', options.status ?? statusOutput('main'));
    await fake.store.rescan();
    await fake.store.refreshStatus('project');
    await fake.store.refreshBranches('project');
    const state = fake.store.getState('project');
    if (state) {
      state.remotes = options.remotes === undefined ? ['origin'] : options.remotes;
      state.lastFetchedAt = options.fetchedAt === undefined ? (NOW_SECONDS - 5 * 60) * 1000 : options.fetchedAt;
    }
    const host = createFakeChangesHost();
    host.reviewList = list;
    Object.assign(host.colours, options.colours ?? {});
    panel = new ReviewsPanel(container, { store: fake.store, ...host.members, every: options.every }, {
      onCount: (count) => {
        counts.push(count);
      },
    });
    await settle();
    return { fake, host };
  }

  const group = (title: string): HTMLElement | undefined => Array.from(container.querySelectorAll<HTMLElement>('.mgit-collapsible')).find((el) => el.querySelector('.mgit-collapsible__title')?.textContent === title);
  const groupTitles = (): string[] => Array.from(container.querySelectorAll('.mgit-collapsible__title')).map((el) => el.textContent ?? '');
  const cardsIn = (title: string): HTMLElement[] => Array.from(group(title)?.querySelectorAll<HTMLElement>('.mgit-review') ?? []);
  const card = (name: string): HTMLElement => container.querySelector<HTMLElement>(`.mgit-review[data-branch="${name}"]`) as HTMLElement;
  const buttons = (el: HTMLElement): string[] => Array.from(el.querySelectorAll('.mgit-review__button')).map((button) => button.textContent ?? '');
  const press = (el: HTMLElement, label: string): void => {
    const found = Array.from(el.querySelectorAll<HTMLButtonElement>('.mgit-review__button')).find((button) => button.textContent === label);
    if (!found) throw new Error(`No button "${label}"`);
    found.click();
  };

  describe('the header', () => {
    it('says when the shared copy was last fetched, as people say it, and has a Fetch button for the selected repository', async () => {
      const { host } = await mount();

      expect(container.querySelector('.mgit-reviews__fetched')?.textContent).toBe('Last fetched 5 minutes ago');
      const fetch = container.querySelector<HTMLButtonElement>('.mgit-reviews__header button');
      expect(fetch?.textContent).toBe('Fetch');

      fetch?.click();
      expect(host.syncCalls).toEqual(['fetch:project']);
    });

    it('draws "Last fetched" again every minute while the tab can be seen, not while it is hidden, and stops timing when the panel goes away', async () => {
      let tick: (() => void) | null = null;
      let stopped = 0;
      const every: SidebarHost['every'] = (ms, callback) => {
        expect(ms).toBe(FETCHED_REFRESH_MS);
        tick = callback;
        return () => {
          stopped += 1;
        };
      };
      await mount(okList([]), { every });
      const fetched = (): string | undefined => container.querySelector('.mgit-reviews__fetched')?.textContent ?? undefined;
      expect(fetched()).toBe('Last fetched 5 minutes ago');

      vi.setSystemTime((NOW_SECONDS + 120) * 1000);
      (tick as (() => void) | null)?.();
      expect(fetched()).toBe('Last fetched 7 minutes ago');

      // A hidden tab (its panel is hidden) is not drawn: it catches up when the next tick finds it shown again.
      const shell = document.createElement('div');
      shell.hidden = true;
      container.parentElement?.appendChild(shell);
      shell.appendChild(container);
      vi.setSystemTime((NOW_SECONDS + 240) * 1000);
      (tick as (() => void) | null)?.();
      expect(fetched()).toBe('Last fetched 7 minutes ago');
      shell.hidden = false;
      (tick as (() => void) | null)?.();
      expect(fetched()).toBe('Last fetched 9 minutes ago');

      panel?.destroy();
      panel = null;
      expect(stopped).toBe(1);
      shell.remove();
    });

    it('says "Not fetched yet" when nothing was fetched', async () => {
      await mount(okList([]), { fetchedAt: null });

      expect(container.querySelector('.mgit-reviews__fetched')?.textContent).toBe('Not fetched yet');
    });

    it('switches Fetch off with the reason while a network action runs', async () => {
      const { host } = await mount();
      host.activity = { action: 'push', startedAt: 0, lastProgressAt: 0, stalled: false };
      host.activityChanged();

      const fetch = container.querySelector<HTMLButtonElement>('.mgit-reviews__header button');
      expect(fetch?.getAttribute('aria-disabled')).toBe('true');
      fetch?.click();
      expect(host.syncCalls).toEqual([]);
    });
  });

  describe('the groups', () => {
    it('has Incoming (open), Outgoing (open) and, only when there is approved work, a collapsed Approved group', async () => {
      await mount(
        okList([
          branch('feature/in'),
          branch('feature/out', { direction: 'outgoing' }),
          branch('feature/done', { status: 'approved' }),
        ]),
      );

      expect(groupTitles()).toEqual(['Incoming', 'Outgoing', 'Approved']);
      expect(group('Incoming')?.querySelector('.mgit-collapsible__toggle')?.getAttribute('aria-expanded')).toBe('true');
      expect(group('Outgoing')?.querySelector('.mgit-collapsible__toggle')?.getAttribute('aria-expanded')).toBe('true');
      const approved = group('Approved');
      expect(approved?.querySelector('.mgit-collapsible__toggle')?.getAttribute('aria-expanded')).toBe('false');
      expect(approved?.querySelector<HTMLElement>('.mgit-collapsible__body')?.hidden).toBe(true);
      expect(cardsIn('Incoming').map((el) => el.dataset.branch)).toEqual(['feature/in']);
      expect(cardsIn('Outgoing').map((el) => el.dataset.branch)).toEqual(['feature/out']);
      expect(cardsIn('Approved').map((el) => el.dataset.branch)).toEqual(['feature/done']);

      group('Approved')?.querySelector<HTMLButtonElement>('.mgit-collapsible__toggle')?.click();
      expect(approved?.querySelector<HTMLElement>('.mgit-collapsible__body')?.hidden).toBe(false);
    });

    it('shows the number of branches in each group, and a plain sentence for an empty one', async () => {
      await mount(okList([branch('a'), branch('b')]));

      expect(group('Incoming')?.querySelector('.mgit-badge')?.textContent).toBe('2');
      expect(group('Outgoing')?.querySelector('.mgit-collapsible__empty')?.textContent).toBe('You have not shared any work for review. Choose Request review on a branch.');
      expect(group('Approved')).toBeUndefined();

      panel?.destroy();
      container.empty();
      await mount(okList([]));
      expect(group('Incoming')?.querySelector('.mgit-collapsible__empty')?.textContent).toBe('Nothing is waiting for your review.');
    });

    it('puts an approved branch in the Approved group whoever made it, and not in Incoming or Outgoing', async () => {
      await mount(okList([branch('feature/done', { status: 'approved' }), branch('feature/mine', { direction: 'outgoing', status: 'approved' })]));

      expect(cardsIn('Incoming')).toEqual([]);
      expect(cardsIn('Outgoing')).toEqual([]);
      expect(cardsIn('Approved').map((el) => el.dataset.branch)).toEqual(['feature/done', 'feature/mine']);
    });

    it('says that every branch counts as incoming when git does not know who you are', async () => {
      await mount(okList([branch('a')], { me: { name: '', email: '' } }));

      expect(container.querySelector('.mgit-reviews__notice')?.textContent).toContain('git does not know your email address');
    });
  });

  describe('the cards', () => {
    it('shows the colour dot, the name, the author, when it was last updated, the commits and files versus main, and the status', async () => {
      await mount(okList([branch('feature/x')]), { colours: { 'feature/x': '#3b82f6' } });

      const el = card('feature/x');
      expect(el.querySelector('.mgit-review__name')?.textContent).toBe('feature/x');
      expect(el.querySelector<HTMLElement>('.mgit-dot')?.style.getPropertyValue('--mgit-branch-colour')).toBe('#3b82f6');
      const lines = Array.from(el.querySelectorAll('.mgit-review__line')).map((line) => line.textContent);
      expect(lines).toEqual(['by Alice Authorupdated 10 minutes ago', '4 commits ahead of main, 6 files changed']);
      expect(el.querySelector('.mgit-review__status')?.textContent).toBe('Waiting for review');
    });

    it('uses the singular for one commit and one file', async () => {
      await mount(okList([branch('feature/x', { commits: 1, files: 1 })]));

      expect(card('feature/x').textContent).toContain('1 commit ahead of main, 1 file changed');
    });

    it('shows the four statuses as Open, Changes requested, Updated and Approved, each with its own explanation', async () => {
      await mount(
        okList([
          branch('s/open'),
          branch('s/changes', { status: 'changes-requested', feedback: feedbackNote }),
          branch('s/updated', { status: 'updated', feedback: feedbackNote }),
          branch('s/approved', { status: 'approved' }),
        ]),
      );

      const badge = (name: string): HTMLElement => card(name).querySelector<HTMLElement>('.mgit-review__status') as HTMLElement;
      expect(['s/open', 's/changes', 's/updated', 's/approved'].map((name) => badge(name).textContent)).toEqual(['Waiting for review', 'Changes requested', 'Updated', 'Approved']);
      expect(badge('s/changes').classList.contains('mgit-review__status--changes-requested')).toBe(true);
      expect(badge('s/updated').classList.contains('mgit-review__status--updated')).toBe(true);
      expect(badge('s/approved').getAttribute('title')).toBe('The work was approved. It is still on the shared copy.');
    });

    it('shows the latest feedback on the card of the author, in the Outgoing group', async () => {
      await mount(okList([branch('feature/mine', { direction: 'outgoing', status: 'changes-requested', note: feedbackNote, feedback: feedbackNote })]));

      const feedback = card('feature/mine').querySelector('.mgit-review__feedback');
      expect(cardsIn('Outgoing')).toHaveLength(1);
      expect(feedback?.querySelector('.mgit-review__feedback-label')?.textContent).toBe('Feedback from Rob Reviewer');
      expect(feedback?.querySelector('.mgit-review__feedback-text')?.textContent).toBe('Please fix the title');
    });

    it('shows what the author asked the reviewer to look at on an incoming card, and nothing when there is no note', async () => {
      const request = { sha: 'd'.repeat(40), status: 'requested', text: 'Look at the intro', by: 'Alice Author', at: NOW_SECONDS - 60 } as const;
      await mount(okList([branch('with/note', { note: request }), branch('no/note')]));

      expect(card('with/note').querySelector('.mgit-review__feedback-label')?.textContent).toBe('Note from Alice Author');
      expect(card('with/note').querySelector('.mgit-review__feedback-text')?.textContent).toBe('Look at the intro');
      expect(card('no/note').querySelector('.mgit-review__feedback')).toBeNull();
    });

    it('offers the reviewer View changes, Check out to test, Request changes and Approve, and the author View changes only', async () => {
      await mount(okList([branch('feature/in'), branch('feature/out', { direction: 'outgoing' })]));

      expect(buttons(card('feature/in'))).toEqual(['View changes', 'Check out to test', 'Request changes', 'Approve']);
      expect(buttons(card('feature/out'))).toEqual(['View changes']);
      expect(card('feature/in').querySelector('.mgit-review__button.mod-cta')?.textContent).toBe('Approve');
    });

    it('each reviewer action works on exactly that branch', async () => {
      const { host } = await mount(okList([branch('feature/in', { sha: 'e'.repeat(40) }), branch('other')]));

      press(card('feature/in'), 'Check out to test');
      press(card('feature/in'), 'Request changes');
      press(card('other'), 'Approve');

      expect(host.branchCalls).toEqual(['checkout:origin/feature/in']);
      expect(host.reviewCalls).toEqual(expect.arrayContaining(['changes:project:feature/in', 'approve:project:other']));
    });
  });

  describe('View changes', () => {
    async function open(): Promise<Mounted> {
      const mounted = await mount(okList([branch('feature/x', { status: 'changes-requested', feedback: feedbackNote })]));
      mounted.host.reviewDetails['feature/x'] = DETAILS;
      press(card('feature/x'), 'View changes');
      await settle();
      return mounted;
    }

    it('opens the card inline: the commits and notes in order, and the files compared with main', async () => {
      await open();

      const el = card('feature/x');
      expect(el.querySelector('.mgit-review__details')?.hasAttribute('hidden')).toBe(false);
      expect(el.querySelector('.mgit-review__toggle')?.textContent).toBe('Hide changes');
      expect(el.querySelector('.mgit-review__toggle')?.getAttribute('aria-expanded')).toBe('true');
      const titles = Array.from(el.querySelectorAll('.mgit-review__entry-title')).map((entry) => entry.textContent);
      expect(titles).toEqual(['Add the intro', 'Changes requested']);
      const noteEntry = el.querySelector('.mgit-review__entry--note');
      expect(noteEntry?.querySelector('.mgit-review__entry-meta')?.textContent).toBe('by Rob Reviewer, 5 minutes ago');
      expect(noteEntry?.querySelector('.mgit-review__entry-text')?.textContent).toBe('Please fix the title');
      expect(el.querySelector('.mgit-review__entry--commit .mgit-review__entry-meta')?.textContent).toBe('Alice Author, 2 hours ago');
      expect(Array.from(el.querySelectorAll('.mgit-file__name')).map((name) => name.textContent)).toEqual(['intro.md', 'plan.md', 'old.md', 'new name.md']);
      expect(Array.from(el.querySelectorAll('.mgit-file__status')).map((letter) => letter.textContent)).toEqual(['A', 'M', 'D', 'R']);
      expect(el.querySelector('.mgit-review__heading[role="heading"]')?.textContent).toBe('4 changed files');
    });

    it('opens the comparison of a file: where the branch left main on the left, the branch of the shared copy on the right', async () => {
      const { host } = await open();
      const rows = Array.from(card('feature/x').querySelectorAll<HTMLButtonElement>('.mgit-file__main'));

      rows[1]?.click();
      rows[0]?.click();
      rows[2]?.click();
      rows[3]?.click();

      expect(host.diffs).toEqual([
        {
          repoId: 'project',
          path: 'plan.md',
          left: { kind: 'revision', rev: 'c'.repeat(40), label: 'main (where the branch started)' },
          right: { kind: 'revision', rev: 'refs/remotes/origin/feature/x', label: 'feature/x' },
        },
        { repoId: 'project', path: 'notes/intro.md', left: { kind: 'empty', label: 'Nothing (new file)' }, right: { kind: 'revision', rev: 'refs/remotes/origin/feature/x', label: 'feature/x' } },
        { repoId: 'project', path: 'old.md', left: { kind: 'revision', rev: 'c'.repeat(40), label: 'main (where the branch started)' }, right: { kind: 'empty', label: 'Nothing (file deleted)' } },
        {
          repoId: 'project',
          path: 'docs/new name.md',
          left: { kind: 'revision', rev: 'c'.repeat(40), label: 'main (where the branch started)', path: 'docs/old name.md' },
          right: { kind: 'revision', rev: 'refs/remotes/origin/feature/x', label: 'feature/x' },
        },
      ]);
    });

    it('closes again, and reads the branch only once', async () => {
      const { host } = await open();

      press(card('feature/x'), 'Hide changes');
      expect(card('feature/x').querySelector('.mgit-review__details')?.hasAttribute('hidden')).toBe(true);
      press(card('feature/x'), 'View changes');
      await settle();

      expect(host.reviewCalls.filter((call) => call.startsWith('details:'))).toEqual(['details:project:feature/x']);
      expect(card('feature/x').querySelectorAll('.mgit-review__entry')).toHaveLength(2);
    });

    it('keeps a card open when the list is drawn again, and says so plainly when the branch cannot be read', async () => {
      const { fake, host } = await open();

      host.reviewList = okList([branch('feature/x', { status: 'changes-requested', feedback: feedbackNote }), branch('feature/y', { sha: 'f'.repeat(40) })]);
      fake.store.notifyBranchesChanged('project');
      await settle();

      expect(card('feature/x').querySelector('.mgit-review__details')?.hasAttribute('hidden')).toBe(false);
      expect(card('feature/x').querySelectorAll('.mgit-review__entry')).toHaveLength(2);

      press(card('feature/y'), 'View changes');
      await settle();
      expect(card('feature/y').querySelector('.mgit-review__details')?.textContent).toBe('Multi Git could not read this branch. Fetch to update the list.');
    });
  });

  describe('the tab badge', () => {
    it('counts the incoming branches that are not approved, and nothing else', async () => {
      await mount(
        okList([
          branch('a'),
          branch('b', { status: 'changes-requested', feedback: feedbackNote }),
          branch('c', { status: 'approved' }),
          branch('d', { direction: 'outgoing' }),
        ]),
      );

      expect(counts.at(-1)).toBe(2);
      expect(
        countIncoming(
          okList([branch('a'), branch('c', { status: 'approved' }), branch('d', { direction: 'outgoing' })]),
        ),
      ).toBe(1);
      expect(countIncoming({ status: 'noRemote' })).toBe(0);
      expect(countIncoming(null)).toBe(0);
    });

    it('follows the list when the branches change (a fetch)', async () => {
      const { fake, host } = await mount(okList([branch('a')]));
      expect(counts.at(-1)).toBe(1);

      host.reviewList = okList([branch('a'), branch('b'), branch('c')]);
      fake.store.notifyBranchesChanged('project');
      await settle();

      expect(counts.at(-1)).toBe(3);
      expect(cardsIn('Incoming')).toHaveLength(3);
    });
  });

  describe('when there is nothing to show', () => {
    it('says "This repository has no remote", with a hint, and switches Fetch off', async () => {
      const { host } = await mount(okList([]), { remotes: [] });

      expect(container.querySelector('.mgit-reviews__lists')?.textContent).toContain('This repository has no remote');
      expect(container.querySelector('.mgit-panel__hint')?.textContent).toBe('Reviews work through the shared copy. Add a remote outside Obsidian first.');
      expect(container.querySelector('.mgit-reviews__header button')?.getAttribute('aria-disabled')).toBe('true');
      expect(host.reviewCalls).toEqual([]);
      expect(counts.at(-1)).toBe(0);
    });

    it('says to make the first commit in a repository without commits', async () => {
      await mount(okList([]), { status: '# branch.oid (initial)\n# branch.head main\n' });

      expect(container.querySelector('.mgit-reviews__lists')?.textContent).toBe('No commits yet, make your first commit.');
    });

    it('says so when the main branch is not known, or the reviews cannot be read', async () => {
      await mount({ status: 'noMain' });
      expect(container.querySelector('.mgit-reviews__lists')?.textContent).toBe('Multi Git could not find the main branch of this repository.');

      panel?.destroy();
      container.empty();
      const { host, fake } = await mount();
      host.reviewListFails = true;
      fake.store.notifyBranchesChanged('project');
      await settle();
      expect(container.querySelector('.mgit-reviews__lists')?.textContent).toBe('Multi Git could not read the reviews of this repository.');
    });

    it('moves on to the remote that appears later (a repository that gets a remote)', async () => {
      const { fake } = await mount(okList([branch('a')]), { remotes: [] });
      expect(group('Incoming')).toBeUndefined();

      const state = fake.store.getState('project');
      if (state) state.remotes = ['origin'];
      fake.store.notifyBranchesChanged('project');
      await settle();

      expect(cardsIn('Incoming')).toHaveLength(1);
    });
  });
});
