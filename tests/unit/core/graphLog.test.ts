import { describe, expect, it } from 'vitest';

import { GRAPH_LOG_FORMAT, graphLogArgs, parseGraphLog, parseRefNames } from '../../../src/core/git/graphLog';

const A = 'a'.repeat(40);
const B = 'b'.repeat(40);
const C = 'c'.repeat(40);
const D = 'd'.repeat(40);

interface Entry {
  sha: string;
  parents?: string[];
  name?: string;
  email?: string;
  at?: number;
  decoration?: string;
  subject?: string;
  trailer?: string;
}

/** What `git log -z --format=GRAPH_LOG_FORMAT` prints: eight fields separated by NUL, and a NUL after every commit. */
function logOutput(records: Entry[]): string {
  return records
    .map((r) => [r.sha, (r.parents ?? []).join(' '), r.name ?? 'Test Person', r.email ?? 'test.person@example.test', String(r.at ?? 1_700_000_000), r.decoration ?? '', r.subject ?? 'A commit', r.trailer ?? ''].join('\0') + '\0')
    .join('');
}

describe('graphLogArgs', () => {
  it('reads all branches, remote branches and tags, but not the stash that parked changes live in', () => {
    const args = graphLogArgs({ scope: 'all', skip: 200, limit: 201 });

    expect(args).toContain('--topo-order');
    expect(args).toContain('-z');
    expect(args).toContain('--decorate=full');
    expect(args).toContain('--skip=200');
    expect(args[args.indexOf('-n') + 1]).toBe('201');
    expect(args).toContain(`--format=${GRAPH_LOG_FORMAT}`);
    // The exclusion only counts for the `--all` that follows it.
    expect(args.indexOf('--exclude=refs/stash')).toBe(args.indexOf('--all') - 1);
    expect(args.at(-1)).toBe('--');
  });

  it('joins up the lines between the commits that carry a branch or tag for the branch map', () => {
    const args = graphLogArgs({ scope: 'map', skip: 0, limit: 50 });

    expect(args).toContain('--simplify-by-decoration');
    expect(args).toContain('--parents');
    expect(args).toContain('--all');
    expect(args.indexOf('--exclude=refs/stash')).toBe(args.indexOf('--all') - 1);
    expect(graphLogArgs({ scope: 'all', skip: 0, limit: 50 })).not.toContain('--simplify-by-decoration');
  });

  it('replaces --all with HEAD for "Current branch only"', () => {
    const args = graphLogArgs({ scope: 'current', skip: 0, limit: 50 });

    expect(args).toContain('HEAD');
    expect(args).not.toContain('--all');
    expect(args.at(-2)).toBe('HEAD');
  });

  it('prints the trailer of review notes as one of eight fields', () => {
    expect(GRAPH_LOG_FORMAT.split('%x00')).toEqual(['%H', '%P', '%an', '%ae', '%at', '%D', '%s', '%(trailers:key=Multi-Git-Review,valueonly)']);
  });
});

