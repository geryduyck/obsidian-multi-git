import { mkdirSync } from 'node:fs';

import { describe, expect, it, vi } from 'vitest';

import type { DiscoveryResult } from '../../../src/core/discovery/RepoDiscovery';
import { GitError } from '../../../src/core/git/errors';
import type { GitCheck } from '../../../src/core/git/GitEnvironment';
import { type GitCommandRunner,GitRunner } from '../../../src/core/git/GitRunner';
import { parseStatusSummary, STATUS_SUMMARY_ARGS } from '../../../src/core/git/statusSummary';
import { RepoStore, type RepoStoreEvents, type RepoStoreOptions } from '../../../src/core/repo/RepoStore';
import { hasRemote, type RepoInfo, type RepoState } from '../../../src/core/repo/types';
import { sandboxRunnerConfig } from '../../helpers/fakeGit';
import { commitFile, createSandbox, setIdentity } from '../../helpers/gitFixtures';
import { ManualScheduler } from '../../helpers/manualTime';

const GIT_OK: GitCheck = { ok: true, path: '/usr/bin/git', version: '2.50.0', error: null };

const repo = (vaultPath: string): RepoInfo => ({ id: vaultPath, name: vaultPath.split('/').pop() ?? vaultPath, vaultPath, absPath: `/vault/${vaultPath}` });

const CLEAN = '# branch.oid 1111111111111111111111111111111111111111\n# branch.head main\n# branch.upstream origin/main\n# branch.ab +0 -0\n';
const DIRTY = `${CLEAN}1 .M N... 100644 100644 100644 aaaa bbbb notes/plan.md\n`;

describe('parseStatusSummary', () => {
  it('reads the branch and a clean tree', () => {
    expect(parseStatusSummary(CLEAN)).toEqual({ branch: 'main', detached: false, detachedAt: null, noCommits: false, dirty: false });
  });

  it('sees uncommitted changes of every kind: modified, renamed and conflicted entries', () => {
    expect(parseStatusSummary(DIRTY).dirty).toBe(true);
    expect(parseStatusSummary(`${CLEAN}2 R. N... 100644 100644 100644 a b R100 new.md\told.md\n`).dirty).toBe(true);
    expect(parseStatusSummary(`${CLEAN}u UU N... 100644 100644 100644 100644 a b c notes/plan.md\n`).dirty).toBe(true);
  });

  it('reads a repository without commits', () => {
    const summary = parseStatusSummary('# branch.oid (initial)\n# branch.head main\n');

    expect(summary).toEqual({ branch: 'main', detached: false, detachedAt: null, noCommits: true, dirty: false });
  });

  it('reads a detached HEAD with the short commit id', () => {
    const summary = parseStatusSummary('# branch.oid abcdef0123456789abcdef0123456789abcdef01\n# branch.head (detached)\n');

    expect(summary).toEqual({ branch: null, detached: true, detachedAt: 'abcdef0', noCommits: false, dirty: false });
  });

  it('keeps a branch name that contains slashes and unusual characters whole', () => {
    expect(parseStatusSummary('# branch.oid 1\n# branch.head feature/ünï-1_x\n').branch).toBe('feature/ünï-1_x');
  });
});

describe('parseStatusSummary against real git', () => {
  it('reports branch, dirty flag and unborn branch for real repositories', async () => {
    const sandbox = createSandbox();
    const dir = sandbox.path('repo');
    mkdirSync(dir);
    sandbox.git(dir, 'init');
    setIdentity(sandbox, dir, { name: 'T', email: 't@example.test' });
    const runner = new GitRunner(dir, () => sandboxRunnerConfig(sandbox));

    expect(parseStatusSummary(await runner.read(STATUS_SUMMARY_ARGS))).toMatchObject({ branch: 'main', noCommits: true, dirty: false });

    commitFile(sandbox, dir, 'a.md', 'one', 'first');
    expect(parseStatusSummary(await runner.read(STATUS_SUMMARY_ARGS))).toMatchObject({ branch: 'main', noCommits: false, dirty: false });

    sandbox.writeFile(dir, 'a.md', 'two');
    expect(parseStatusSummary(await runner.read(STATUS_SUMMARY_ARGS))).toMatchObject({ dirty: true });

    sandbox.git(dir, 'checkout', '--detach');
    expect(parseStatusSummary(await runner.read(STATUS_SUMMARY_ARGS))).toMatchObject({ branch: null, detached: true });
  });
});

