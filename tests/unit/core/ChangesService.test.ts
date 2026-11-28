import { existsSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import type { FileChange } from '../../../src/core/repo/types';
import { EmptyCommitMessageError, NothingToCommitError } from '../../../src/core/services/ChangesService';
import { type ChangesFixture, createChangesFixture } from '../../helpers/changesFixture';

/** The change of one path in the staged or unstaged list of the fresh status. */
async function find(fixture: ChangesFixture, list: 'staged' | 'unstaged', path: string): Promise<FileChange> {
  const status = await fixture.status();
  const file = status?.[list].find((entry) => entry.path === path);
  if (!file) throw new Error(`${path} is not in the ${list} list: ${JSON.stringify(status)}`);
  return file;
}

const paths = (files: readonly FileChange[] | undefined): string[] => (files ?? []).map((file) => file.path).sort();

describe('ChangesService: stage and unstage (real git)', () => {
  it('stages a changed file: it moves to staged and the index of git has it', async () => {
    const f = await createChangesFixture();
    f.write('README.md', '# Project\nmore\n');

    await f.changes.stage('project', [await find(f, 'unstaged', 'README.md')]);

    expect(f.git('diff', '--cached', '--name-only')).toBe('README.md');
    const status = await f.status();
    expect(paths(status?.staged)).toEqual(['README.md']);
    expect(paths(status?.unstaged)).toEqual([]);
  });

  it('stages a new file and the deletion of a tracked file', async () => {
    const f = await createChangesFixture();
    f.write('new.md', 'fresh\n');
    rmSync(join(f.dir, 'README.md'));

    await f.changes.stage('project', [await find(f, 'unstaged', 'new.md'), await find(f, 'unstaged', 'README.md')]);

    const status = await f.status();
    expect(status?.staged.map((file) => [file.path, file.kind]).sort()).toEqual([
      ['README.md', 'deleted'],
      ['new.md', 'added'],
    ]);
  });

  it('unstages a file: the changes stay in the working copy', async () => {
    const f = await createChangesFixture();
    f.write('README.md', 'edited\n');
    f.git('add', '--', 'README.md');

    await f.changes.unstage('project', [await find(f, 'staged', 'README.md')]);

    expect(f.git('diff', '--cached', '--name-only')).toBe('');
    expect(readFileSync(join(f.dir, 'README.md'), 'utf8')).toBe('edited\n');
    expect(paths((await f.status())?.unstaged)).toEqual(['README.md']);
  });

  it('stages all and unstages all, new, changed and deleted files included', async () => {
    const f = await createChangesFixture();
    f.write('a.md', 'a');
    f.git('add', '--', 'a.md');
    f.git('commit', '-m', 'add a');
    f.write('a.md', 'a2');
    f.write('b.md', 'new');
    f.write('folder/c.md', 'new in folder');
    rmSync(join(f.dir, 'README.md'));

    await f.changes.stageAll('project');

    let status = await f.status();
    expect(paths(status?.staged)).toEqual(['README.md', 'a.md', 'b.md', 'folder/c.md']);
    expect(status?.unstaged).toEqual([]);

    await f.changes.unstageAll('project');

    status = await f.status();
    expect(status?.staged).toEqual([]);
    expect(paths(status?.unstaged)).toEqual(['README.md', 'a.md', 'b.md', 'folder/c.md']);
    expect(readFileSync(join(f.dir, 'a.md'), 'utf8')).toBe('a2');
  });

  it('stages everything except repositories of their own inside the repository, also with "Stage all and commit"', async () => {
    const f = await createChangesFixture();
    const nested = join(f.dir, 'nested project');
    mkdirSync(nested);
    f.sandbox.git(nested, 'init');
    writeFileSync(join(nested, 'inner.md'), 'inner');
    f.write('new.md', 'new');

    await f.changes.stageAll('project');

    let status = await f.status();
    expect(paths(status?.staged)).toEqual(['new.md']);
    expect(status?.embeddedRepos).toEqual(['nested project/']);

    await f.changes.stageAllAndCommit('project', 'Only the real file');

    expect(f.git('show', '--name-only', '--format=', 'HEAD')).toBe('new.md');
    expect(f.git('ls-files', '--stage').includes('160000')).toBe(false);
    status = await f.status();
    expect(status?.staged).toEqual([]);
    expect(status?.embeddedRepos).toEqual(['nested project/']);
  });

  it('unstages both paths of a staged rename', async () => {
    const f = await createChangesFixture();
    f.git('mv', 'README.md', 'GUIDE.md');

    await f.changes.unstage('project', [await find(f, 'staged', 'GUIDE.md')]);

    const status = await f.status();
    expect(status?.staged).toEqual([]);
    expect(status?.unstaged.map((file) => [file.path, file.kind]).sort()).toEqual([
      ['GUIDE.md', 'untracked'],
      ['README.md', 'deleted'],
    ]);
  });

  it.each([
    ['spaces', 'my notes/plan b.md'],
    ['unicode', 'ünï/cøde 日本語.md'],
    ['quotes', 'say "hi" and \'bye\'.md'],
    ['pattern characters (read literally, not as a glob)', 'weird/[1] *.md'],
  ])('stages and unstages a file name with %s', async (_what, name) => {
    const f = await createChangesFixture();
    f.write(name, 'content\n');
    f.write('other/should-stay.md', 'other\n');

    await f.changes.stage('project', [await find(f, 'unstaged', name)]);
    let status = await f.status();
    expect(paths(status?.staged)).toEqual([name]);
    expect(paths(status?.unstaged)).toEqual(['other/should-stay.md']);

    await f.changes.unstage('project', [await find(f, 'staged', name)]);
    status = await f.status();
    expect(status?.staged).toEqual([]);
    expect(paths(status?.unstaged)).toEqual([name, 'other/should-stay.md'].sort());
  });
});

describe('ChangesService: a repository without commits', () => {
  it('unstages files and unstages all before the first commit', async () => {
    const f = await createChangesFixture({ commits: false });
    f.write('one.md', '1');
    f.write('folder/two.md', '2');
    f.git('add', '--', 'one.md', 'folder/two.md');
    expect((await f.status())?.branch.noCommits).toBe(true);

    await f.changes.unstage('project', [await find(f, 'staged', 'one.md')]);
    let status = await f.status();
    expect(paths(status?.staged)).toEqual(['folder/two.md']);
    expect(paths(status?.unstaged)).toEqual(['one.md']);

    await f.changes.unstageAll('project');
    status = await f.status();
    expect(status?.staged).toEqual([]);
    expect(paths(status?.unstaged)).toEqual(['folder/two.md', 'one.md']);
    expect(readFileSync(join(f.dir, 'one.md'), 'utf8')).toBe('1');
  });

  it('stages all and commits: the first commit exists and the repository is clean afterwards', async () => {
    const f = await createChangesFixture({ commits: false });
    f.write('one.md', '1');
    f.write('ünï/two.md', '2');

    const result = await f.changes.stageAllAndCommit('project', 'First commit');

    expect(result.sha).toMatch(/^[0-9a-f]{7}$/);
    expect(f.git('log', '--format=%s')).toBe('First commit');
    expect(f.git('-c', 'core.quotePath=false', 'ls-tree', '-r', '--name-only', 'HEAD').split('\n').sort()).toEqual(['one.md', 'ünï/two.md']);
    const status = await f.status();
    expect(status?.branch.noCommits).toBe(false);
    expect(status?.staged).toEqual([]);
    expect(status?.unstaged).toEqual([]);
  });

  it('commits staged files before the first commit', async () => {
    const f = await createChangesFixture({ commits: false });
    f.write('one.md', '1');
    f.git('add', '--', 'one.md');

    await f.changes.commit('project', 'Only staged');

    expect(f.git('log', '--format=%s')).toBe('Only staged');
  });
});

describe('ChangesService: commit', () => {
  it('commits what is staged and leaves other changes alone', async () => {
    const f = await createChangesFixture();
    f.write('a.md', 'a');
    f.write('b.md', 'b');
    f.git('add', '--', 'a.md');

    await f.changes.commit('project', 'Add a');

    expect(f.git('log', '-1', '--format=%s')).toBe('Add a');
    expect(f.git('show', '--name-only', '--format=', 'HEAD')).toBe('a.md');
    expect(paths((await f.status())?.unstaged)).toEqual(['b.md']);
  });

  it('keeps multi-line messages and unicode as typed', async () => {
    const f = await createChangesFixture();
    f.write('a.md', 'a');
    f.git('add', '--', 'a.md');
    const message = 'Café notes: añadir 日本語 ✓\n\nSecond paragraph with "quotes" and $HOME and `ticks`.\n- a list item\n# not a comment';

    await f.changes.commit('project', message);

    expect(f.git('log', '-1', '--format=%B')).toBe(message);
  });

  it('turns Windows line endings of the text field into plain line endings and trims the edges', async () => {
    const f = await createChangesFixture();
    f.write('a.md', 'a');
    f.git('add', '--', 'a.md');

    await f.changes.commit('project', '  Subject\r\n\r\nBody line  \r\n');

    expect(f.git('log', '-1', '--format=%B')).toBe('Subject\n\nBody line');
  });

  it.each(['', '   ', '\n\t \n'])('refuses an empty message (%j) and does not touch the repository', async (message) => {
    const f = await createChangesFixture();
    f.write('a.md', 'a');
    f.git('add', '--', 'a.md');
    const head = f.git('rev-parse', 'HEAD');

    await expect(f.changes.commit('project', message)).rejects.toBeInstanceOf(EmptyCommitMessageError);
    await expect(f.changes.stageAllAndCommit('project', message)).rejects.toBeInstanceOf(EmptyCommitMessageError);

    expect(f.git('rev-parse', 'HEAD')).toBe(head);
    expect(f.git('diff', '--cached', '--name-only')).toBe('a.md');
    expect(f.flushed).toEqual([]);
  });

  it('says there is nothing to commit when nothing is staged, instead of pretending it worked', async () => {
    const f = await createChangesFixture();
    f.write('a.md', 'a');
    const head = f.git('rev-parse', 'HEAD');

    await expect(f.changes.commit('project', 'Nothing staged')).rejects.toBeInstanceOf(NothingToCommitError);

    expect(f.git('rev-parse', 'HEAD')).toBe(head);
  });

  it('stages all and commits when nothing was staged: new, changed and deleted files in one commit', async () => {
    const f = await createChangesFixture();
    f.write('new.md', 'new');
    f.write('README.md', 'changed');

    await f.changes.stageAllAndCommit('project', 'Everything');

    expect(f.git('show', '--name-status', '--format=', 'HEAD').split('\n').sort()).toEqual(['A\tnew.md', 'M\tREADME.md']);
    const status = await f.status();
    expect(status?.staged).toEqual([]);
    expect(status?.unstaged).toEqual([]);
  });

  it('reports a refusal by git (a failing hook) as an error and creates no commit', async () => {
    const f = await createChangesFixture();
    writeFileSync(join(f.dir, '.git', 'hooks', 'pre-commit'), '#!/bin/sh\necho "not today" >&2\nexit 1\n', { mode: 0o755 });
    f.write('a.md', 'a');
    f.git('add', '--', 'a.md');
    const head = f.git('rev-parse', 'HEAD');

    await expect(f.changes.commit('project', 'Blocked')).rejects.toThrow(/not today/);

    expect(f.git('rev-parse', 'HEAD')).toBe(head);
    expect(f.git('diff', '--cached', '--name-only')).toBe('a.md');
  });

  it('F16: a commit without a git identity fails with the kind "identity", from the real message of git, and creates no commit', async () => {
    const f = await createChangesFixture();
    // No name and no email, and git may not guess them: the same situation as a new computer.
    f.git('config', '--unset', 'user.name');
    f.git('config', '--unset', 'user.email');
    f.git('config', 'user.useConfigOnly', 'true');
    f.write('a.md', 'a');
    f.git('add', '--', 'a.md');
    const head = f.git('rev-parse', 'HEAD');

    await expect(f.changes.commit('project', 'No identity')).rejects.toMatchObject({ kind: 'identity' });

    expect(f.git('rev-parse', 'HEAD')).toBe(head);
  });
});

describe('ChangesService: discard', () => {
  it('restores a changed and a deleted tracked file', async () => {
    const f = await createChangesFixture();
    f.write('a.md', 'original');
    f.git('add', '--', 'a.md');
    f.git('commit', '-m', 'a');
    f.write('a.md', 'changed');
    rmSync(join(f.dir, 'README.md'));

    const result = await f.changes.discard('project', [await find(f, 'unstaged', 'a.md'), await find(f, 'unstaged', 'README.md')]);

    expect(result).toEqual({ restored: ['a.md', 'README.md'], deleted: [], skipped: [] });
    expect(readFileSync(join(f.dir, 'a.md'), 'utf8')).toBe('original');
    expect(readFileSync(join(f.dir, 'README.md'), 'utf8')).toBe('# Project\n');
    const status = await f.status();
    expect(status?.unstaged).toEqual([]);
  });

  it('skips files marked "intent to add" that git shows as renamed or copied: their edits are not emptied', async () => {
    const f = await createChangesFixture();
    const text = 'line1\nline2\nline3\nline4\nline5\nmy edit\n';
    f.write('a.md', 'line1\nline2\nline3\nline4\nline5\n');
    f.git('add', '--', 'a.md');
    f.git('commit', '-m', 'a');
    f.git('config', 'status.renames', 'copies');
    rmSync(join(f.dir, 'a.md'));
    f.write('b.md', text);
    f.write('c.md', text);
    f.git('add', '-N', '--', 'b.md', 'c.md');

    const unstaged = (await f.status())?.unstaged ?? [];
    expect(unstaged.map((file) => file.kind).sort()).toEqual(['copied', 'renamed']);
    const result = await f.changes.discard('project', unstaged);

    expect(result).toEqual({ restored: [], deleted: [], skipped: expect.arrayContaining(['b.md', 'c.md']) as string[] });
    expect(readFileSync(join(f.dir, 'b.md'), 'utf8')).toBe(text);
    expect(readFileSync(join(f.dir, 'c.md'), 'utf8')).toBe(text);
  });

  it('only throws away the unstaged part: what was staged stays staged', async () => {
    const f = await createChangesFixture();
    f.write('README.md', 'staged version\n');
    f.git('add', '--', 'README.md');
    f.write('README.md', 'later edit\n');

    await f.changes.discard('project', [await find(f, 'unstaged', 'README.md')]);

    expect(readFileSync(join(f.dir, 'README.md'), 'utf8')).toBe('staged version\n');
    const status = await f.status();
    expect(paths(status?.staged)).toEqual(['README.md']);
    expect(status?.unstaged).toEqual([]);
  });

  it('deletes an untracked file, and only that file', async () => {
    const f = await createChangesFixture();
    f.write('new/one.md', '1');
    f.write('new/two.md', '2');
    f.write('keep.md', 'keep');

    const result = await f.changes.discard('project', [await find(f, 'unstaged', 'new/one.md')]);

    expect(result).toEqual({ restored: [], deleted: ['new/one.md'], skipped: [] });
    expect(existsSync(join(f.dir, 'new', 'one.md'))).toBe(false);
    expect(existsSync(join(f.dir, 'new', 'two.md'))).toBe(true);
    expect(existsSync(join(f.dir, 'keep.md'))).toBe(true);
  });

  it('handles file names with spaces, unicode, quotes and pattern characters', async () => {
    const f = await createChangesFixture();
    const names = ['my notes/plan b.md', 'ünï/cøde.md', 'say "hi".md', 'weird/[1] *.md'];
    for (const name of names) f.write(name, 'x');
    f.write('README.md', 'changed');
    f.write('keep-1.md', 'keep');

    const wanted = await Promise.all(names.map((name) => find(f, 'unstaged', name)));
    const result = await f.changes.discard('project', wanted);

    expect(result.deleted.sort()).toEqual([...names].sort());
    for (const name of names) expect(existsSync(join(f.dir, name))).toBe(false);
    expect(existsSync(join(f.dir, 'keep-1.md'))).toBe(true);
    expect(readFileSync(join(f.dir, 'README.md'), 'utf8')).toBe('changed');
  });

  it('mixes tracked and untracked files in one call', async () => {
    const f = await createChangesFixture();
    f.write('README.md', 'changed');
    f.write('new.md', 'new');

    const result = await f.changes.discard('project', [await find(f, 'unstaged', 'README.md'), await find(f, 'unstaged', 'new.md')]);

    expect(result).toEqual({ restored: ['README.md'], deleted: ['new.md'], skipped: [] });
    expect((await f.status())?.unstaged).toEqual([]);
  });

  it('never deletes a tracked file that is passed as if it were untracked', async () => {
    const f = await createChangesFixture();
    f.write('README.md', 'my precious work');

    const result = await f.changes.discard('project', [{ path: 'README.md', originalPath: null, kind: 'untracked' }]);

    expect(result).toEqual({ restored: [], deleted: [], skipped: ['README.md'] });
    expect(readFileSync(join(f.dir, 'README.md'), 'utf8')).toBe('my precious work');
  });

  it('leaves alone a file that git no longer reports as changed, and anything outside the repository', async () => {
    const f = await createChangesFixture();
    const outside = join(f.sandbox.root, 'vault', 'outside.md');
    writeFileSync(outside, 'not part of the repository');
    f.write('README.md', 'changed');
    const stale = await find(f, 'unstaged', 'README.md');
    f.git('checkout', '--', 'README.md');

    const result = await f.changes.discard('project', [
      stale,
      { path: '../outside.md', originalPath: null, kind: 'untracked' },
      { path: '/etc/hosts', originalPath: null, kind: 'untracked' },
      { path: '.git/config', originalPath: null, kind: 'untracked' },
    ]);

    expect(result.restored).toEqual([]);
    expect(result.deleted).toEqual([]);
    expect(result.skipped.sort()).toEqual(['../outside.md', '.git/config', '/etc/hosts', 'README.md']);
    expect(readFileSync(outside, 'utf8')).toBe('not part of the repository');
    expect(existsSync(join(f.dir, '.git', 'config'))).toBe(true);
  });

  it('never removes a folder: a repository inside the repository is not listed, and asking for it changes nothing', async () => {
    const f = await createChangesFixture();
    const nested = join(f.dir, 'nested');
    mkdirSync(nested);
    f.sandbox.git(nested, 'init');
    writeFileSync(join(nested, 'inner.md'), 'inner');
    expect((await f.status())?.unstaged).toEqual([]);

    const result = await f.changes.discard('project', [{ path: 'nested/', originalPath: null, kind: 'untracked' }]);

    expect(result).toEqual({ restored: [], deleted: [], skipped: ['nested/'] });
    expect(existsSync(join(nested, 'inner.md'))).toBe(true);
    expect(existsSync(join(nested, '.git'))).toBe(true);
  });

  it('removes an untracked link, not the file it points to', async () => {
    const f = await createChangesFixture();
    const target = join(f.sandbox.root, 'vault', 'target.md');
    writeFileSync(target, 'target stays');
    symlinkSync(target, join(f.dir, 'link.md'));

    const result = await f.changes.discard('project', [await find(f, 'unstaged', 'link.md')]);

    expect(result.deleted).toEqual(['link.md']);
    expect(existsSync(join(f.dir, 'link.md'))).toBe(false);
    expect(readFileSync(target, 'utf8')).toBe('target stays');
  });

  it('does not delete through a link that points out of the repository', async () => {
    const f = await createChangesFixture();
    const outsideFolder = join(f.sandbox.root, 'vault', 'elsewhere');
    mkdirSync(outsideFolder);
    writeFileSync(join(outsideFolder, 'secret.md'), 'secret');
    symlinkSync(outsideFolder, join(f.dir, 'door'));

    const result = await f.changes.discard('project', [{ path: 'door/secret.md', originalPath: null, kind: 'untracked' }]);

    expect(result.deleted).toEqual([]);
    expect(readFileSync(join(outsideFolder, 'secret.md'), 'utf8')).toBe('secret');
  });
});

describe('ChangesService: queue and editors', () => {
  it('saves the open notes of the repository before it stages, discards or commits', async () => {
    const f = await createChangesFixture();
    f.write('a.md', 'a');
    f.write('b.md', 'b');

    await f.changes.stage('project', [await find(f, 'unstaged', 'a.md')]);
    await f.changes.discard('project', [await find(f, 'unstaged', 'b.md')]);
    f.write('c.md', 'c');
    await f.changes.stageAllAndCommit('project', 'c');

    expect(f.flushed).toEqual(['project', 'project', 'project']);
  });

  it('runs one operation at a time, shows its label while it runs and refreshes the status afterwards', async () => {
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const f = await createChangesFixture({ beforeWorkingTreeChange: () => gate });
    f.write('a.md', 'a');
    const file = await find(f, 'unstaged', 'a.md');

    const first = f.changes.stage('project', [file]);
    const second = f.changes.stageAll('project');
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(f.store.getState('project')?.busyLabel).toBe('Staging');
    expect(f.store.context('project')?.queue.size).toBe(2);
    expect(f.git('diff', '--cached', '--name-only')).toBe('');

    release();
    await Promise.all([first, second]);

    expect(f.store.getState('project')?.busyLabel).toBeNull();
    expect(paths(f.store.getState('project')?.status?.staged)).toEqual(['a.md']);
  });

  it('refreshes the status also when the operation fails', async () => {
    const f = await createChangesFixture();
    f.write('a.md', 'a');
    await f.status();
    f.write('b.md', 'b');

    await expect(f.changes.commit('project', 'Nothing staged')).rejects.toBeInstanceOf(NothingToCommitError);

    expect(paths(f.store.getState('project')?.status?.unstaged)).toEqual(['a.md', 'b.md']);
  });

  it('rejects an unknown repository', async () => {
    const f = await createChangesFixture();

    await expect(f.changes.stageAll('nope')).rejects.toThrow(/Unknown repository/);
  });

  it('does nothing for an empty list of files', async () => {
    const f = await createChangesFixture();

    await f.changes.stage('project', []);
    await f.changes.unstage('project', []);

    expect(f.flushed).toEqual([]);
    expect(f.store.getState('project')?.busyLabel).toBeNull();
  });
});
