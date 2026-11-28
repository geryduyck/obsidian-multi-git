import { describe, expect, it } from 'vitest';

import { GitError } from '../../../src/core/git/errors';
import type { GitCommandRunner } from '../../../src/core/git/GitRunner';
import { RepoStore } from '../../../src/core/repo/RepoStore';
import type { Scheduler } from '../../../src/shared/scheduler';
import { GIT_OK } from '../../helpers/fakeStore';

const OID = '2222222222222222222222222222222222222222';
const z = (...entries: string[]): string => `${entries.join('\0')}\0`;
const clean = (branch = 'main', oid = OID): string => z(`# branch.oid ${oid}`, `# branch.head ${branch}`);

/** A scheduler that only runs what the test tells it to run. */
class ManualScheduler implements Scheduler {
  readonly pending: { callback: () => void; delayMs: number; cancelled: boolean }[] = [];

  schedule(callback: () => void, delayMs: number): () => void {
    const task = { callback, delayMs, cancelled: false };
    this.pending.push(task);
    return () => {
      task.cancelled = true;
    };
  }

  /** Runs every task that was not cancelled. Returns how many ran. */
  runAll(): number {
    const due = this.pending.splice(0).filter((task) => !task.cancelled);
    for (const task of due) task.callback();
    return due.length;
  }
}

interface Harness {
  store: RepoStore;
  scheduler: ManualScheduler;
  /** The commands that were run, per kind. */
  statusReads: number[];
  headReads: number[];
  /** What the next full status read answers. Replace `output` or `fail` between steps. */
  answers: { output: string; fail: Error | null; merge: string; head: string; delayStatus: (() => Promise<void>) | null };
  /** The ids of the repositories the next scan finds. */
  found: { ids: string[] };
  events: string[];
}

async function createHarness(): Promise<Harness> {
  const scheduler = new ManualScheduler();
  const answers: Harness['answers'] = { output: clean(), fail: null, merge: '', head: `${OID}|main`, delayStatus: null };
  const statusReads: number[] = [];
  const headReads: number[] = [];
  const found = { ids: ['a', 'b'] };

  const runner: GitCommandRunner = {
    raw: () => Promise.resolve(''),
    read: async (args) => {
      if (args[0] === 'remote') return 'origin\n';
      if (args[0] === 'status' && args.includes('-z')) {
        statusReads.push(statusReads.length + 1);
        const output = answers.output;
        await answers.delayStatus?.();
        if (answers.fail) throw answers.fail;
        return output;
      }
      if (args[0] === 'status') return '# branch.oid x\n# branch.head main\n';
      if (args.includes('MERGE_HEAD')) return answers.merge;
      if (args[0] === 'rev-parse' || args[0] === 'symbolic-ref') {
        headReads.push(headReads.length + 1);
        const [oid = '', branch = ''] = answers.head.split('|');
        return args[0] === 'rev-parse' ? (oid === '(initial)' ? '' : oid) : branch === '(detached)' ? '' : `refs/heads/${branch}`;
      }
      return '';
    },
  };

  const store = new RepoStore({
    checkGit: () => Promise.resolve(GIT_OK),
    discover: () =>
      Promise.resolve({
        status: 'ok' as const,
        repos: found.ids.map((id) => ({ id, name: id, vaultPath: id, absPath: `/vault/${id}` })),
      }),
    createRunner: () => runner,
    scheduler,
    statusDebounceMs: 500,
  });
  await store.rescan();

  const events: string[] = [];
  store.on('statusChanged', (id) => events.push(`status:${id}`));
  store.on('mergeStateChanged', (id) => events.push(`merge:${id}`));
  return { store, scheduler, statusReads, headReads, answers, found, events };
}