// ---------------------------------------------------------------------------------------------

interface Harness {
  store: RepoStore;
  /** Result the next scan returns. */
  discovery: { result: DiscoveryResult | Error };
  git: { check: GitCheck };
  /** Output of `git status` per repository id. */
  statusOutput: Map<string, string>;
  runners: Map<string, GitCommandRunner & { reads: string[][] }>;
  clock: { now: number };
  events: { name: keyof RepoStoreEvents; payload?: unknown }[];
  persistedSelection: { id: string | null };
}

function createHarness(options: Partial<RepoStoreOptions> = {}): Harness {
  const discovery: Harness['discovery'] = { result: { status: 'ok', repos: [repo('a'), repo('b'), repo('c')] } };
  const git = { check: GIT_OK };
  const statusOutput = new Map<string, string>();
  const runners = new Map<string, GitCommandRunner & { reads: string[][] }>();
  const clock = { now: 1_000 };
  const persistedSelection: Harness['persistedSelection'] = { id: null };

  const store = new RepoStore({
    checkGit: () => Promise.resolve(git.check),
    discover: () => (discovery.result instanceof Error ? Promise.reject(discovery.result) : Promise.resolve(discovery.result)),
    createRunner: (info) => {
      const reads: string[][] = [];
      const runner = {
        reads,
        raw: () => Promise.resolve(''),
        read: (args: readonly string[]) => {
          reads.push([...args]);
          if (args[0] === 'remote') return Promise.resolve('origin\n');
          if (args[0] === 'rev-parse' || args[0] === 'symbolic-ref') return Promise.resolve('');
          const output = statusOutput.get(info.id) ?? CLEAN;
          return Promise.resolve(args.includes('-z') ? output.replace(/\n/g, '\0') : output);
        },
      };
      runners.set(info.id, runner);
      return runner;
    },
    getInitialSelectedId: () => persistedSelection.id,
    now: () => clock.now,
    ...options,
  });

  const events: Harness['events'] = [];
  const names: (keyof RepoStoreEvents)[] = ['reposChanged', 'selectionChanged', 'statusChanged', 'busyChanged', 'repoDisappeared'];
  for (const name of names) {
    store.on(name, ((payload?: unknown) => {
      events.push({ name, payload });
    }));
  }
  return { store, discovery, git, statusOutput, runners, clock, events, persistedSelection };
}

const names = (events: Harness['events']): string[] => events.map((event) => event.name);

