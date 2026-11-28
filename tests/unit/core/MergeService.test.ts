import { existsSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import type { MergeSource } from '../../../src/core/services/MergeService';
import { defaultMergeMessage, fullRef } from '../../../src/core/services/MergeService';
import { StatusService } from '../../../src/core/services/StatusService';
import { commit, read } from '../../helpers/branchHelpers';
import { commitFile } from '../../helpers/gitFixtures';
import { createMergeFixture, ID, type MergeFixture } from '../../helpers/mergeFixture';

const source = (name: string): MergeSource => ({ ref: name, label: name, kind: 'local' });
const gitFile = (f: MergeFixture, name: string): string => join(f.dir, '.git', name);

/** Main and `feature/x` both changed `notes.md`, so merging stops on a conflict. The user is on main. */
async function conflicting(): Promise<MergeFixture> {
  const f = await createMergeFixture();
  f.colleaguePush('notes.md', 'one\ntwo\nthree\n');
  await f.sync.pull(ID);
  f.branchWith('feature/x', [
    ['notes.md', 'one\nFEATURE two\nthree\n'],
    ['extra.md', 'extra\n'],
  ]);
  commit(f, 'notes.md', 'one\nMAIN two\nthree\n', 'Main changes notes');
  return f;
}

describe('MergeService.preview (what the dialog shows)', () => {
  it('counts the commits that are not in main, the files the branch changed, and lists the subjects oldest first', async () => {
    const f = await createMergeFixture();
    f.branchWith('feature/x', [
      ['a.md', 'a\n'],
      ['b.md', 'b\n'],
      ['a.md', 'a again\n'],
    ]);
    // Main moves on with files of its own: a three-dot comparison does not count them.
    commit(f, 'main-only.md', 'main\n', 'Main moves on');

    const preview = await f.mergeService.preview(ID, 'main', source('feature/x'));

    expect(preview).toEqual({ commits: 3, files: 2, subjects: ['Add a.md on feature/x', 'Add b.md on feature/x', 'Add a.md on feature/x'] });
  });

  it('works for a branch of the remote and says when a branch is missing', async () => {
    const f = await createMergeFixture();
    const { sandbox, author } = f.collab;
    sandbox.git(author.dir, 'switch', '-c', 'feature-x');
    commitFile(sandbox, author.dir, 'x.md', 'x\n', 'Colleague adds x');
    sandbox.git(author.dir, 'push', 'origin', 'feature-x');
    await f.sync.fetch(ID);

    expect(await f.mergeService.preview(ID, 'main', { ref: 'origin/feature-x', label: 'feature-x', kind: 'remote' })).toMatchObject({ commits: 1, files: 1 });
    await expect(f.mergeService.preview(ID, 'main', source('nope'))).rejects.toMatchObject({ name: 'MissingBranchError', branch: 'nope' });
    await expect(f.mergeService.preview(ID, 'nomain', source('feature/x'))).rejects.toMatchObject({ name: 'MissingBranchError', branch: 'nomain' });
  });

  it('reads a branch by its full name: a tag with the same name is not mistaken for it', () => {
    expect(fullRef({ ref: 'feature/x', kind: 'local' })).toBe('refs/heads/feature/x');
    expect(fullRef({ ref: 'origin/feature-x', kind: 'remote' })).toBe('refs/remotes/origin/feature-x');
    expect(defaultMergeMessage({ ref: 'feature/x', kind: 'local' }, 'main')).toBe("Merge branch 'feature/x'");
    expect(defaultMergeMessage({ ref: 'origin/x', kind: 'remote' }, 'trunk')).toBe("Merge remote-tracking branch 'origin/x' into trunk");
  });
});

describe('MergeService.merge', () => {
  it('refuses to run on a dirty tree (the merge would mix with the unfinished work), and on the wrong branch', async () => {
    const f = await createMergeFixture();
    f.branchWith('feature/x', [['x.md', 'x\n']]);
    f.write('README.md', '# unfinished\n');

    await expect(f.mergeService.merge(ID, { into: 'main', source: source('feature/x'), style: 'commit' })).rejects.toMatchObject({ kind: 'dirtyTree' });
    expect(read(f, 'README.md')).toBe('# unfinished\n');
    expect(read(f, 'x.md')).toBeNull();

    f.git('checkout', '--', 'README.md');
    f.git('switch', 'feature/x');
    await expect(f.mergeService.merge(ID, { into: 'main', source: source('feature/x'), style: 'commit' })).rejects.toMatchObject({
      name: 'WrongBranchError',
      expected: 'main',
      actual: 'feature/x',
    });
  });

  it('a squash needs a message, and a merge commit of a branch that is in main already changes nothing', async () => {
    const f = await createMergeFixture();
    f.branchWith('feature/x', [['x.md', 'x\n']]);

    await expect(f.mergeService.merge(ID, { into: 'main', source: source('feature/x'), style: 'squash', message: '  ' })).rejects.toThrow('commit message');
    const first = await f.mergeService.merge(ID, { into: 'main', source: source('feature/x'), style: 'commit' });
    const again = await f.mergeService.merge(ID, { into: 'main', source: source('feature/x'), style: 'commit' });

    expect(first).toMatchObject({ status: 'merged' });
    expect(again).toEqual({ status: 'upToDate' });
  });

  it('a squash of work that is in main already changes nothing and leaves nothing of git\'s squash message behind', async () => {
    const f = await createMergeFixture();
    f.branchWith('feature/x', [['x.md', 'x\n']]);
    await f.mergeService.merge(ID, { into: 'main', source: source('feature/x'), style: 'squash', message: 'Squashed' });
    const head = f.git('rev-parse', 'HEAD');

    const again = await f.mergeService.merge(ID, { into: 'main', source: source('feature/x'), style: 'squash', message: 'Squashed again' });

    expect(again).toEqual({ status: 'upToDate' });
    expect(f.git('rev-parse', 'HEAD')).toBe(head);
    expect(f.git('status', '--porcelain')).toBe('');
    expect(existsSync(gitFile(f, 'SQUASH_MSG'))).toBe(false);
  });
});

describe('MergeService.abort', () => {
  it('takes back a merge commit that stopped on conflicts', async () => {
    const f = await conflicting();
    const before = f.git('rev-parse', 'HEAD');
    expect(await f.mergeService.merge(ID, { into: 'main', source: source('feature/x'), style: 'commit' })).toEqual({ status: 'conflict', files: ['notes.md'] });
    expect(f.store.getState(ID)?.mergeInProgress).toBe(true);

    expect(await f.mergeService.abort(ID)).toBe(true);

    expect(f.git('rev-parse', 'HEAD')).toBe(before);
    expect(f.git('status', '--porcelain')).toBe('');
    expect(f.store.getState(ID)?.mergeInProgress).toBe(false);
  });

  it('takes back a squash that stopped on conflicts: `git merge --abort` does not apply to it, a merge reset does', async () => {
    const f = await conflicting();
    const before = f.git('rev-parse', 'HEAD');
    expect(await f.mergeService.merge(ID, { into: 'main', source: source('feature/x'), style: 'squash', message: 'Squashed' })).toEqual({ status: 'conflict', files: ['notes.md'] });
    expect(f.store.getState(ID)?.mergeInProgress).toBe(false);
    expect(f.git('status', '--porcelain')).toContain('A  extra.md');
    expect(existsSync(gitFile(f, 'SQUASH_MSG'))).toBe(true);

    expect(await f.mergeService.abort(ID)).toBe(true);

    expect(f.git('rev-parse', 'HEAD')).toBe(before);
    expect(f.git('status', '--porcelain')).toBe('');
    expect(read(f, 'extra.md')).toBeNull();
    expect(existsSync(gitFile(f, 'SQUASH_MSG'))).toBe(false);
  });

  it('does nothing when no merge waits: staged work of the user is not touched', async () => {
    const f = await createMergeFixture();
    f.write('README.md', '# staged work\n');
    f.git('add', '--', 'README.md');

    expect(await f.mergeService.abort(ID)).toBe(false);

    expect(f.git('status', '--porcelain')).toBe('M  README.md');
  });
});

describe('a tag with the same name as the branch', () => {
  it('does not confuse the branch name: git shortens it to "heads/v1", Multi Git still reads "v1" (merge, push and the head key)', async () => {
    const f = await createMergeFixture();
    f.branchWith('feature/x', [['x.md', 'x\n']]);
    f.git('switch', '-c', 'v1');
    f.git('tag', 'v1');
    expect(f.git('symbolic-ref', '--short', 'HEAD')).toBe('heads/v1');

    expect(await f.mergeService.merge(ID, { into: 'v1', source: source('feature/x'), style: 'commit' })).toMatchObject({ status: 'merged' });
    expect(await f.sync.push(ID)).toMatchObject({ status: 'pushed', branch: 'v1', setUpstream: true });
    const runner = f.store.context(ID)?.runner;
    expect((await new StatusService(runner as NonNullable<typeof runner>).readHeadKey()).endsWith('|v1')).toBe(true);
  });
});
