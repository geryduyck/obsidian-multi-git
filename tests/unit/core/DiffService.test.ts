import { rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import { type DiffRequest, parseDiffRequest, type RevisionSpec, UnknownRepoError } from '../../../src/core/services/DiffService';
import { createChangesFixture } from '../../helpers/changesFixture';

const HEAD: RevisionSpec = { kind: 'revision', rev: 'HEAD' };
const INDEX: RevisionSpec = { kind: 'index' };
const WORKTREE: RevisionSpec = { kind: 'worktree' };
const EMPTY: RevisionSpec = { kind: 'empty' };

const request = (path: string, left: RevisionSpec, right: RevisionSpec): DiffRequest => ({ repoId: 'project', path, left, right });

describe('DiffService against real git', () => {
  it('compares the last commit with the working copy', async () => {
    const f = await createChangesFixture();
    f.write('README.md', '# Project\nedited on disk\n');

    const content = await f.diff.load(request('README.md', HEAD, WORKTREE));

    expect(content).toEqual({ left: '# Project\n', right: '# Project\nedited on disk\n', binary: false });
  });

  it('compares the last commit with the staged version, not with what is on disk now', async () => {
    const f = await createChangesFixture();
    f.write('README.md', 'staged version\n');
    f.git('add', '--', 'README.md');
    f.write('README.md', 'edited again after staging\n');

    const staged = await f.diff.load(request('README.md', HEAD, INDEX));
    const unstaged = await f.diff.load(request('README.md', INDEX, WORKTREE));

    expect(staged).toEqual({ left: '# Project\n', right: 'staged version\n', binary: false });
    expect(unstaged).toEqual({ left: 'staged version\n', right: 'edited again after staging\n', binary: false });
  });

  it('shows a new file against an empty left side, in the index and on disk', async () => {
    const f = await createChangesFixture();
    f.write('new.md', 'brand new\n');

    expect(await f.diff.load(request('new.md', EMPTY, WORKTREE))).toEqual({ left: '', right: 'brand new\n', binary: false });
    f.git('add', '--', 'new.md');
    expect(await f.diff.load(request('new.md', EMPTY, INDEX))).toEqual({ left: '', right: 'brand new\n', binary: false });
  });

  it('shows a deleted file against an empty right side', async () => {
    const f = await createChangesFixture();
    rmSync(join(f.dir, 'README.md'));

    expect(await f.diff.load(request('README.md', HEAD, EMPTY))).toEqual({ left: '# Project\n', right: '', binary: false });
    // Even when the request still names the working copy, a missing file is an empty side.
    expect(await f.diff.load(request('README.md', HEAD, WORKTREE))).toEqual({ left: '# Project\n', right: '', binary: false });
  });

  it('reads a renamed file from its old path on the left', async () => {
    const f = await createChangesFixture();
    f.git('mv', 'README.md', 'GUIDE.md');
    f.write('GUIDE.md', '# Project\nand a line\n');
    f.git('add', '--', 'GUIDE.md');

    const content = await f.diff.load(request('GUIDE.md', { kind: 'revision', rev: 'HEAD', path: 'README.md' }, INDEX));

    expect(content).toEqual({ left: '# Project\n', right: '# Project\nand a line\n', binary: false });
  });

  it('treats a revision that does not have the file as empty, also before the first commit', async () => {
    const f = await createChangesFixture({ commits: false });
    f.write('one.md', '1\n');
    f.git('add', '--', 'one.md');

    expect(await f.diff.load(request('one.md', HEAD, INDEX))).toEqual({ left: '', right: '1\n', binary: false });

    const g = await createChangesFixture();
    expect(await g.diff.load(request('not-there.md', HEAD, WORKTREE))).toEqual({ left: '', right: '', binary: false });
  });

  it('keeps names with spaces, unicode and quotes, and line endings as they are', async () => {
    const f = await createChangesFixture();
    const name = 'my notes/ünï "cøde" 日本語.md';
    f.write(name, 'one\r\ntwo\r\n');
    f.git('add', '--', name);
    f.git('commit', '-m', 'crlf');
    f.write(name, 'one\r\ntwo\r\nthree\r\n');

    const content = await f.diff.load(request(name, HEAD, WORKTREE));

    expect(content).toEqual({ left: 'one\r\ntwo\r\n', right: 'one\r\ntwo\r\nthree\r\n', binary: false });
  });

  describe('binary files', () => {
    const bytes = (...values: number[]): Buffer => Buffer.from(values);

    it('recognises a changed binary file through git diff --numstat, against the last commit and the index', async () => {
      const f = await createChangesFixture();
      writeFileSync(join(f.dir, 'logo.png'), bytes(0x89, 0x50, 0x4e, 0x47, 0, 0, 0, 1));
      f.git('add', '--', 'logo.png');
      f.git('commit', '-m', 'logo');
      writeFileSync(join(f.dir, 'logo.png'), bytes(0x89, 0x50, 0x4e, 0x47, 0, 0, 0, 2, 3, 4));

      expect(await f.diff.load(request('logo.png', HEAD, WORKTREE))).toEqual({ left: '', right: '', binary: true });
      f.git('add', '--', 'logo.png');
      expect(await f.diff.load(request('logo.png', HEAD, INDEX))).toEqual({ left: '', right: '', binary: true });
    });

    it('recognises a new binary file by its content', async () => {
      const f = await createChangesFixture();
      writeFileSync(join(f.dir, 'blob.bin'), bytes(1, 2, 0, 3));

      expect(await f.diff.load(request('blob.bin', EMPTY, WORKTREE))).toEqual({ left: '', right: '', binary: true });
      f.git('add', '--', 'blob.bin');
      expect(await f.diff.load(request('blob.bin', EMPTY, INDEX))).toEqual({ left: '', right: '', binary: true });
    });

    it('recognises a deleted binary file', async () => {
      const f = await createChangesFixture();
      writeFileSync(join(f.dir, 'blob.bin'), bytes(1, 2, 0, 3));
      f.git('add', '--', 'blob.bin');
      f.git('commit', '-m', 'blob');
      rmSync(join(f.dir, 'blob.bin'));

      expect((await f.diff.load(request('blob.bin', HEAD, EMPTY))).binary).toBe(true);
    });

    it('does not mistake text for binary, whatever its language', async () => {
      const f = await createChangesFixture();
      f.write('日本語.md', '日本語のノート\n');

      expect((await f.diff.load(request('日本語.md', EMPTY, WORKTREE))).binary).toBe(false);
    });
  });

  it('rejects a request for a repository that is not known', async () => {
    const f = await createChangesFixture();

    await expect(f.diff.load({ ...request('a.md', HEAD, WORKTREE), repoId: 'nope' })).rejects.toBeInstanceOf(UnknownRepoError);
  });
});

describe('parseDiffRequest (the state of the diff view)', () => {
  const valid: DiffRequest = {
    repoId: 'clients/acme',
    path: 'notes/plan.md',
    left: { kind: 'revision', rev: 'HEAD', label: 'Last commit', path: 'notes/old.md' },
    right: { kind: 'index', label: 'Staged version' },
  };

  it('reads what the view stored, also after a round trip through JSON', () => {
    expect(parseDiffRequest(valid)).toEqual(valid);
    expect(parseDiffRequest(JSON.parse(JSON.stringify(valid)))).toEqual(valid);
    expect(parseDiffRequest({ ...valid, left: { kind: 'empty' }, right: { kind: 'worktree' } })).toMatchObject({ left: { kind: 'empty' }, right: { kind: 'worktree' } });
  });

  it.each([
    ['nothing', null],
    ['an empty state', {}],
    ['a missing path', { ...valid, path: '' }],
    ['a missing repository', { ...valid, repoId: 3 }],
    ['an unknown kind', { ...valid, left: { kind: 'stash' } }],
    ['a revision without a name', { ...valid, left: { kind: 'revision', rev: '' } }],
    ['a side that is not an object', { ...valid, right: 'index' }],
  ])('refuses %s', (_what, state) => {
    expect(parseDiffRequest(state)).toBeNull();
  });
});