describe('RepoStore scanning', () => {
  it('starts idle, then becomes ready with the first repository selected', async () => {
    const h = createHarness();
    expect(h.store.phase).toBe('idle');
    expect(h.store.selectedRepoId).toBeNull();

    await h.store.rescan();

    expect(h.store.phase).toBe('ready');
    expect(h.store.repos.map((r) => r.id)).toEqual(['a', 'b', 'c']);
    expect(h.store.selectedRepoId).toBe('a');
    expect(h.store.selectedRepo?.name).toBe('a');
    expect(names(h.events)).toEqual(['reposChanged', 'selectionChanged']);
    expect(h.events[1]?.payload).toBe('a');
  });

  it('restores the repository that was selected in an earlier session', async () => {
    const h = createHarness();
    h.persistedSelection.id = 'b';
    const store = new RepoStore({
      checkGit: () => Promise.resolve(GIT_OK),
      discover: () => Promise.resolve({ status: 'ok', repos: [repo('a'), repo('b')] }),
      createRunner: () => ({ raw: () => Promise.resolve(''), read: () => Promise.resolve(CLEAN) }),
      getInitialSelectedId: () => 'b',
    });

    await store.rescan();

    expect(store.selectedRepoId).toBe('b');
  });

  it('falls back quietly to the first repository when the remembered one no longer exists', async () => {
    const h = createHarness();
    h.persistedSelection.id = 'gone';
    const store = new RepoStore({
      checkGit: () => Promise.resolve(GIT_OK),
      discover: () => Promise.resolve({ status: 'ok', repos: [repo('a'), repo('b')] }),
      createRunner: () => ({ raw: () => Promise.resolve(''), read: () => Promise.resolve(CLEAN) }),
      getInitialSelectedId: () => 'gone',
    });
    const disappeared = vi.fn();
    store.on('repoDisappeared', disappeared);

    await store.rescan();

    expect(store.selectedRepoId).toBe('a');
    expect(disappeared).not.toHaveBeenCalled();
  });

  it('keeps the selection across a rescan, and does not announce a change when nothing changed', async () => {
    const h = createHarness();
    await h.store.rescan();
    h.store.select('b');
    h.events.length = 0;

    await h.store.rescan();

    expect(h.store.selectedRepoId).toBe('b');
    expect(h.events).toEqual([]);
  });

  it('selects the first repository and announces it when the selected repository disappears', async () => {
    const h = createHarness();
    await h.store.rescan();
    h.store.select('b');
    h.events.length = 0;
    h.discovery.result = { status: 'ok', repos: [repo('a'), repo('c')] };

    await h.store.rescan();

    expect(h.store.selectedRepoId).toBe('a');
    expect(names(h.events)).toEqual(['reposChanged', 'selectionChanged', 'repoDisappeared']);
    expect(h.events[2]?.payload).toEqual({ id: 'b', name: 'b', fallbackId: 'a' });
    expect(h.store.getState('b')).toBeUndefined();
  });

  it('ignores a selection of an unknown repository', async () => {
    const h = createHarness();
    await h.store.rescan();
    h.events.length = 0;

    h.store.select('nope');
    h.store.select('a');

    expect(h.store.selectedRepoId).toBe('a');
    expect(h.events).toEqual([]);
  });

  it.each<[string, DiscoveryResult]>([
    ['rootIsRepo', { status: 'rootIsRepo' }],
    ['singleNotRepo', { status: 'singleNotRepo', path: 'clients/acme' }],
    ['noRepos', { status: 'ok', repos: [] }],
  ])('shows the %s state with no repositories and no selection', async (phase, result) => {
    const h = createHarness();
    await h.store.rescan();
    h.discovery.result = result;

    await h.store.rescan();

    expect(h.store.phase).toBe(phase);
    expect(h.store.repos).toEqual([]);
    expect(h.store.selectedRepoId).toBeNull();
  });

  it('remembers the folder of the single-mode error and recovers when the problem is fixed', async () => {
    const h = createHarness();
    h.discovery.result = { status: 'singleNotRepo', path: 'clients/acme' };
    await h.store.rescan();
    expect(h.store.singlePath).toBe('clients/acme');

    h.discovery.result = { status: 'ok', repos: [repo('clients/acme')] };
    await h.store.rescan();

    expect(h.store.phase).toBe('ready');
    expect(h.store.selectedRepoId).toBe('clients/acme');
  });

  it('shows the gitMissing state with the reason, and does not scan without git', async () => {
    const discover = vi.fn(() => Promise.resolve<DiscoveryResult>({ status: 'ok', repos: [repo('a')] }));
    const h = createHarness({ discover });
    h.git.check = { ok: false, path: null, version: null, error: 'Git was not found in any folder on the search path.' };

    await h.store.rescan();

    expect(h.store.phase).toBe('gitMissing');
    expect(h.store.gitCheck?.error).toMatch(/not found/);
    expect(discover).not.toHaveBeenCalled();
  });

  it('shows scanFailed with the message when the scan itself throws', async () => {
    const h = createHarness();
    h.discovery.result = new Error('EACCES: permission denied');

    await h.store.rescan();

    expect(h.store.phase).toBe('scanFailed');
    expect(h.store.errorMessage).toBe('EACCES: permission denied');
  });

  it('runs one more scan when a rescan is requested during a scan, and resolves after it', async () => {
    let calls = 0;
    const gate: { release: () => void } = { release: () => undefined };
    const h = createHarness({
      discover: async () => {
        calls += 1;
        if (calls === 1) await new Promise<void>((resolve) => (gate.release = resolve));
        return { status: 'ok', repos: calls === 1 ? [repo('a')] : [repo('a'), repo('b')] };
      },
    });

    const first = h.store.rescan();
    await Promise.resolve();
    const second = h.store.rescan();
    expect(h.store.scanning).toBe(true);
    gate.release();
    await Promise.all([first, second]);

    expect(calls).toBe(2);
    expect(h.store.repos.map((r) => r.id)).toEqual(['a', 'b']);
    expect(h.store.scanning).toBe(false);
  });
});

