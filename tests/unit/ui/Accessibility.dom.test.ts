// @vitest-environment jsdom
/**
 * Accessibility audit (milestone M9): the sidebar is mounted in the states that matter, and each one is checked for the things a
 * screen reader user would trip over: a control without a name, a reference to an element that is not there, two tabs selected,
 * the same id twice. Behaviour that is not about structure (dialog focus, live regions, the size of the history list) is checked
 * in the other tests of this file.
 */
import type { App } from 'obsidian';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import type { TabId } from '../../../src/constants';
import type { RepoInfo } from '../../../src/core/repo/types';
import type { ReviewBranch, ReviewList } from '../../../src/core/services/ReviewService';
import { Announcer } from '../../../src/shared/Announcer';
import { ConfirmModal } from '../../../src/ui/modals/ConfirmModal';
import { ErrorDetailsModal } from '../../../src/ui/modals/ErrorDetailsModal';
import { ReviewNoteModal } from '../../../src/ui/modals/ReviewNoteModal';
import { SwitchGuardModal } from '../../../src/ui/modals/SwitchGuardModal';
import { BUSY_ANNOUNCE_DELAY_MS, BusyAnnouncer } from '../../../src/ui/sidebar/BusyAnnouncer';
import { Sidebar } from '../../../src/ui/sidebar/Sidebar';
import type { SidebarHost } from '../../../src/ui/sidebar/SidebarHost';
import { STRINGS } from '../../../src/ui/strings';
import { NOW_SECONDS, sampleSnapshot } from '../../helpers/branchData';
import { createFakeChangesHost, type FakeChangesHost } from '../../helpers/fakeHost';
import { createFakeStore, fakeRepo, type FakeStore, statusOutput } from '../../helpers/fakeStore';
import { branchyHistory } from '../../helpers/historyData';
import { ManualScheduler } from '../../helpers/manualTime';
import { createStubApp, installObsidianDomHelpers, type Modal as StubModal } from '../../stubs/obsidian';

const settle = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));

// -- the audit ---------------------------------------------------------------------------------

/** What a screen reader would read for a node: text, minus what is hidden, with `aria-label` standing in for a subtree. */
function textOf(node: Node): string {
  if (node.nodeType === 3) return node.textContent ?? '';
  if (!(node instanceof Element) || node.getAttribute('aria-hidden') === 'true' || node.hasAttribute('hidden')) return '';
  return node.getAttribute('aria-label') ?? Array.from(node.childNodes).map(textOf).join(' ');
}

/** The accessible name of a control: `aria-label`, `aria-labelledby`, a `<label>`, or its own text. A `title` alone is not enough. */
function nameOf(el: Element): string {
  const label = el.getAttribute('aria-label')?.trim();
  if (label) return label;
  const by = el.getAttribute('aria-labelledby');
  if (by) {
    return by
      .split(/\s+/)
      .map((id) => el.ownerDocument.getElementById(id))
      .map((target) => (target ? textOf(target) : ''))
      .join(' ')
      .trim();
  }
  if (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement || el instanceof HTMLSelectElement) {
    return Array.from(el.labels ?? [])
      .map(textOf)
      .join(' ')
      .trim();
  }
  return Array.from(el.childNodes).map(textOf).join(' ').replace(/\s+/g, ' ').trim();
}

const CONTROLS = 'button, a[href], input:not([type="hidden"]), select, textarea, [role="button"], [role="tab"], [role="option"], [role="radio"], [role="checkbox"]';
const NAMED_ROLES = '[role="listbox"], [role="tablist"], [role="img"], [role="region"], [role="radiogroup"], [role="dialog"]';

