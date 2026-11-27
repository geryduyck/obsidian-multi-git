import { describe, expect, it } from 'vitest';

import { parseStatusV2, STATUS_ARGS } from '../../../src/core/git/statusParser';
import { countChangedFiles, headKey, isOnDefaultBranch, summaryFromStatus } from '../../../src/core/repo/status';
import type { RepoStatus } from '../../../src/core/repo/types';

/** Joins entries the way `git status -z` prints them: every entry ends with a NUL byte. */
const z = (...entries: string[]): string => `${entries.join('\0')}\0`;

const OID = '1111111111111111111111111111111111111111';
const HEADER = [`# branch.oid ${OID}`, '# branch.head main'];
const HASHES = 'N... 100644 100644 100644 aaaa bbbb';

describe('parseStatusV2: headers', () => {
  it('reads a branch with an upstream and ahead and behind counts', () => {
    const { branch } = parseStatusV2(z(`# branch.oid ${OID}`, '# branch.head feature/intro', '# branch.upstream origin/feature/intro', '# branch.ab +2 -5'));

    expect(branch).toEqual({ head: 'feature/intro', oid: OID, detached: false, noCommits: false, upstream: 'origin/feature/intro', ahead: 2, behind: 5 });
  });

  it('has no upstream and no counts for a branch that does not track anything', () => {
    const { branch } = parseStatusV2(z(...HEADER));

    expect(branch).toMatchObject({ head: 'main', upstream: null, ahead: null, behind: null });
  });

  it('reads a repository without commits (initial)', () => {
    const { branch } = parseStatusV2(z('# branch.oid (initial)', '# branch.head main'));

    expect(branch).toMatchObject({ head: 'main', oid: null, noCommits: true, detached: false });
  });

  it('reads a detached HEAD', () => {
    const { branch } = parseStatusV2(z(`# branch.oid ${OID}`, '# branch.head (detached)'));

    expect(branch).toMatchObject({ head: null, oid: OID, detached: true, noCommits: false });
  });

  it('keeps a branch name with slashes and unicode whole', () => {
    expect(parseStatusV2(z('# branch.oid x', '# branch.head feature/ünï-1_x')).branch.head).toBe('feature/ünï-1_x');
  });

  it('gives an empty result for empty output', () => {
    expect(parseStatusV2('')).toEqual({
      branch: { head: null, oid: null, detached: false, noCommits: false, upstream: null, ahead: null, behind: null },
      staged: [],
      unstaged: [],
      conflicted: [],
      embeddedRepos: [],
    });
  });
});

describe('parseStatusV2: changed files (1 entries)', () => {
  it('puts an index change in staged and a working copy change in unstaged', () => {
    const parsed = parseStatusV2(z(...HEADER, `1 M. ${HASHES} notes/a.md`, `1 .M ${HASHES} notes/b.md`, `1 A. ${HASHES} c.md`, `1 .D ${HASHES} d.md`));

    expect(parsed.staged).toEqual([
      { path: 'notes/a.md', originalPath: null, kind: 'modified' },
      { path: 'c.md', originalPath: null, kind: 'added' },
    ]);
    expect(parsed.unstaged).toEqual([
      { path: 'notes/b.md', originalPath: null, kind: 'modified' },
      { path: 'd.md', originalPath: null, kind: 'deleted' },
    ]);
  });

  it('lists a file that is staged and then changed again in both lists', () => {
    const parsed = parseStatusV2(z(...HEADER, `1 MM ${HASHES} a.md`));

    expect(parsed.staged).toEqual([{ path: 'a.md', originalPath: null, kind: 'modified' }]);
    expect(parsed.unstaged).toEqual([{ path: 'a.md', originalPath: null, kind: 'modified' }]);
  });

  it('reads deletions in the index, type changes and files that are added and then removed again', () => {
    const parsed = parseStatusV2(z(...HEADER, `1 D. ${HASHES} gone.md`, `1 T. ${HASHES} link.md`, `1 AD ${HASHES} flash.md`));

    expect(parsed.staged.map((file) => [file.path, file.kind])).toEqual([
      ['gone.md', 'deleted'],
      ['link.md', 'typeChanged'],
      ['flash.md', 'added'],
    ]);
    expect(parsed.unstaged).toEqual([{ path: 'flash.md', originalPath: null, kind: 'deleted' }]);
  });

  it.each([
    ['spaces', 'my notes/plan b.md'],
    ['unicode', 'ünï/cøde 日本語.md'],
    ['quotes', 'say "hi" and \'bye\'.md'],
    ['a leading dash and backslashes', '-odd\\name.md'],
    ['a name that looks like an entry', '1 M. fake path.md'],
  ])('keeps names with %s whole', (_what, name) => {
    const parsed = parseStatusV2(z(...HEADER, `1 .M ${HASHES} ${name}`, `? ${name}.new`));

    expect(parsed.unstaged).toEqual([
      { path: name, originalPath: null, kind: 'modified' },
      { path: `${name}.new`, originalPath: null, kind: 'untracked' },
    ]);
  });
});