describe('RepoStore summaries', () => {
  it('loads the light summary with the documented command and tells listeners', async () => {
    const h = createHarness();
    await h.store.rescan();
    h.events.length = 0;
    h.statusOutput.set('a', DIRTY);

    const summary = await h.store.loadSummary('a');

    expect(summary).toMatchObject({ branch: 'main', dirty: true });
    expect(h.runners.get('a')?.reads[0]).toEqual(['status', '--porcelain=v2', '--branch', '-uno']);
    expect(h.store.getState('a')?.summary?.dirty).toBe(true);
    expect(names(h.events)).toEqual(['statusChanged']);
  });

  it('serves a second request from a short cache, until it expires or is forced', async () => {
    const h = createHarness();
    await h.store.rescan();

    await h.store.loadSummary('a');
    await h.store.loadSummary('a');
    expect(h.runners.get('a')?.reads).toHaveLength(1);

    h.clock.now += 6_000;
    await h.store.loadSummary('a');
    expect(h.runners.get('a')?.reads).toHaveLength(2);

    await h.store.loadSummary('a', { force: true });
    expect(h.runners.get('a')?.reads).toHaveLength(3);
  });

  it('shares one git call between concurrent requests', async () => {
    const h = createHarness();
    await h.store.rescan();

    await Promise.all([h.store.loadSummary('a'), h.store.loadSummary('a'), h.store.loadSummary('a', { force: true })]);

    expect(h.runners.get('a')?.reads).toHaveLength(1);
  });

  it('loads the summaries of all repositories for the dropdown', async () => {
    const h = createHarness();
    await h.store.rescan();
    h.statusOutput.set('b', DIRTY);

    await h.store.loadSummaries();

    expect(h.store.getState('a')?.summary?.dirty).toBe(false);
    expect(h.store.getState('b')?.summary?.dirty).toBe(true);
    expect(h.store.getState('c')?.summary?.branch).toBe('main');
  });

  it('keeps the earlier summary and records the error kind when git fails', async () => {
    // A repository that git cannot work in any more also asks for a rescan: it must not use the timers of the window here.
    const h = createHarness({ scheduler: new ManualScheduler() });
    await h.store.rescan();
    await h.store.loadSummary('a');
    h.runners.get('a')!.read = () => Promise.reject(new GitError('notARepo', 'fatal: not a git repository'));

    await h.store.loadSummary('a', { force: true });

    expect(h.store.getState('a')?.summary?.branch).toBe('main');
    expect(h.store.getState('a')?.summaryError).toBe('notARepo');
  });

  it('refreshes the selected repository: summary and remotes', async () => {
    const h = createHarness();
    await h.store.rescan();

    await h.store.refreshSelected();

    const state = h.store.getState('a') as RepoState;
    expect(state.summary?.branch).toBe('main');
    expect(state.remotes).toEqual(['origin']);
    expect(hasRemote(state, 'origin')).toBe(true);
    expect(hasRemote(state, 'upstream')).toBe(false);
    expect(hasRemote({ ...state, remotes: null }, 'origin')).toBeNull();
  });
});

describe('RepoStore contexts', () => {
  it('gives each repository its own queue and reports the busy label through the store', async () => {
    const h = createHarness();
    await h.store.rescan();
    h.events.length = 0;
    const context = h.store.context('a');
    const other = h.store.context('b');

    expect(context).toBeDefined();
    expect(h.store.context('a')).toBe(context);
    expect(context?.queue).not.toBe(other?.queue);

    const done = context?.queue.run('Committing', () => Promise.resolve());
    expect(h.store.getState('a')?.busyLabel).toBe('Committing');
    await done;

    expect(h.store.getState('a')?.busyLabel).toBeNull();
    expect(h.events.filter((e) => e.name === 'busyChanged').map((e) => e.payload)).toEqual(['a', 'a']);
    expect(h.store.context('unknown')).toBeUndefined();
  });
});
