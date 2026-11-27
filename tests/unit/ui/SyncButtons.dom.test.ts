// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import type { SyncActivity } from '../../../src/core/services/SyncService';
import { AheadBehind } from '../../../src/ui/sidebar/AheadBehind';
import { SyncButtons } from '../../../src/ui/sidebar/SyncButtons';
import { createFakeChangesHost, type FakeChangesHost } from '../../helpers/fakeHost';
import { createFakeStore, fakeRepo, type FakeStore } from '../../helpers/fakeStore';
import { installObsidianDomHelpers } from '../../stubs/obsidian';

const ID = 'project';
const NOW = 1_700_000_000_000;
const OID = '1'.repeat(40);

/** What `git status --porcelain=v2 --branch` says for a branch with an upstream and `+ahead -behind`. */
function tracking(ahead: number, behind: number, branch = 'main'): string {
  return `# branch.oid ${OID}\n# branch.head ${branch}\n# branch.upstream origin/${branch}\n# branch.ab +${ahead} -${behind}\n`;
}

function activity(patch: Partial<SyncActivity> = {}): SyncActivity {
  return { action: 'fetch', startedAt: NOW, lastProgressAt: NOW, stalled: false, ...patch };
}

describe('SyncButtons (functional plan 5 and 8)', () => {
  let container: HTMLElement;
  let buttons: SyncButtons | null = null;

  beforeEach(() => {
    installObsidianDomHelpers();
    container = document.createElement('div');
    document.body.appendChild(container);
  });

  afterEach(() => {
    buttons?.destroy();
    buttons = null;
    container.remove();
  });

  async function mount(options: { status?: string; refresh?: boolean } = {}): Promise<{ fake: FakeStore; host: FakeChangesHost }> {
    const fake = createFakeStore([fakeRepo(ID)]);
    if (options.status !== undefined) fake.status.set(ID, options.status);
    await fake.store.rescan();
    if (options.refresh !== false) await fake.store.refreshSelected();
    const host = createFakeChangesHost();
    buttons = new SyncButtons(container, { store: fake.store, ...host.members }, { onRefresh: () => undefined, onMenu: () => undefined });
    return { fake, host };
  }

  const group = (): HTMLButtonElement[] => Array.from(container.querySelectorAll<HTMLButtonElement>('.mgit-sync__group .mgit-icon-button'));
  const state = (index: number): { label: string; disabled: boolean; title: string; spinning: boolean; icon: string } => {
    const button = group()[index] as HTMLButtonElement;
    return {
      label: button.querySelector('.mgit-icon-button__label')?.textContent ?? '',
      disabled: button.getAttribute('aria-disabled') === 'true',
      title: button.getAttribute('title') ?? '',
      spinning: button.classList.contains('mgit-icon-button--spinning'),
      icon: button.querySelector('.mgit-icon-button__icon')?.getAttribute('data-icon') ?? '',
    };
  };

  it('has Fetch, Pull and Push switched on when the repository has a remote, with their tooltips', async () => {
    await mount();

    expect([0, 1, 2].map((index) => state(index).label)).toEqual(['Fetch', 'Pull', 'Push']);
    expect([0, 1, 2].map((index) => state(index).disabled)).toEqual([false, false, false]);
    expect(state(0).title).toBe('Check the shared copy for news without changing your files');
    expect(state(1).title).toBe("Bring colleagues' changes into your branch");
    expect(state(2).title).toBe('Send your save points to the shared copy');
  });

  it('runs Fetch, Pull and Push for the selected repository when they are clicked', async () => {
    const { host } = await mount();

    for (const button of group()) button.click();

    expect(host.syncCalls).toEqual([`fetch:${ID}`, `pull:${ID}`, `push:${ID}`]);
  });

  it('switches all three off with "This repository has no remote" when there is none', async () => {
    const { fake, host } = await mount();
    const repoState = fake.store.getState(ID);
    if (repoState) repoState.remotes = [];
    fake.store.notifyBranchesChanged(ID);

    for (const index of [0, 1, 2]) {
      expect(state(index).disabled).toBe(true);
      expect(state(index).title).toBe('This repository has no remote');
    }
    group()[0]?.click();
    expect(host.syncCalls).toEqual([]);
  });

  it('is switched off while it is not known yet whether there is a remote', async () => {
    await mount({ refresh: false });

    expect(state(0).disabled).toBe(true);
    expect(state(0).title).toBe('Checking the shared copy...');
  });

  it('is switched off while another operation runs, and says which one, then comes back', async () => {
    const { fake } = await mount();
    let finish: () => void = () => undefined;
    const running = fake.store.context(ID)?.queue.run('Committing', () => new Promise<void>((resolve) => { finish = resolve; }));

    for (const index of [0, 1, 2]) {
      expect(state(index).disabled).toBe(true);
      expect(state(index).title).toBe('Please wait, this is still running: Committing');
    }

    finish();
    await running;
    expect(state(0).disabled).toBe(false);
  });

  it('shows a spinner on the button of the action that runs, switched off with its own tooltip', async () => {
    const { fake, host } = await mount();
    let finish: () => void = () => undefined;
    const running = fake.store.context(ID)?.queue.run('Pulling changes', () => new Promise<void>((resolve) => { finish = resolve; }));
    host.activity = activity({ action: 'pull' });
    host.activityChanged();

    expect(state(1)).toMatchObject({ spinning: true, disabled: true, title: 'Pulling changes...', icon: 'loader', label: 'Pull' });
    expect(group()[1]?.getAttribute('aria-busy')).toBe('true');
    // The others wait with the name of the operation that holds them.
    expect(state(0)).toMatchObject({ spinning: false, disabled: true, title: 'Please wait, this is still running: Pulling changes' });

    host.activity = null;
    host.activityChanged();
    finish();
    await running;
    expect(state(1)).toMatchObject({ spinning: false, disabled: false, icon: 'download' });
    expect(group()[1]?.getAttribute('aria-busy')).toBeNull();
  });

  it('turns the running button into "Cancel" once git has shown no progress for a while, and Cancel stops that action', async () => {
    const { host } = await mount();
    host.activity = activity({ action: 'fetch', stalled: true });
    host.activityChanged();

    expect(state(0)).toMatchObject({ label: 'Cancel', icon: 'x', disabled: false, spinning: false });
    expect(state(0).title).toBe('The shared copy has not answered for a while. Stop waiting for it.');

    group()[0]?.click();

    const { syncCalls } = host;
    expect(syncCalls).toEqual([`cancel:${ID}`]);
  });

  it('does not react to a click on a button that runs and has not stalled', async () => {
    const { host } = await mount();
    host.activity = activity({ action: 'push' });
    host.activityChanged();

    group()[2]?.click();

    expect(host.syncCalls).toEqual([]);
  });

  it('on a detached HEAD Pull and Push are switched off and Fetch still works', async () => {
    await mount({ status: `# branch.oid ${OID}\n# branch.head (detached)\n` });

    expect(state(0).disabled).toBe(false);
    expect(state(1)).toMatchObject({ disabled: true, title: 'You are not on a branch' });
    expect(state(2)).toMatchObject({ disabled: true, title: 'You are not on a branch' });
  });

  it('before the first commit Push is switched off', async () => {
    await mount({ status: '# branch.oid (initial)\n# branch.head main\n' });

    expect(state(2)).toMatchObject({ disabled: true, title: 'Make your first commit before you push' });
    expect(state(0).disabled).toBe(false);
  });

  it('while conflicts wait for a decision Pull is switched off', async () => {
    await mount({ status: `${tracking(0, 1)}u UU N... 100644 100644 100644 100644 ${OID} ${OID} ${OID} README.md\n` });

    expect(state(1)).toMatchObject({ disabled: true, title: 'Resolve the conflicts before you pull' });
    expect(state(2).disabled).toBe(false);
  });

  it('while parked changes that came back wait to be finished, Pull is switched off even when every file is decided', async () => {
    const { fake } = await mount({ status: tracking(0, 1) });
    expect(state(1).disabled).toBe(false);

    fake.store.setParkedRestore(ID, { branch: 'main', sha: 'abc', files: ['README.md'] });

    expect(state(1)).toMatchObject({ disabled: true, title: 'Resolve the conflicts before you pull' });
  });

  it('follows the selected repository: a repository without a remote switches the buttons off', async () => {
    const { fake } = await mount();
    expect(state(0).disabled).toBe(false);

    const repoState = fake.store.getState(ID);
    if (repoState) repoState.remotes = [];
    fake.store.notifyBranchesChanged(ID);

    expect(state(0).disabled).toBe(true);
  });
});