describe('RepoStore: the full status', () => {
  it('reads and stores the status, derives the summary and tells the listeners once', async () => {
    const h = await createHarness();
    h.answers.output = z(`# branch.oid ${OID}`, '# branch.head feature/x', '1 .M N... 100644 100644 100644 aa bb notes/a.md', '? new file.md');

    const status = await h.store.refreshStatus('a');

    expect(status?.branch.head).toBe('feature/x');
    expect(status?.unstaged.map((file) => file.path)).toEqual(['notes/a.md', 'new file.md']);
    const state = h.store.getState('a');
    expect(state?.status).toBe(status);
    expect(state?.summary).toEqual({ branch: 'feature/x', detached: false, detachedAt: null, noCommits: false, dirty: true });
    expect(state?.mergeInProgress).toBe(false);
    expect(h.events).toEqual(['status:a', 'merge:a']);
  });

  it('does not tell anyone when a second read finds the same thing', async () => {
    const h = await createHarness();
    await h.store.refreshStatus('a');
    h.events.length = 0;

    await h.store.refreshStatus('a');

    expect(h.events).toEqual([]);
  });

  it('knows about a merge in progress and says so when it starts and when it ends', async () => {
    const h = await createHarness();
    await h.store.refreshStatus('a');
    h.events.length = 0;

    h.answers.merge = 'abc123\n';
    await h.store.refreshStatus('a');
    expect(h.store.getState('a')?.mergeInProgress).toBe(true);

    h.answers.merge = '';
    await h.store.refreshStatus('a');
    expect(h.store.getState('a')?.mergeInProgress).toBe(false);
    expect(h.events.filter((event) => event.startsWith('merge:'))).toEqual(['merge:a', 'merge:a']);
  });

  it('keeps the last good status when git fails, records the error, and clears it when git works again', async () => {
    const h = await createHarness();
    await h.store.refreshStatus('a');
    h.answers.fail = new GitError('notARepo', 'fatal: not a git repository');

    await h.store.refreshStatus('a');

    expect(h.store.getState('a')?.status?.branch.head).toBe('main');
    expect(h.store.getState('a')?.summaryError).toBe('notARepo');

    h.answers.fail = null;
    await h.store.refreshStatus('a');
    expect(h.store.getState('a')?.summaryError).toBeNull();
  });

  it('C1: when the status of the selected repository fails because its folder is gone, one debounced rescan runs by itself: the first repository is selected and the user is told', async () => {
    const h = await createHarness();
    const disappeared: unknown[] = [];
    h.store.on('repoDisappeared', (payload) => disappeared.push(payload));
    h.store.select('b');
    await h.store.refreshStatus('b');
    expect(h.scheduler.pending.filter((task) => !task.cancelled)).toHaveLength(0);

    // The folder of "b" is moved away: git cannot work there any more, and the next scan does not find it.
    h.found.ids = ['a'];
    h.answers.fail = new GitError('notARepo', 'Cannot use simple-git on a directory that does not exist');
    await h.store.refreshStatus('b');
    await h.store.refreshStatus('b');

    // Nobody pressed "Rescan": the failed read asked for it, once, after a quiet moment.
    expect(h.store.selectedRepoId).toBe('b');
    const due = h.scheduler.pending.filter((task) => !task.cancelled);
    expect(due).toHaveLength(1);
    expect(due[0]?.delayMs).toBe(500);
    h.scheduler.runAll();
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(h.store.scanning).toBe(false);
    expect(h.store.selectedRepoId).toBe('a');
    expect(h.store.repos.map((repo) => repo.id)).toEqual(['a']);
    expect(disappeared).toEqual([{ id: 'b', name: 'b', fallbackId: 'a' }]);
  });

  it('C1: a repository that stays broken (its folder is still found) is rescanned once, not again and again', async () => {
    const h = await createHarness();
    h.answers.fail = new GitError('notARepo', 'fatal: not a git repository');

    await h.store.refreshStatus('a');
    h.scheduler.runAll();
    await new Promise((resolve) => setTimeout(resolve, 0));
    await h.store.refreshStatus('a');

    expect(h.scheduler.pending.filter((task) => !task.cancelled)).toHaveLength(0);
  });

  it('lets the newest read win when an older, slower read finishes last', async () => {
    const h = await createHarness();
    let release: () => void = () => undefined;
    h.answers.output = clean('old-branch');
    h.answers.delayStatus = () =>
      new Promise<void>((resolve) => {
        release = resolve;
      });
    const slow = h.store.refreshStatus('a');
    await Promise.resolve();

    h.answers.output = clean('new-branch');
    h.answers.delayStatus = null;
    await h.store.refreshStatus('a');
    expect(h.store.getState('a')?.status?.branch.head).toBe('new-branch');

    release();
    await slow;

    expect(h.store.getState('a')?.status?.branch.head).toBe('new-branch');
  });

  it('refreshSelected reads the full status and the remotes of the selected repository only', async () => {
    const h = await createHarness();

    await h.store.refreshSelected();

    expect(h.statusReads).toHaveLength(1);
    expect(h.store.getState('a')?.status).not.toBeNull();
    expect(h.store.getState('a')?.remotes).toEqual(['origin']);
    expect(h.store.getState('b')?.status).toBeNull();
  });

  it('serves the summary of the selected repository from its full status instead of asking git again', async () => {
    const h = await createHarness();
    await h.store.refreshStatus('a');
    const before = h.statusReads.length;

    const summary = await h.store.loadSummary('a');

    expect(summary?.branch).toBe('main');
    expect(h.statusReads).toHaveLength(before);
  });
});

