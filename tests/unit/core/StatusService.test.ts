import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import { GitRunner } from '../../../src/core/git/GitRunner';
import { StatusService } from '../../../src/core/services/StatusService';
import { createChangesFixture } from '../../helpers/changesFixture';
import { sandboxRunnerConfig } from '../../helpers/fakeGit';
import { commitFile, createCollaboration, createSandbox, setIdentity } from '../../helpers/gitFixtures';

describe('StatusService against real git', () => {
  it('reads a clean repository', async () => {
    const f = await createChangesFixture();

    const status = await new StatusService(f.store.context('project')!.runner).read();

    expect(status.branch).toMatchObject({ head: 'main', detached: false, noCommits: false, upstream: null, ahead: null, behind: null });
    expect(status.branch.oid).toMatch(/^[0-9a-f]{40}$/);
    expect(status).toMatchObject({ staged: [], unstaged: [], conflicted: [], mergeInProgress: false });
  });

  it('reads a repository without commits, with a staged and an untracked file', async () => {
    const f = await createChangesFixture({ commits: false });
    f.write('one.md', '1');
    f.write('two.md', '2');
    f.git('add', '--', 'one.md');

    const status = await new StatusService(f.store.context('project')!.runner).read();

    expect(status.branch).toMatchObject({ head: 'main', oid: null, noCommits: true });
    expect(status.staged).toEqual([{ path: 'one.md', originalPath: null, kind: 'added' }]);
    expect(status.unstaged).toEqual([{ path: 'two.md', originalPath: null, kind: 'untracked' }]);
  });

  it('reads renames, changes, deletions and untracked files with spaces and unicode in their names', async () => {
    const f = await createChangesFixture();
    f.write('my notes/old name.md', 'one\ntwo\nthree\nfour\nfive\n');
    f.write('ünï/cøde.md', 'x\n');
    f.write('gone.md', 'bye\n');
    f.git('add', '--', '.');
    f.git('commit', '-m', 'more files');

    f.git('mv', 'my notes/old name.md', 'my notes/new name 日本語.md');
    f.write('ünï/cøde.md', 'y\n');
    rmSync(join(f.dir, 'gone.md'));
    f.write('say "hi".md', 'quoted\n');
    f.write('deep/er/file.md', 'deep\n');

    const status = await new StatusService(f.store.context('project')!.runner).read();

    expect(status.staged).toEqual([{ path: 'my notes/new name 日本語.md', originalPath: 'my notes/old name.md', kind: 'renamed' }]);
    expect(status.unstaged.map((file) => [file.path, file.kind])).toEqual([
      ['gone.md', 'deleted'],
      ['ünï/cøde.md', 'modified'],
      ['deep/er/file.md', 'untracked'],
      ['say "hi".md', 'untracked'],
    ]);
  });

  it('lists every untracked file of a new folder, not just the folder', async () => {
    const f = await createChangesFixture();
    f.write('newdir/a.md', 'a');
    f.write('newdir/sub/b.md', 'b');

    const status = await new StatusService(f.store.context('project')!.runner).read();

    expect(status.unstaged.map((file) => file.path)).toEqual(['newdir/a.md', 'newdir/sub/b.md']);
  });

  it('keeps a repository inside the repository out of the changed files', async () => {
    const f = await createChangesFixture();
    const nested = join(f.dir, 'nested');
    mkdirSync(nested);
    f.sandbox.git(nested, 'init');
    writeFileSync(join(nested, 'inner.md'), 'inner');
    f.write('real.md', 'real');

    const status = await new StatusService(f.store.context('project')!.runner).read();

    expect(status.embeddedRepos).toEqual(['nested/']);
    expect(status.unstaged.map((file) => file.path)).toEqual(['real.md']);
  });

  it('reads a detached HEAD', async () => {
    const f = await createChangesFixture();
    f.git('checkout', '--detach');

    const status = await new StatusService(f.store.context('project')!.runner).read();

    expect(status.branch).toMatchObject({ head: null, detached: true, noCommits: false });
    expect(status.branch.oid).toBe(f.git('rev-parse', 'HEAD'));
  });

  it('reads ahead and behind counts of the upstream', async () => {
    const { sandbox, author, reviewer } = createCollaboration();
    const runner = new GitRunner(author.dir, () => sandboxRunnerConfig(sandbox));
    commitFile(sandbox, author.dir, 'mine.md', 'mine', 'Mine');
    commitFile(sandbox, author.dir, 'mine2.md', 'mine', 'Mine too');
    commitFile(sandbox, reviewer.dir, 'theirs.md', 'theirs', 'Theirs');
    sandbox.git(reviewer.dir, 'push');
    sandbox.git(author.dir, 'fetch');

    const status = await new StatusService(runner).read();

    expect(status.branch).toMatchObject({ head: 'main', upstream: 'origin/main', ahead: 2, behind: 1 });
  });

  describe('merge in progress', () => {
    /** Two branches that change the same files in ways that cannot be combined, merged into main. */
    async function conflictingMerge(): Promise<Awaited<ReturnType<typeof createChangesFixture>>> {
      const f = await createChangesFixture();
      f.write('both-changed.md', 'base\n');
      f.write('deleted-by-them.md', 'base\n');
      f.write('deleted-by-us.md', 'base\n');
      f.git('add', '--', '.');
      f.git('commit', '-m', 'base');

      f.git('switch', '-c', 'other');
      f.write('both-changed.md', 'theirs\n');
      rmSync(join(f.dir, 'deleted-by-them.md'));
      f.write('deleted-by-us.md', 'theirs edit\n');
      f.write('both-added.md', 'theirs added\n');
      f.git('add', '--all');
      f.git('commit', '-m', 'other work');

      f.git('switch', 'main');
      f.write('both-changed.md', 'ours\n');
      f.write('deleted-by-them.md', 'ours edit\n');
      rmSync(join(f.dir, 'deleted-by-us.md'));
      f.write('both-added.md', 'ours added\n');
      f.git('add', '--all');
      f.git('commit', '-m', 'main work');

      expect(() => f.git('merge', 'other')).toThrow();
      return f;
    }

    it('lists conflicted files with their codes and knows that a merge is waiting', async () => {
      const f = await conflictingMerge();

      const status = await new StatusService(f.store.context('project')!.runner).read();

      expect(status.mergeInProgress).toBe(true);
      expect(status.conflicted.map((file) => [file.path, file.code]).sort()).toEqual([
        ['both-added.md', 'AA'],
        ['both-changed.md', 'UU'],
        ['deleted-by-them.md', 'UD'],
        ['deleted-by-us.md', 'DU'],
      ]);
      expect(status.staged).toEqual([]);
    });

    it('is not in progress once the merge is aborted', async () => {
      const f = await conflictingMerge();
      f.git('merge', '--abort');

      const status = await new StatusService(f.store.context('project')!.runner).read();

      expect(status.mergeInProgress).toBe(false);
      expect(status.conflicted).toEqual([]);
    });
  });

  describe('readHeadKey', () => {
    it('matches the key of a full status, and changes with a commit and with a branch switch', async () => {
      const f = await createChangesFixture();
      const service = new StatusService(f.store.context('project')!.runner);
      const first = await service.readHeadKey();
      expect(first).toBe(`${f.git('rev-parse', 'HEAD')}|main`);

      commitFile(f.sandbox, f.dir, 'a.md', 'a', 'A');
      const second = await service.readHeadKey();
      expect(second).not.toBe(first);

      f.git('switch', '-c', 'feature');
      expect(await service.readHeadKey()).toBe(`${f.git('rev-parse', 'HEAD')}|feature`);

      f.git('checkout', '--detach');
      expect(await service.readHeadKey()).toBe(`${f.git('rev-parse', 'HEAD')}|(detached)`);
    });

    it('works before the first commit', async () => {
      const sandbox = createSandbox();
      const dir = sandbox.path('empty');
      sandbox.git(sandbox.root, 'init', dir);
      setIdentity(sandbox, dir, { name: 'T', email: 't@example.test' });

      const key = await new StatusService(new GitRunner(dir, () => sandboxRunnerConfig(sandbox))).readHeadKey();

      expect(key).toBe('(initial)|main');
    });
  });
});