describe('AheadBehind: the counters next to the branch chip (functional plan 5)', () => {
  let container: HTMLElement;
  let counters: AheadBehind | null = null;
  const clock = { now: NOW };

  beforeEach(() => {
    installObsidianDomHelpers();
    clock.now = NOW;
    container = document.createElement('div');
    document.body.appendChild(container);
  });

  afterEach(() => {
    counters?.destroy();
    counters = null;
    container.remove();
  });

  async function mount(status: string, lastFetchedAt: number | null = null): Promise<FakeStore> {
    const fake = createFakeStore([fakeRepo(ID)]);
    fake.status.set(ID, status);
    await fake.store.rescan();
    await fake.store.refreshStatus(ID);
    if (lastFetchedAt !== null) await fake.store.refreshLastFetched(ID, lastFetchedAt);
    counters = new AheadBehind(container, { store: fake.store }, () => clock.now);
    return fake;
  }

  const el = (): HTMLElement => container.querySelector<HTMLElement>('.mgit-counters') as HTMLElement;
  const numbers = (): string[] => Array.from(container.querySelectorAll('.mgit-counters__count')).map((node) => node.textContent ?? '');

  it('shows the commits that wait on the shared copy and the ones that wait to be pushed', async () => {
    await mount(tracking(1, 2));

    expect(el().classList.contains('mgit-hidden')).toBe(false);
    expect(numbers()).toEqual(['2', '1']);
    expect(container.querySelector('.mgit-counters__item--incoming [data-icon]')?.getAttribute('data-icon')).toBe('arrow-down');
    expect(container.querySelector('.mgit-counters__item--outgoing [data-icon]')?.getAttribute('data-icon')).toBe('arrow-up');
  });

  it('says in words what they mean and when the shared copy was fetched: "2 incoming, 1 outgoing since last fetch (fetched 10 minutes ago)"', async () => {
    await mount(tracking(1, 2), NOW - 10 * 60_000);

    expect(el().getAttribute('title')).toBe('2 incoming, 1 outgoing since last fetch (fetched 10 minutes ago)');
    expect(el().getAttribute('aria-label')).toBe('2 incoming, 1 outgoing since last fetch (fetched 10 minutes ago)');
  });

  it('leaves out what is zero, and says so when nothing is waiting', async () => {
    await mount(tracking(0, 3), NOW - 60_000);
    expect(el().getAttribute('title')).toBe('3 incoming since last fetch (fetched 1 minute ago)');
    counters?.destroy();

    await mount(tracking(0, 0), NOW - 2 * 3_600_000);
    expect(el().getAttribute('title')).toBe('Nothing incoming or outgoing since last fetch (fetched 2 hours ago)');
    expect(numbers()).toEqual(['0', '0']);
    expect(container.querySelectorAll('.mgit-counters__item--zero')).toHaveLength(2);
  });

  it('does not say when it was fetched when that is not known', async () => {
    await mount(tracking(1, 0));

    expect(el().getAttribute('title')).toBe('1 outgoing since last fetch');
  });

  it('is hidden when the branch has no upstream, or its upstream is gone', async () => {
    await mount(`# branch.oid ${OID}\n# branch.head feature/x\n`);
    expect(el().classList.contains('mgit-hidden')).toBe(true);
    counters?.destroy();

    await mount(`# branch.oid ${OID}\n# branch.head feature/x\n# branch.upstream origin/feature/x\n`);
    expect(el().classList.contains('mgit-hidden')).toBe(true);
  });

  it('follows the status, and the time in the tooltip is worked out again when the pointer arrives', async () => {
    const fake = await mount(tracking(0, 0), NOW - 60_000);
    expect(el().getAttribute('title')).toBe('Nothing incoming or outgoing since last fetch (fetched 1 minute ago)');

    clock.now = NOW + 59 * 60_000;
    el().dispatchEvent(new Event('mouseenter'));
    expect(el().getAttribute('title')).toBe('Nothing incoming or outgoing since last fetch (fetched 1 hour ago)');

    fake.status.set(ID, tracking(4, 0));
    await fake.store.refreshStatus(ID);
    expect(numbers()).toEqual(['0', '4']);
  });
});
