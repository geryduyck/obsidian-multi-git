import { describe, expect, it } from 'vitest';

import { BRANCH_LIST_ARGS, parseBranchRefs, parseLeftRight, parseRecentBranches, parseTrack } from '../../../src/core/git/branchParser';
import { parkedBranchOf, parkMessage, parseStashList, STASH_LIST_ARGS } from '../../../src/core/git/stashParser';

const SHA = 'a'.repeat(40);

/** One line of `git for-each-ref`: seven fields separated by NUL bytes. */
const line = (refname: string, upstream = '', track = '', date = '1700000000', head = ' '): string =>
  [refname, refname.split('/').pop(), SHA, upstream, track, date, head].join('\0');

describe('for-each-ref parser (technical plan 3.5)', () => {
  it('reads local and remote branches from one listing and skips the remote HEAD symbolic ref', () => {
    const output = [
      line('refs/heads/main', 'origin/main', '', '1700000100', '*'),
      line('refs/heads/feature/intro', 'origin/feature/intro', 'ahead 2, behind 1'),
      line('refs/heads/local-only'),
      line('refs/remotes/origin/HEAD'),
      line('refs/remotes/origin/main'),
      line('refs/remotes/origin/feature/intro'),
      '',
    ].join('\n');

    const refs = parseBranchRefs(output);

    expect(refs.map((ref) => (ref.kind === 'local' ? `local:${ref.name}` : `remote:${ref.remote}/${ref.name}`))).toEqual([
      'local:main',
      'local:feature/intro',
      'local:local-only',
      'remote:origin/main',
      'remote:origin/feature/intro',
    ]);
    expect(refs[0]).toMatchObject({ kind: 'local', current: true, upstream: 'origin/main', track: { ahead: 0, behind: 0, gone: false }, date: 1700000100 });
    expect(refs[1]).toMatchObject({ current: false, track: { ahead: 2, behind: 1, gone: false } });
    expect(refs[2]).toMatchObject({ upstream: null, track: null });
  });

  it('keeps tricky names as they are: slashes, unicode, dots, dashes and a name that looks like a remote', () => {
    const names = ['feature/deep/er/name', 'féature/ünï-çødé', 'release-1.2.3', 'origin/looks-like-a-remote', 'a_b-c.d', '日本語/ブランチ'];
    const output = names.map((name) => line(`refs/heads/${name}`)).join('\n');

    expect(parseBranchRefs(output).map((ref) => (ref.kind === 'local' ? ref.name : ''))).toEqual(names);
  });

  it('takes the remote from the first part of a remote ref and keeps the rest as the branch name', () => {
    const [ref] = parseBranchRefs(line('refs/remotes/upstream/feature/with/slashes'));

    expect(ref).toMatchObject({ kind: 'remote', remote: 'upstream', name: 'feature/with/slashes' });
  });

  it('uses the full ref name, not the short name that git may shorten to heads/x when it is ambiguous', () => {
    const [ref] = parseBranchRefs(['refs/heads/x', 'heads/x', SHA, '', '', '1', ' '].join('\0'));

    expect(ref).toMatchObject({ name: 'x' });
  });

  it('ignores empty lines and refs it does not know', () => {
    expect(parseBranchRefs(`\n${line('refs/tags/v1')}\n\n`)).toEqual([]);
  });

  it('asks git for exactly one listing of heads and remotes', () => {
    expect(BRANCH_LIST_ARGS[0]).toBe('for-each-ref');
    expect(BRANCH_LIST_ARGS.slice(2)).toEqual(['refs/heads', 'refs/remotes']);
  });
});

describe('track field', () => {
  it.each([
    ['', { ahead: 0, behind: 0, gone: false }],
    ['ahead 3', { ahead: 3, behind: 0, gone: false }],
    ['behind 4', { ahead: 0, behind: 4, gone: false }],
    ['ahead 3, behind 4', { ahead: 3, behind: 4, gone: false }],
    ['gone', { ahead: 0, behind: 0, gone: true }],
  ])('reads "%s"', (track, expected) => {
    expect(parseTrack(track)).toEqual(expected);
  });
});

describe('ahead and behind counts', () => {
  it('reads the two numbers of rev-list --left-right --count', () => {
    expect(parseLeftRight('1\t3\n')).toEqual({ left: 1, right: 3 });
    expect(parseLeftRight('0 0')).toEqual({ left: 0, right: 0 });
    expect(parseLeftRight('')).toBeNull();
    expect(parseLeftRight('fatal')).toBeNull();
  });
});

describe('recent branches', () => {
  it('lists the branches of the checkout lines, newest first and without doubles', () => {
    const reflog = [
      'checkout: moving from feature/a to main',
      'commit: something',
      'checkout: moving from main to feature/a',
      'checkout: moving from feature/b to main',
      'checkout: moving from 1234567890abcdef to feature/b',
    ].join('\n');

    expect(parseRecentBranches(reflog)).toEqual(['main', 'feature/a', 'feature/b', '1234567890abcdef']);
  });

  it('is empty for an empty reflog', () => {
    expect(parseRecentBranches('')).toEqual([]);
  });
});

describe('stash list parser', () => {
  it('reads the reference, the commit id and the message of each entry', () => {
    const output = ['stash@{0}', 'b'.repeat(40), 'On main: multi-git:park:main', 'stash@{1}', 'c'.repeat(40), 'WIP on x: 123 message', ''].join('\0');

    expect(parseStashList(output)).toEqual([
      { ref: 'stash@{0}', sha: 'b'.repeat(40), subject: 'On main: multi-git:park:main' },
      { ref: 'stash@{1}', sha: 'c'.repeat(40), subject: 'WIP on x: 123 message' },
    ]);
    expect(parseStashList('')).toEqual([]);
    expect(STASH_LIST_ARGS).toContain('-z');
  });

  it('recognises parked changes by their message and names the branch, also for names with slashes and unicode', () => {
    expect(parkedBranchOf(`On main: ${parkMessage('feature/intro')}`)).toBe('feature/intro');
    expect(parkedBranchOf(`On (no branch): ${parkMessage('(detached at abc1234)')}`)).toBe('(detached at abc1234)');
    expect(parkedBranchOf(`On x: ${parkMessage('ünï/日本')}`)).toBe('ünï/日本');
    expect(parkedBranchOf('On main: my own stash')).toBeNull();
    expect(parkedBranchOf('WIP on main: abc123 subject')).toBeNull();
  });

  it('does not mistake the stash of a branch for the stash of a branch with a similar name', () => {
    expect(parkedBranchOf(`On x: ${parkMessage('x')}`)).toBe('x');
    expect(parkedBranchOf(`On x: ${parkMessage('y/x')}`)).toBe('y/x');
  });
});