/** Everything wrong with the structure under `root`, as readable sentences. Empty when it is fine. */
function audit(root: HTMLElement): string[] {
  const doc = root.ownerDocument;
  const problems: string[] = [];
  const describe = (el: Element): string => `<${el.tagName.toLowerCase()} class="${el.getAttribute('class') ?? ''}">`;
  // Hidden with the attribute or with the plugin's `mgit-hidden` class (display: none): out of the page for a screen reader too.
  const visible = (el: Element): boolean => el.closest('[hidden], .mgit-hidden') === null;

  const ids = new Map<string, number>();
  for (const el of Array.from(doc.querySelectorAll('[id]'))) ids.set(el.id, (ids.get(el.id) ?? 0) + 1);
  for (const [id, count] of ids) if (count > 1) problems.push(`id "${id}" is used ${count} times`);

  for (const el of Array.from(root.querySelectorAll(CONTROLS))) {
    if (visible(el) && nameOf(el) === '') problems.push(`no accessible name: ${describe(el)}`);
    if (el instanceof HTMLButtonElement && el.getAttribute('type') !== 'button') problems.push(`button without type="button": ${describe(el)}`);
  }
  for (const el of Array.from(root.querySelectorAll(NAMED_ROLES))) {
    if (visible(el) && nameOf(el) === '') problems.push(`role "${el.getAttribute('role') ?? ''}" without a name: ${describe(el)}`);
  }
  for (const el of Array.from(root.querySelectorAll('[tabindex]'))) {
    // A positive tabindex jumps ahead of the layout order.
    if (Number(el.getAttribute('tabindex')) > 0) problems.push(`positive tabindex: ${describe(el)}`);
  }
  for (const el of Array.from(root.querySelectorAll('[role="option"]'))) {
    if (el.closest('[role="listbox"]') === null) problems.push(`option outside a listbox: ${describe(el)}`);
  }

  for (const attribute of ['aria-controls', 'aria-labelledby', 'aria-describedby']) {
    for (const el of Array.from(root.querySelectorAll(`[${attribute}]`))) {
      for (const id of (el.getAttribute(attribute) ?? '').split(/\s+/).filter(Boolean)) {
        if (doc.getElementById(id) === null) problems.push(`${attribute}="${id}" points at nothing: ${describe(el)}`);
      }
    }
  }

  for (const list of Array.from(root.querySelectorAll('[role="tablist"]'))) {
    const tabs = Array.from(list.querySelectorAll('[role="tab"]'));
    const selected = tabs.filter((tab) => tab.getAttribute('aria-selected') === 'true');
    if (selected.length !== 1) problems.push(`${selected.length} tabs are selected (expected 1)`);
    const tabbable = tabs.filter((tab) => tab.getAttribute('tabindex') === '0');
    if (tabbable.length !== 1) problems.push(`${tabbable.length} tabs are in the tab order (expected 1)`);
    for (const tab of tabs) {
      const panel = doc.getElementById(tab.getAttribute('aria-controls') ?? '');
      if (panel?.getAttribute('role') !== 'tabpanel') problems.push(`tab "${nameOf(tab)}" does not control a tabpanel`);
      else if (panel.getAttribute('aria-labelledby') !== tab.id) problems.push(`tabpanel of "${nameOf(tab)}" is not labelled by its tab`);
      else if (panel.hidden === (tab.getAttribute('aria-selected') === 'true')) problems.push(`tabpanel of "${nameOf(tab)}" is shown or hidden the wrong way`);
    }
  }
  return problems;
}

// -- the states --------------------------------------------------------------------------------

const ALICE = { name: 'Alice Author', email: 'alice.author@example.test' };