describe('RepoStore: refresh strategy (technical plan 3.9)', () => {
  it('waits for a quiet moment: many saves cause one read, 500 ms after the last one', async () => {
    const h = await createHarness();

    for (let i = 0; i < 20; i += 1) h.store.scheduleStatusRefresh('a');

    expect(h.scheduler.pending.filter((task) => !task.cancelled)).toHaveLength(1);
    expect(h.scheduler.pending.at(-1)?.delayMs).toBe(500);
    expect(h.statusReads).toHaveLength(0);

    expect(h.scheduler.runAll()).toBe(1);
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(h.statusReads).toHaveLength(1);
  });

  it('ignores a repository that does not exist', async () => {
    const h = await createHarness();

    h.store.scheduleStatusRefresh('nope');

    expect(h.scheduler.pending).toHaveLength(0);
  });

  it('drops a pending refresh when the store is destroyed', async () => {
    const h = await createHarness();
    h.store.scheduleStatusRefresh('a');

    h.store.destroy();

    expect(h.scheduler.runAll()).toBe(0);
    expect(h.statusReads).toHaveLength(0);
  });

  it('reads the status when HEAD moved, and only then', async () => {
    const h = await createHarness();
    await h.store.refreshStatus('a');
    const reads = h.statusReads.length;

    expect(await h.store.refreshIfHeadChanged('a')).toBe(false);
    expect(h.statusReads).toHaveLength(reads);
    expect(h.headReads.length).toBeGreaterThan(0);

    // A commit in a terminal: HEAD points to another commit.
    h.answers.head = `${'3'.repeat(40)}|main`;
    h.answers.output = clean('main', '3'.repeat(40));
    expect(await h.store.refreshIfHeadChanged('a')).toBe(true);
    expect(h.statusReads).toHaveLength(reads + 1);
    expect(h.store.getState('a')?.status?.branch.oid).toBe('3'.repeat(40));

    // A branch switch in a terminal: same commit, another branch.
    h.answers.head = `${'3'.repeat(40)}|other`;
    h.answers.output = clean('other', '3'.repeat(40));
    expect(await h.store.refreshIfHeadChanged('a')).toBe(true);
    expect(h.store.getState('a')?.status?.branch.head).toBe('other');
  });

  it('reads the status when it was never read, and defaults to the selected repository', async () => {
    const h = await createHarness();

    expect(await h.store.refreshIfHeadChanged()).toBe(true);

    expect(h.store.getState('a')?.status).not.toBeNull();
    expect(await h.store.refreshIfHeadChanged(null)).toBe(false);
  });
});