describe('parseStatusV2: renames and copies (2 entries)', () => {
  it('reads the old path from the next NUL-separated item', () => {
    const parsed = parseStatusV2(z(...HEADER, `2 R. ${HASHES} R100 new name.md`, 'old name.md', `1 .M ${HASHES} after.md`));

    expect(parsed.staged).toEqual([{ path: 'new name.md', originalPath: 'old name.md', kind: 'renamed' }]);
    expect(parsed.unstaged).toEqual([{ path: 'after.md', originalPath: null, kind: 'modified' }]);
  });

  it('reads a rename that was changed afterwards: staged rename, unstaged modification of the new path', () => {
    const parsed = parseStatusV2(z(...HEADER, `2 RM ${HASHES} R090 ünï/new.md`, 'ünï/old.md'));

    expect(parsed.staged).toEqual([{ path: 'ünï/new.md', originalPath: 'ünï/old.md', kind: 'renamed' }]);
    expect(parsed.unstaged).toEqual([{ path: 'ünï/new.md', originalPath: null, kind: 'modified' }]);
  });

  it('reads a copy', () => {
    const parsed = parseStatusV2(z(...HEADER, `2 C. ${HASHES} C075 copy.md`, 'source.md'));

    expect(parsed.staged).toEqual([{ path: 'copy.md', originalPath: 'source.md', kind: 'copied' }]);
  });
});

describe('parseStatusV2: untracked files and conflicts', () => {
  it('lists untracked files after the tracked ones, in the unstaged list', () => {
    const parsed = parseStatusV2(z(...HEADER, `1 .M ${HASHES} a.md`, '? new/one.md', '? new/two.md'));

    expect(parsed.unstaged.map((file) => [file.path, file.kind])).toEqual([
      ['a.md', 'modified'],
      ['new/one.md', 'untracked'],
      ['new/two.md', 'untracked'],
    ]);
  });

  it.each(['DD', 'AU', 'UD', 'UA', 'DU', 'AA', 'UU'])('reads the conflict code %s', (code) => {
    const parsed = parseStatusV2(z(...HEADER, `u ${code} N... 100644 100644 100644 100644 aaaa bbbb cccc some folder/file ${code}.md`));

    expect(parsed.conflicted).toEqual([{ path: `some folder/file ${code}.md`, code }]);
    expect(parsed.staged).toEqual([]);
    expect(parsed.unstaged).toEqual([]);
  });

  it('treats a conflict code that git does not document as "both changed"', () => {
    expect(parseStatusV2(z(...HEADER, 'u XX N... 1 2 3 4 a b c odd.md')).conflicted).toEqual([{ path: 'odd.md', code: 'UU' }]);
  });

  it('keeps a folder that is a repository of its own (a name with a trailing slash) apart from the files', () => {
    const parsed = parseStatusV2(z(...HEADER, '? nested project/', '? new.md', '? other/'));

    expect(parsed.embeddedRepos).toEqual(['nested project/', 'other/']);
    expect(parsed.unstaged).toEqual([{ path: 'new.md', originalPath: null, kind: 'untracked' }]);
  });

  it('ignores ignored files and unknown lines', () => {
    const parsed = parseStatusV2(z(...HEADER, '! build/out.js', 'x something else'));

    expect(parsed.staged).toEqual([]);
    expect(parsed.unstaged).toEqual([]);
    expect(parsed.conflicted).toEqual([]);
  });
});

describe('the status command and the helpers built on it', () => {
  it('asks git for the machine format with NUL separators, the branch and every untracked file', () => {
    expect(STATUS_ARGS).toEqual(['status', '--porcelain=v2', '-z', '--branch', '--untracked-files=all']);
  });

  const status = (text: string, mergeInProgress = false): RepoStatus => ({ ...parseStatusV2(text), mergeInProgress });

  it('counts a file that is both staged and changed once, and conflicts too', () => {
    const parsed = status(z(...HEADER, `1 MM ${HASHES} a.md`, `1 .M ${HASHES} b.md`, '? c.md', `u UU N... 1 2 3 4 a b c d.md`));

    expect(countChangedFiles(parsed)).toBe(4);
    expect(countChangedFiles(status(z(...HEADER)))).toBe(0);
  });

  it('derives the summary of the dropdown, counting new files as changes', () => {
    expect(summaryFromStatus(status(z(...HEADER)))).toEqual({ branch: 'main', detached: false, detachedAt: null, noCommits: false, dirty: false });
    expect(summaryFromStatus(status(z(...HEADER, '? new.md'))).dirty).toBe(true);
    expect(summaryFromStatus(status(z('# branch.oid (initial)', '# branch.head main')))).toMatchObject({ noCommits: true, branch: 'main' });
    expect(summaryFromStatus(status(z(`# branch.oid ${OID}`, '# branch.head (detached)')))).toMatchObject({ branch: null, detached: true, detachedAt: '1111111' });
  });

  it('builds a key from the commit and the branch, so a commit or a switch changes it', () => {
    const key = headKey(status(z(...HEADER)).branch);

    expect(key).toBe(`${OID}|main`);
    expect(headKey(status(z('# branch.oid (initial)', '# branch.head main')).branch)).toBe('(initial)|main');
    expect(headKey(status(z(`# branch.oid ${OID}`, '# branch.head (detached)')).branch)).toBe(`${OID}|(detached)`);
  });

  it('treats main and master as the default branch until the real one is known', () => {
    expect(isOnDefaultBranch({ defaultBranch: null }, 'main')).toBe(true);
    expect(isOnDefaultBranch({ defaultBranch: null }, 'master')).toBe(true);
    expect(isOnDefaultBranch({ defaultBranch: null }, 'feature/x')).toBe(false);
    expect(isOnDefaultBranch({ defaultBranch: 'trunk' }, 'trunk')).toBe(true);
    expect(isOnDefaultBranch({ defaultBranch: 'trunk' }, 'main')).toBe(false);
    expect(isOnDefaultBranch({ defaultBranch: null }, null)).toBe(false);
  });
});