function reviewBranch(name: string, patch: Partial<ReviewBranch> = {}): ReviewBranch {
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

const REVIEWS: ReviewList = {
  status: 'ok',
  main: 'main',
  remote: 'origin',
  me: { name: 'Rob Reviewer', email: 'rob.reviewer@example.test' },
  branches: [
    reviewBranch('feature/x'),
    reviewBranch('feature/y', { status: 'changes-requested', feedback: { sha: 'b'.repeat(40), status: 'changes-requested', text: 'Please fix the title', by: 'Rob Reviewer', at: NOW_SECONDS - 300 } }),
    reviewBranch('mine', { direction: 'outgoing' }),
    reviewBranch('done', { status: 'approved' }),
  ],
};

/** Status lines for a file with spaces and quotes, one with accents, a staged one and a new one. */
const BUSY_TREE = [
  statusOutput('feature/intro'),
  '1 M. N... 100644 100644 100644 aaaa bbbb notes/staged "quoted".md\n',
  '1 .M N... 100644 100644 100644 aaaa bbbb ünï cödé/plan 1.md\n',
  '? new file.md\n',
].join('');

describe('accessibility audit (functional plan 13, technical plan 4.2)', () => {
  let container: HTMLElement;
  let sidebar: Sidebar | null = null;

  beforeEach(() => {
    installObsidianDomHelpers();
    document.body.empty();
    container = document.createElement('div');
    document.body.appendChild(container);
  });

  afterEach(() => {
    sidebar?.destroy();
    sidebar = null;
    container.remove();
    document.body.empty();
  });

  interface Mounted {
    fake: FakeStore;
    host: FakeChangesHost;
  }

  interface Setup {
    repos?: string[];
    status?: string;
    tab?: TabId;
    branches?: boolean;
    reviews?: ReviewList;
    history?: boolean;
  }

  async function mount(setup: Setup = {}): Promise<Mounted> {
    const fake = createFakeStore((setup.repos ?? ['clients/acme', 'clients/beta']).map(fakeRepo));
    fake.status.set('clients/acme', setup.status ?? BUSY_TREE);
    if (setup.branches) fake.branches.set('clients/acme', sampleSnapshot());
    await fake.store.rescan();
    const changesHost = createFakeChangesHost();
    if (setup.reviews) changesHost.reviewList = setup.reviews;
    if (setup.history) changesHost.history.commits = branchyHistory();
    const host: SidebarHost = {
      store: fake.store,
      getActiveTab: () => setup.tab ?? 'changes',
      setActiveTab: () => undefined,
      getScanSettings: () => ({ maxDepth: 4 }),
      rescan: () => undefined,
      openSettings: () => undefined,
      openRepoFolder: (_repo: RepoInfo) => undefined,
      switchToSingleMode: () => undefined,
      ...changesHost.members,
    };
    sidebar = new Sidebar(container, host);
    await settle();
    await settle();
    return { fake, host: changesHost };
  }

  const click = (selector: string): void => {
    const el = container.querySelector<HTMLElement>(selector);
    if (!el) throw new Error(`Nothing matches ${selector}`);
    el.click();
  };

  it('has named controls, valid references, one selected tab and no duplicate ids in every state of the sidebar', async () => {
    const problems: string[] = [];
    const check = (state: string): void => {
      for (const problem of audit(document.body)) problems.push(`${state}: ${problem}`);
    };
    const reset = (): void => {
      sidebar?.destroy();
      sidebar = null;
      container.empty();
    };

    // Changes tab: staged and unstaged groups, awkward file names, the commit box; then the folder tree.
    await mount();
    check('changes, flat list');
    // The focus order follows the layout: header, tabs, panel, then the commit box at the bottom of the panel.
    const order = ['.mgit-header', '[role="tablist"]', '.mgit-panels', '.mgit-commit'].map((selector) => container.querySelector(selector));
    for (const [index, el] of order.entries()) {
      expect(el, `${['header', 'tab strip', 'panels', 'commit box'][index] ?? ''} exists`).not.toBeNull();
      const before = order[index - 1];
      if (before && el) expect(before.compareDocumentPosition(el) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    }
    click('.mgit-changes__toolbar button');
    check('changes, folder tree');
    reset();

    // The two popovers, open: the repository list (with a filter, as there are more than seven) and the branch chip.
    await mount({ repos: Array.from({ length: 9 }, (_, index) => `clients/project-${index}`).concat('clients/acme'), branches: true });
    click('[aria-label="Repository"], .mgit-selector button');
    expect(container.querySelector('[role="listbox"] [role="option"]')).not.toBeNull();
    check('repository popover');
    click('.mgit-selector button');
    click('[aria-label="Current branch"]');
    check('branch popover');
    reset();

    // Branches tab with parked changes and remote branches; History with the details of a commit open.
    await mount({ branches: true, tab: 'branches', status: statusOutput('feature/intro') });
    check('branches tab');
    reset();

    await mount({ history: true, tab: 'history', status: statusOutput('main') });
    check('history tab');
    click('.mgit-history-row');
    await settle();
    expect(container.querySelector('.mgit-commit-details')).not.toBeNull();
    check('history tab, commit details open');
    reset();

    // Reviews tab with every group, one card open.
    const { host } = await mount({ reviews: REVIEWS, tab: 'reviews', status: statusOutput('main') });
    host.reviewDetails['feature/x'] = {
      branch: 'feature/x',
      ref: 'refs/remotes/origin/feature/x',
      base: 'c'.repeat(40),
      entries: [{ sha: '1'.repeat(40), kind: 'commit', subject: 'Add the intro', author: 'Alice Author', at: NOW_SECONDS - 7200, note: null }],
      files: [{ path: 'notes/intro.md', originalPath: null, kind: 'added' }],
    };
    check('reviews tab');
    click('.mgit-review[data-branch="feature/x"] .mgit-review__toggle');
    await settle();
    check('reviews tab, card open');
    reset();

    // A merge that waits for decisions, and a network action that runs and then stalls.
    const merge = await mount({ status: `${statusOutput('main')}u UU N... 100644 100644 100644 100644 aaaa bbbb cccc notes/a.md\n` });
    merge.fake.store.setMergeContext('clients/acme', { context: 'merge', theirsLabel: 'feature/intro' });
    await settle();
    expect(container.querySelector('.mgit-conflict-banner')).not.toBeNull();
    check('conflict banner');
    merge.host.activity = { action: 'fetch', startedAt: 0, lastProgressAt: 0, stalled: false };
    merge.host.activityChanged();
    check('fetch running');
    merge.host.activity = { action: 'fetch', startedAt: 0, lastProgressAt: 0, stalled: true };
    merge.host.activityChanged();
    check('fetch stalled');
    reset();

    // The messages that replace the sidebar.
    const missing = createFakeStore([]);
    missing.git.check = { ok: false, path: null, version: null, error: 'Git was not found.' };
    await missing.store.rescan();
    const stateHost = createFakeChangesHost();
    sidebar = new Sidebar(container, {
      store: missing.store,
      getActiveTab: () => 'changes',
      setActiveTab: () => undefined,
      getScanSettings: () => ({ maxDepth: 4 }),
      rescan: () => undefined,
      openSettings: () => undefined,
      openRepoFolder: () => undefined,
      switchToSingleMode: () => undefined,
      ...stateHost.members,
    });
    check('git not found');

    expect(problems).toEqual([]);
  });

  it('has named controls, valid references and no duplicate ids in the dialogs, and the audit itself notices a broken page', () => {
    const app = createStubApp() as unknown as App;
    const open = (modal: { open(): void }): StubModal => {
      const stub = modal as unknown as StubModal;
      document.body.appendChild(stub.contentEl);
      modal.open();
      return stub;
    };
    const dialogs = [
      open(new ConfirmModal(app, { title: 'Discard?', message: 'Sure?', items: ['a.md'], confirmLabel: 'Discard', rememberLabel: 'Do not ask again', destructive: true })),
      open(new ReviewNoteModal(app, { mode: 'changes', branch: 'feature/x', remote: 'origin' })),
      open(new SwitchGuardModal(app, { changeCount: 2, from: 'main', to: 'feature/x' } as never)),
      open(new ErrorDetailsModal(app, { summary: 'It failed', command: 'git push', output: 'rejected' })),
    ];
    for (const dialog of dialogs) expect(audit(dialog.contentEl)).toEqual([]);

    // The audit is only worth something if it fails on a page with the faults it looks for.
    const broken = document.createElement('div');
    broken.createEl('button');
    const tabs = broken.createDiv({ attr: { role: 'tablist' } });
    tabs.createEl('button', { text: 'T', attr: { role: 'tab', 'aria-selected': 'true', 'aria-controls': 'nowhere' } });
    tabs.createEl('button', { text: 'U', attr: { role: 'tab', 'aria-selected': 'true' } });
    broken.createEl('i', { attr: { id: 'x' } });
    broken.createEl('i', { attr: { id: 'x' } });
    document.body.appendChild(broken);
    expect(audit(broken)).toEqual(
      expect.arrayContaining([
        expect.stringContaining('no accessible name'),
        expect.stringContaining('2 tabs are selected'),
        expect.stringContaining('points at nothing'),
        expect.stringContaining('used 2 times'),
      ]),
    );
  });

  it('moves the focus into a dialog, keeps Tab inside it, and gives the focus back to the control that opened it', () => {
    const app = createStubApp() as unknown as App;
    const trigger = document.body.createEl('button', { text: 'Open', attr: { type: 'button' } });
    trigger.focus();

    const modal = new SwitchGuardModal(app, { changeCount: 2, from: 'main', to: 'feature/x' } as never);
    const stub = modal as unknown as StubModal;
    document.body.appendChild(stub.contentEl);
    void modal.prompt();

    const buttons = Array.from(stub.contentEl.querySelectorAll('button'));
    const [first, last] = [buttons[0], buttons[buttons.length - 1]];
    expect(buttons.length).toBeGreaterThan(2);
    expect(document.activeElement).toBe(first);

    // Tab on the last control wraps to the first; Shift+Tab on the first wraps to the last; elsewhere the browser decides.
    last?.focus();
    expect(stub.scope.press('Tab', new KeyboardEvent('keydown', { key: 'Tab' }))).toBe(false);
    expect(document.activeElement).toBe(first);
    expect(stub.scope.press('Tab', new KeyboardEvent('keydown', { key: 'Tab', shiftKey: true }))).toBe(false);
    expect(document.activeElement).toBe(last);
    buttons[1]?.focus();
    expect(stub.scope.press('Tab', new KeyboardEvent('keydown', { key: 'Tab' }))).toBeUndefined();

    // Escape closes the dialog, and the focus goes back where it was.
    stub.scope.press('Escape');
    expect(stub.isOpen).toBe(false);
    expect(document.activeElement).toBe(trigger);
  });

  it('closes a popover on Escape and gives the focus back to its button', async () => {
    await mount({ branches: true });
    const chip = container.querySelector<HTMLButtonElement>('[aria-label="Current branch"]');
    chip?.click();
    expect(chip?.getAttribute('aria-expanded')).toBe('true');
    expect(chip?.getAttribute('aria-controls')).toBe(container.querySelector('[role="dialog"]')?.id);
    expect(container.contains(document.activeElement) && document.activeElement !== chip).toBe(true);

    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    expect(chip?.getAttribute('aria-expanded')).toBe('false');
    expect(document.activeElement).toBe(chip);
  });

  it('sets the position and the size of a history row, tells failures as alerts, and keeps the "last fetched" text out of a live region', async () => {
    const { host } = await mount({ history: true, tab: 'history', status: statusOutput('main') });
    const rows = Array.from(container.querySelectorAll('.mgit-history-row'));
    expect(rows.map((row) => [row.getAttribute('aria-posinset'), row.getAttribute('aria-setsize')])).toEqual([
      ['1', '6'],
      ['2', '6'],
      ['3', '6'],
      ['4', '6'],
      ['5', '6'],
      ['6', '6'],
    ]);
    expect(container.querySelector('.mgit-history__list')?.getAttribute('role')).toBe('listbox');
    expect(container.querySelector('.mgit-history__list')?.getAttribute('aria-label')).toBeTruthy();

    // A failed read is an alert, a read in progress is only a status.
    sidebar?.destroy();
    container.empty();
    host.history.pagesFail = true;
    const failing = createFakeStore([fakeRepo('clients/acme')]);
    await failing.store.rescan();
    sidebar = new Sidebar(container, {
      store: failing.store,
      getActiveTab: () => 'history',
      setActiveTab: () => undefined,
      getScanSettings: () => ({ maxDepth: 4 }),
      rescan: () => undefined,
      openSettings: () => undefined,
      openRepoFolder: () => undefined,
      switchToSingleMode: () => undefined,
      ...host.members,
    });
    await settle();
    await settle();
    expect(container.querySelector('.mgit-history__message [role="alert"]')?.textContent).toBe(STRINGS.history.readFailed);
    expect(container.querySelector('.mgit-reviews__fetched')?.getAttribute('role')).toBeNull();
  });
});

// -- live regions ------------------------------------------------------------------------------

describe('live regions (technical plan 4.2)', () => {
  beforeEach(() => {
    installObsidianDomHelpers();
    document.body.empty();
  });

  it('joins messages that arrive together into one polite announcement and does not repeat one', () => {
    const clock = new ManualScheduler();
    const announcer = new Announcer(clock, () => document);

    announcer.announce('Fetched from origin.');
    announcer.announce('Fetched from origin.');
    announcer.announce('Pushed main.');
    expect(document.querySelector('.mgit-announcer')).toBeNull();

    clock.advance(200);
    const region = document.querySelector('.mgit-announcer');
    expect(region?.getAttribute('aria-live')).toBe('polite');
    expect(region?.getAttribute('role')).toBe('status');
    expect(region?.textContent).toBe('Fetched from origin. Pushed main.');

    // The text goes away after a while, so the same message later is announced again.
    clock.advance(6_000);
    expect(region?.textContent).toBe('');
    announcer.announce('Pushed main.');
    clock.advance(200);
    expect(region?.textContent).toBe('Pushed main.');

    announcer.destroy();
    expect(document.querySelector('.mgit-announcer')).toBeNull();
  });

  it('announces a long operation once, a short one never, and does not repeat itself when the label changes', async () => {
    const clock = new ManualScheduler();
    const fake = createFakeStore([fakeRepo('clients/acme')]);
    await fake.store.rescan();
    const changesHost = createFakeChangesHost();
    const said: string[] = [];
    const announcer = new BusyAnnouncer({ store: fake.store, sync: changesHost.members.sync, announce: (message) => said.push(message) }, clock);

    // A short operation: nothing.
    changesHost.activity = { action: 'fetch', startedAt: 0, lastProgressAt: 0, stalled: false };
    changesHost.activityChanged();
    clock.advance(BUSY_ANNOUNCE_DELAY_MS - 100);
    changesHost.activity = null;
    changesHost.activityChanged();
    clock.advance(BUSY_ANNOUNCE_DELAY_MS);
    expect(said).toEqual([]);

    // A long one: said once, also when it goes on and stalls.
    changesHost.activity = { action: 'pull', startedAt: 0, lastProgressAt: 0, stalled: false };
    changesHost.activityChanged();
    clock.advance(BUSY_ANNOUNCE_DELAY_MS + 100);
    changesHost.activity = { action: 'pull', startedAt: 0, lastProgressAt: 0, stalled: true };
    changesHost.activityChanged();
    clock.advance(BUSY_ANNOUNCE_DELAY_MS * 3);
    expect(said).toEqual(['Pulling changes...']);

    announcer.destroy();
  });
});