describe('parseGraphLog', () => {
  it('reads who made a commit, when, what it is called, and its parents in order', () => {
    const [commit] = parseGraphLog(logOutput([{ sha: A, parents: [B, C], name: 'Alice Author', email: 'alice.author@example.test', at: 1_700_000_123, subject: 'Merge feature/x' }]));

    expect(commit).toMatchObject({
      sha: A,
      parents: [B, C],
      authorName: 'Alice Author',
      authorEmail: 'alice.author@example.test',
      at: 1_700_000_123,
      subject: 'Merge feature/x',
      review: null,
    });
  });

  it('reads a root commit (no parents), a merge (two) and an octopus merge (three)', () => {
    const commits = parseGraphLog(logOutput([{ sha: A, parents: [B, C, D] }, { sha: B, parents: [C, D] }, { sha: C, parents: [D] }, { sha: D }]));

    expect(commits.map((commit) => commit.parents.length)).toEqual([3, 2, 1, 0]);
    expect(commits[3]?.parents).toEqual([]);
  });

  it('keeps a subject with quotes, accents, percent signs and tabs exactly as it was written', () => {
    const subject = `Fix "quotes", 'single', café 日本語 %s %H 100% \\ \t tab`;

    const [commit] = parseGraphLog(logOutput([{ sha: A, subject, name: 'Zoë "Z" O\'Brien', email: 'zoe+tag@example.test' }]));

    expect(commit?.subject).toBe(subject);
    expect(commit?.authorName).toBe('Zoë "Z" O\'Brien');
    expect(commit?.authorEmail).toBe('zoe+tag@example.test');
  });

  it('counts fields, so a trailer value with line breaks cannot shift the next commit', () => {
    const output = logOutput([
      { sha: A, trailer: 'changes-requested\n' },
      { sha: B, trailer: 'approved\nrequested\n' },
      { sha: C, trailer: '' },
      { sha: D, subject: 'Last one' },
    ]);

    const commits = parseGraphLog(output);

    expect(commits.map((commit) => commit.sha)).toEqual([A, B, C, D]);
    expect(commits.map((commit) => commit.review)).toEqual(['changes-requested', 'requested', null, null]);
    expect(commits[3]?.subject).toBe('Last one');
  });

  it('ignores a trailer value that is not a known review status', () => {
    expect(parseGraphLog(logOutput([{ sha: A, trailer: 'maybe\n' }]))[0]?.review).toBeNull();
  });

  it('reads nothing from empty output and skips a record without a valid commit id', () => {
    expect(parseGraphLog('')).toEqual([]);
    expect(parseGraphLog(logOutput([{ sha: 'not-a-commit' }, { sha: A }])).map((commit) => commit.sha)).toEqual([A]);
  });

  it('reads sha-256 commit ids too', () => {
    const id = 'e'.repeat(64);

    expect(parseGraphLog(logOutput([{ sha: id, parents: ['f'.repeat(64)] }]))[0]).toMatchObject({ sha: id, parents: ['f'.repeat(64)] });
  });
});

describe('parseRefNames (the %D of git log --decorate=full)', () => {
  it('reads the branch HEAD is on, other local branches, remote branches and tags', () => {
    const refs = parseRefNames('HEAD -> refs/heads/main, refs/remotes/origin/main, refs/remotes/origin/HEAD, refs/heads/feature/x, tag: refs/tags/v1.0');

    expect(refs).toEqual({
      head: true,
      headBranch: 'main',
      local: ['main', 'feature/x'],
      remote: [{ remote: 'origin', name: 'main' }],
      tags: ['v1.0'],
    });
  });

  it('reads a detached HEAD as a lone HEAD without a branch', () => {
    expect(parseRefNames('HEAD, refs/remotes/origin/main')).toEqual({
      head: true,
      headBranch: null,
      local: [],
      remote: [{ remote: 'origin', name: 'main' }],
      tags: [],
    });
  });

  it('keeps slashes in branch names and splits a remote branch at its first slash', () => {
    const refs = parseRefNames('refs/remotes/upstream/team/feature/x, refs/heads/team/feature/x');

    expect(refs.remote).toEqual([{ remote: 'upstream', name: 'team/feature/x' }]);
    expect(refs.local).toEqual(['team/feature/x']);
  });

  it('keeps the name of a local branch that looks like a remote branch apart from the remote branch', () => {
    const refs = parseRefNames('refs/heads/origin/odd, refs/remotes/origin/odd');

    expect(refs.local).toEqual(['origin/odd']);
    expect(refs.remote).toEqual([{ remote: 'origin', name: 'odd' }]);
  });

  it('reads several tags, annotated or not, and leaves out refs that are no branch or tag (the stash, notes)', () => {
    const refs = parseRefNames('tag: refs/tags/v2, tag: refs/tags/v1, refs/stash, refs/notes/commits');

    expect(refs.tags).toEqual(['v2', 'v1']);
    expect(refs.local).toEqual([]);
    expect(refs.remote).toEqual([]);
  });

  it('reads nothing from an empty decoration', () => {
    expect(parseRefNames('')).toEqual({ head: false, headBranch: null, local: [], remote: [], tags: [] });
  });

  it('takes a name without a prefix (a git that ignores --decorate=full) as a local branch, and a tag as a tag', () => {
    const refs = parseRefNames('HEAD -> main, tag: v1, feature/x');

    expect(refs).toMatchObject({ head: true, headBranch: 'main', local: ['main', 'feature/x'], tags: ['v1'] });
  });
});
