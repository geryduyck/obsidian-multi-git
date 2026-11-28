import { existsSync, mkdirSync, statSync, utimesSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import { SyncBlockedError } from '../../../src/core/services/SyncService';
import { commit, currentBranch, read, stashCount } from '../../helpers/branchHelpers';
import { commitFile, createSandbox, setIdentity } from '../../helpers/gitFixtures';
import { createSyncFixture, createSyncFixtureFor, type SyncFixture } from '../../helpers/syncFixture';

const ID = 'project';

async function setup(options: Parameters<typeof createSyncFixture>[0] = {}): Promise<SyncFixture> {
  return createSyncFixture(options);
}

const status = (f: SyncFixture): NonNullable<ReturnType<SyncFixture['store']['getState']>>['status'] => f.store.getState(ID)?.status ?? null;
const parents = (f: SyncFixture, rev = 'HEAD'): string[] => f.git('rev-list', '--parents', '-n', '1', rev).split(' ').slice(1);

describe('SyncService.fetch (functional plan 8: Fetch)', () => {
  it('shows new commits of a colleague as "behind" and does not touch the files', async () => {
    const f = await setup();
    expect(status(f)?.branch).toMatchObject({ upstream: 'origin/main', ahead: 0, behind: 0 });
    f.colleaguePush('news.md', 'news\n');
    const head = f.git('rev-parse', 'HEAD');

    const result = await f.sync.fetch(ID);

    expect(result).toEqual({ status: 'fetched' });
    expect(status(f)?.branch).toMatchObject({ ahead: 0, behind: 1 });
    expect(f.git('rev-parse', 'HEAD')).toBe(head);
    expect(read(f, 'news.md')).toBeNull();
    expect(f.git('status', '--porcelain')).toBe('');
  });

  it('forgets remote branches that were deleted on the shared copy (prune)', async () => {
    const f = await setup();
    f.collab.sandbox.git(f.collab.author.dir, 'push', 'origin', 'HEAD:refs/heads/feature/gone');
    await f.sync.fetch(ID);
    expect(f.store.getState(ID)?.branches?.remote.map((branch) => branch.name)).toContain('feature/gone');

    f.collab.sandbox.git(f.collab.author.dir, 'push', 'origin', '--delete', 'feature/gone');
    await f.sync.fetch(ID);

    expect(f.store.getState(ID)?.branches?.remote.map((branch) => branch.name)).not.toContain('feature/gone');
    expect(f.git('for-each-ref', 'refs/remotes/origin/feature')).toBe('');
  });

  it('works out the default branch again after a fetch, because the remote may have moved its HEAD', async () => {
    const f = await setup();
    f.collab.sandbox.git(f.collab.author.dir, 'push', 'origin', 'HEAD:refs/heads/develop');
    f.git('fetch');
    await f.store.refreshSelected();
    expect(f.store.getState(ID)?.defaultBranch).toBe('main');

    f.git('symbolic-ref', 'refs/remotes/origin/HEAD', 'refs/remotes/origin/develop');
    await f.store.refreshBranches(ID);
    expect(f.store.getState(ID)?.defaultBranch).toBe('main');

    await f.sync.fetch(ID);

    expect(f.store.getState(ID)?.defaultBranch).toBe('develop');
  });

  it('records when it fetched, from the modification time of FETCH_HEAD', async () => {
    const f = await setup();
    expect(f.store.getState(ID)?.lastFetchedAt).toBeNull();

    await f.sync.fetch(ID);

    const modified = Math.floor(statSync(join(f.dir, '.git', 'FETCH_HEAD')).mtimeMs);
    expect(f.store.getState(ID)?.lastFetchedAt).toBe(modified);
  });

  it('counts a fetch that was made in a terminal, and handles a .git that is a file (linked worktree)', async () => {
    const f = await setup();
    f.git('fetch');
    const fetchHead = join(f.dir, '.git', 'FETCH_HEAD');
    utimesSync(fetchHead, 1_600_000_000, 1_600_000_000);

    await f.store.refreshSelected();

    expect(f.store.getState(ID)?.lastFetchedAt).toBe(1_600_000_000_000);

    // A linked worktree has a `.git` file that points elsewhere: the real git folder is asked from git.
    const worktree = f.collab.sandbox.path('linked');
    f.git('worktree', 'add', '-b', 'linked-branch', worktree);
    const linked = await createSyncFixtureFor(f.collab.sandbox, worktree);
    f.collab.sandbox.git(worktree, 'fetch');
    const linkedGitDir = f.collab.sandbox.git(worktree, 'rev-parse', '--absolute-git-dir');
    utimesSync(join(linkedGitDir, 'FETCH_HEAD'), 1_650_000_000, 1_650_000_000);

    await linked.store.refreshLastFetched(ID);

    expect(linked.store.getState(ID)?.lastFetchedAt).toBe(1_650_000_000_000);
  });

  it('falls back to its own timestamp when there is no FETCH_HEAD, and keeps what it knows when it has nothing new', async () => {
    const f = await setup();
    expect(existsSync(join(f.dir, '.git', 'FETCH_HEAD'))).toBe(false);

    await f.store.refreshLastFetched(ID, 42_000);
    expect(f.store.getState(ID)?.lastFetchedAt).toBe(42_000);

    await f.store.refreshLastFetched(ID);
    expect(f.store.getState(ID)?.lastFetchedAt).toBe(42_000);
  });

  it('is queued like every operation that changes refs: other operations wait, and the queue is idle afterwards', async () => {
    const f = await setup();
    const queue = f.store.context(ID)?.queue;

    const running = f.sync.fetch(ID);
    await Promise.resolve();
    expect(queue?.busy).toBe(true);
    expect(queue?.label).toBe('Fetching');
    expect(f.sync.activity(ID)?.action).toBe('fetch');
    await running;

    expect(queue?.busy).toBe(false);
    expect(f.sync.activity(ID)).toBeNull();
    expect(f.store.getState(ID)?.busyLabel).toBeNull();
  });

  it('never runs a fetch, pull or push by itself: refreshing only reads', async () => {
    const log: string[] = [];
    const f = await createSyncFixture({ log });

    await f.store.refreshSelected();
    await f.store.refreshAfterAbsence();
    await f.store.loadSummary(ID, { force: true });

    expect(log.length).toBeGreaterThan(0);
    expect(log.filter((line) => /\b(?:fetch|pull|push)\b/.test(line))).toEqual([]);
  });
});

describe('SyncService.pull (functional plan 8: Pull)', () => {
  it('says there is nothing new when the remote has nothing new', async () => {
    const f = await setup();

    expect(await f.sync.pull(ID)).toEqual({ status: 'upToDate' });
  });

  it('saves the open notes first', async () => {
    const f = await setup();

    await f.sync.pull(ID);

    expect(f.flushed).toContain(ID);
  });

  it('fast-forwards to the new commits of a colleague, without a merge commit', async () => {
    const f = await setup();
    const colleague = f.colleaguePush('news.md', 'news\n');

    expect(await f.sync.pull(ID)).toEqual({ status: 'updated' });

    expect(read(f, 'news.md')).toBe('news\n');
    expect(f.git('rev-parse', 'HEAD')).toBe(colleague);
    expect(parents(f)).toHaveLength(1);
    expect(status(f)?.branch).toMatchObject({ ahead: 0, behind: 0 });
    expect(f.store.getState(ID)?.lastFetchedAt).not.toBeNull();
  });

  it('makes a merge commit when both sides have new work, and never rebases, whatever the git configuration says', async () => {
    const f = await setup();
    f.git('config', 'pull.rebase', 'true');
    const mine = commit(f, 'mine.md', 'mine\n');
    const theirs = f.colleaguePush('theirs.md', 'theirs\n');

    expect(await f.sync.pull(ID)).toEqual({ status: 'updated' });

    expect(parents(f)).toEqual([mine, theirs]);
    expect(read(f, 'mine.md')).toBe('mine\n');
    expect(read(f, 'theirs.md')).toBe('theirs\n');
    expect(f.git('rev-list', '--max-parents=0', '--count', 'HEAD')).toBe('1');
    expect(status(f)?.branch).toMatchObject({ ahead: 2, behind: 0 });
  });

  it('is refused by git when local changes would be overwritten: kind dirtyTree, and nothing changed', async () => {
    const f = await setup();
    f.colleaguePush('README.md', '# Changed by a colleague\n');
    f.write('README.md', '# My unsaved edit\n');
    const head = f.git('rev-parse', 'HEAD');

    await expect(f.sync.pull(ID)).rejects.toMatchObject({ kind: 'dirtyTree' });

    expect(read(f, 'README.md')).toBe('# My unsaved edit\n');
    expect(f.git('rev-parse', 'HEAD')).toBe(head);
    expect(status(f)?.mergeInProgress).toBe(false);
    expect(f.store.context(ID)?.queue.busy).toBe(false);
  });

  it('with a conflict returns "conflict" and leaves the merge as it is, for the conflicts group to show', async () => {
    const f = await setup();
    commit(f, 'README.md', '# My title\n');
    f.colleaguePush('README.md', '# Their title\n');

    const result = await f.sync.pull(ID);

    expect(result).toEqual({ status: 'conflict', files: ['README.md'], alreadyPending: false });
    expect(f.git('rev-parse', '-q', '--verify', 'MERGE_HEAD')).toHaveLength(40);
    expect(f.git('status', '--porcelain')).toContain('UU README.md');
    expect(read(f, 'README.md')).toContain('<<<<<<<');
    expect(status(f)?.conflicted.map((file) => file.path)).toEqual(['README.md']);
    expect(f.store.getState(ID)?.mergeInProgress).toBe(true);
    expect(f.store.context(ID)?.queue.busy).toBe(false);
  });

  it('does not run git again while a merge waits for a decision', async () => {
    const f = await setup();
    commit(f, 'README.md', '# My title\n');
    f.colleaguePush('README.md', '# Their title\n');
    await f.sync.pull(ID);
    const log = read(f, 'README.md');

    const second = await f.sync.pull(ID);

    expect(second).toEqual({ status: 'conflict', files: ['README.md'], alreadyPending: true });
    expect(read(f, 'README.md')).toBe(log);
  });

  it('pulls the branch of the same name from the remote when the branch has no upstream yet', async () => {
    const f = await setup();
    f.collab.sandbox.git(f.collab.author.dir, 'switch', '-c', 'feature/x');
    const colleague = commitFile(f.collab.sandbox, f.collab.author.dir, 'x.md', 'x\n', 'Colleague adds x');
    f.collab.sandbox.git(f.collab.author.dir, 'push', '-u', 'origin', 'feature/x');
    f.git('fetch');
    f.git('switch', '--no-track', '-c', 'feature/x', 'main');
    await f.store.refreshSelected();
    expect(status(f)?.branch.upstream).toBeNull();

    expect(await f.sync.pull(ID)).toEqual({ status: 'updated' });

    expect(f.git('rev-parse', 'HEAD')).toBe(colleague);
    expect(read(f, 'x.md')).toBe('x\n');
  });

  it('M5a: pulls the branch, not a tag that has the same name, when the branch has no upstream yet', async () => {
    const f = await setup();
    const { sandbox, author } = f.collab;
    // The shared copy has a branch "v2" with a new commit, and a tag "v2" on the older commit: the bare name is ambiguous.
    sandbox.git(author.dir, 'switch', '-c', 'v2');
    sandbox.git(author.dir, 'tag', 'v2', 'main');
    const colleague = commitFile(sandbox, author.dir, 'x.md', 'x\n', 'Colleague adds x');
    sandbox.git(author.dir, 'push', 'origin', 'refs/heads/v2:refs/heads/v2', 'refs/tags/v2:refs/tags/v2');
    f.git('fetch', '--tags', 'origin');
    f.git('switch', '--no-track', '-c', 'v2', 'main');
    await f.store.refreshSelected();
    expect(status(f)?.branch.upstream).toBeNull();

    expect(await f.sync.pull(ID)).toEqual({ status: 'updated' });

    expect(f.git('rev-parse', 'HEAD')).toBe(colleague);
    expect(read(f, 'x.md')).toBe('x\n');
  });

  it('says the branch is not on the shared copy yet (kind noUpstream) when the remote has no branch of that name', async () => {
    const f = await setup();
    f.git('switch', '-c', 'only-here');

    await expect(f.sync.pull(ID)).rejects.toMatchObject({ kind: 'noUpstream' });
  });

  it('cannot pull on a detached HEAD', async () => {
    const f = await setup();
    f.git('switch', '--detach');

    await expect(f.sync.pull(ID)).rejects.toMatchObject({ name: 'SyncBlockedError', reason: 'detached' });
  });
});

describe('SyncService.push (functional plan 8: Push)', () => {
  it('sends the first push of a branch with the upstream set, and later pushes without needing it', async () => {
    const f = await setup();
    f.git('switch', '-c', 'feature/x');
    const first = commit(f, 'x.md', 'x\n');

    const result = await f.sync.push(ID);

    expect(result).toEqual({ status: 'pushed', branch: 'feature/x', remote: 'origin', setUpstream: true, ahead: null });
    expect(f.git('rev-parse', '--abbrev-ref', '@{upstream}')).toBe('origin/feature/x');
    expect(f.remoteBranch('feature/x')).toBe(first);
    expect(status(f)?.branch).toMatchObject({ upstream: 'origin/feature/x', ahead: 0, behind: 0 });

    const second = commit(f, 'y.md', 'y\n');
    expect(await f.sync.push(ID)).toEqual({ status: 'pushed', branch: 'feature/x', remote: 'origin', setUpstream: false, ahead: 1 });
    expect(f.remoteBranch('feature/x')).toBe(second);
  });

  it('reports that there was nothing new to send', async () => {
    const f = await setup();

    expect(await f.sync.push(ID)).toMatchObject({ status: 'pushed', setUpstream: false, ahead: 0 });
  });

  it('is rejected when the remote has newer work (kind nonFastForward): nothing is forced, and pull then push works', async () => {
    const f = await setup();
    const colleague = f.colleaguePush('theirs.md', 'theirs\n');
    const mine = commit(f, 'mine.md', 'mine\n');

    await expect(f.sync.push(ID)).rejects.toMatchObject({ kind: 'nonFastForward' });

    expect(f.remoteBranch('main')).toBe(colleague);
    expect(f.store.context(ID)?.queue.busy).toBe(false);

    await f.sync.pull(ID);
    await f.sync.push(ID);

    expect(f.remoteBranch('main')).toBe(f.git('rev-parse', 'HEAD'));
    expect(parents(f, f.remoteBranch('main'))).toEqual([mine, colleague]);
  });

  it('after a rename the upstream still has the old name: the push sets the upstream to the new name', async () => {
    const f = await setup();
    f.git('switch', '-c', 'feature/old');
    commit(f, 'x.md', 'x\n');
    await f.sync.push(ID);
    await f.branches.rename(ID, 'feature/old', 'feature/new');
    expect(f.git('rev-parse', '--abbrev-ref', '@{upstream}')).toBe('origin/feature/old');

    const result = await f.sync.push(ID);

    expect(result).toMatchObject({ status: 'pushed', branch: 'feature/new', setUpstream: true });
    expect(f.git('rev-parse', '--abbrev-ref', '@{upstream}')).toBe('origin/feature/new');
  });

  it('after the branch was deleted on the shared copy, a push puts it back and links it again, and a pull says it is not there', async () => {
    const f = await setup();
    f.git('switch', '-c', 'feature/gone');
    commit(f, 'x.md', 'x\n');
    await f.sync.push(ID);
    f.collab.sandbox.git(f.collab.author.dir, 'push', 'origin', '--delete', 'feature/gone');
    await f.sync.fetch(ID);
    expect(f.store.getState(ID)?.branches?.local.find((branch) => branch.name === 'feature/gone')?.upstreamGone).toBe(true);

    await expect(f.sync.pull(ID)).rejects.toMatchObject({ kind: 'noUpstream' });
    const result = await f.sync.push(ID);

    expect(result).toMatchObject({ status: 'pushed', setUpstream: true });
    expect(f.remoteBranch('feature/gone')).toBe(f.git('rev-parse', 'HEAD'));
    expect(f.git('rev-parse', '--abbrev-ref', '@{upstream}')).toBe('origin/feature/gone');
  });

  it('refuses on a detached HEAD', async () => {
    const f = await setup();
    f.git('switch', '--detach');

    const failure = await f.sync.push(ID).then(
      () => null,
      (error: unknown) => error,
    );

    expect(failure).toBeInstanceOf(SyncBlockedError);
    expect((failure as SyncBlockedError).reason).toBe('detached');
  });

  it('refuses before the first commit', async () => {
    const sandbox = createSandbox();
    const dir = sandbox.path('empty');
    mkdirSync(dir);
    sandbox.git(dir, 'init');
    setIdentity(sandbox, dir, { name: 'Test Person', email: 'test.person@example.test' });
    const bare = sandbox.path('empty-remote.git');
    mkdirSync(bare);
    sandbox.git(bare, 'init', '--bare');
    sandbox.git(dir, 'remote', 'add', 'origin', bare);
    const f = await createSyncFixtureFor(sandbox, dir);

    await expect(f.sync.push(ID)).rejects.toMatchObject({ name: 'SyncBlockedError', reason: 'noCommits' });
  });
});

describe('SyncService without a remote (functional plan 4.3)', () => {
  it('knows there is no remote, and fetch, pull and push say so (kind noRemote)', async () => {
    const f = await setup();
    f.git('remote', 'remove', 'origin');
    await f.store.refreshRemotes(ID);

    expect(f.store.getState(ID)?.remotes).toEqual([]);
    for (const action of ['fetch', 'pull', 'push'] as const) {
      await expect(f.sync[action](ID)).rejects.toMatchObject({ kind: 'noRemote' });
    }
    expect(f.store.context(ID)?.queue.busy).toBe(false);
  });

  it('detects the remotes of a repository', async () => {
    const f = await setup();
    expect(f.store.getState(ID)?.remotes).toEqual(['origin']);
  });
});

describe('what Pull and Push leave in the repository', () => {
  it('a pull does not disturb the stash, the current branch or the files that are not involved', async () => {
    const f = await setup();
    f.write('wip.md', 'unsaved\n');
    f.colleaguePush('news.md', 'news\n');

    await f.sync.pull(ID);

    expect(read(f, 'wip.md')).toBe('unsaved\n');
    expect(currentBranch(f)).toBe('main');
    expect(stashCount(f)).toBe(0);
  });
});
