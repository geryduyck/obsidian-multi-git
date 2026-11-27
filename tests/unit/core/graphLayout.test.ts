import { describe, expect, it } from 'vitest';

import { branchKeyOf, EMPTY_LAYOUT, type GraphEdge, type GraphRow, layoutPage, type LayoutState } from '../../../src/core/git/graphLayout';
import type { GraphCommit, GraphRefs } from '../../../src/core/git/graphLog';

/**
 * Hand-built histories, newest first (a commit always comes before its parents). Commits are named, and the names are the ids:
 * the layout only compares ids. `refs('main')` gives a commit the branch main, `refs('origin/x')` a remote branch, `refs('tag:v1')` a tag.
 */
function refs(...names: string[]): GraphRefs {
  const result: GraphRefs = { head: false, headBranch: null, local: [], remote: [], tags: [] };
  for (const name of names) {
    if (name.startsWith('tag:')) result.tags.push(name.slice(4));
    else if (name.startsWith('origin/')) result.remote.push({ remote: 'origin', name: name.slice('origin/'.length) });
    else result.local.push(name);
  }
  return result;
}

function commit(name: string, parents: string[] = [], ...refNames: string[]): GraphCommit {
  return { sha: name, parents, authorName: 'Test Person', authorEmail: 'test.person@example.test', at: 1_700_000_000, refs: refs(...refNames), subject: name, review: null };
}

const OPTIONS = { main: 'main' } as const;

/** One row as a short text: `name lane in[from>to] out[from>to] through[from>to]`, so a whole graph reads like a table. */
function describeRow(row: GraphRow): string {
  const part = (kind: GraphEdge['kind']): string =>
    row.edges
      .filter((edge) => edge.kind === kind)
      .map((edge) => `${edge.from}>${edge.to}`)
      .join(',');
  return `${row.commit.sha} lane=${row.lane} in[${part('in')}] out[${part('out')}] through[${part('through')}] active=${row.activeLanes} width=${row.width}`;
}

const layoutAll = (commits: GraphCommit[], state: LayoutState = EMPTY_LAYOUT): ReturnType<typeof layoutPage> => layoutPage(state, commits, OPTIONS);

describe('layoutPage: lanes (technical plan 3.7)', () => {
  it('keeps a linear history in one lane, each commit joined to the one before it', () => {
    const { rows, state } = layoutAll([commit('c', ['b'], 'main'), commit('b', ['a']), commit('a')]);

    expect(rows.map(describeRow)).toEqual([
      'c lane=0 in[] out[0>0] through[] active=1 width=1',
      'b lane=0 in[0>0] out[0>0] through[] active=1 width=1',
      'a lane=0 in[0>0] out[] through[] active=1 width=1',
    ]);
    expect(state.lanes).toEqual([]);
  });

  it('draws a branch and its merge: the branch gets a second lane and joins main again', () => {
    const { rows } = layoutAll([
      commit('M', ['main1', 'f2'], 'main'),
      commit('main1', ['base']),
      commit('f2', ['f1'], 'feature/x'),
      commit('f1', ['base']),
      commit('base'),
    ]);

    expect(rows.map(describeRow)).toEqual([
      // The merge: its first parent stays in lane 0, its second parent gets lane 1.
      'M lane=0 in[] out[0>0,0>1] through[] active=1 width=2',
      'main1 lane=0 in[0>0] out[0>0] through[1>1] active=2 width=2',
      'f2 lane=1 in[1>1] out[1>1] through[0>0] active=2 width=2',
      // The first parent of f1 is the base that lane 0 waits for already: the two lines run together, lane 1 is free again.
      'f1 lane=1 in[1>1] out[1>0] through[0>0] active=2 width=2',
      'base lane=0 in[0>0] out[] through[] active=1 width=1',
    ]);
  });

  it('puts two parallel branches in two lanes and lets them run together at the commit they share', () => {
    const { rows } = layoutAll([commit('x2', ['x1'], 'feature/a'), commit('y1', ['base'], 'feature/b'), commit('x1', ['base']), commit('base')]);

    expect(rows.map(describeRow)).toEqual([
      'x2 lane=0 in[] out[0>0] through[] active=1 width=1',
      'y1 lane=1 in[] out[1>1] through[0>0] active=2 width=2',
      // x1's lane stays (the lowest number), the line of lane 1 moves over to it.
      'x1 lane=0 in[0>0] out[0>0] through[1>0] active=2 width=2',
      'base lane=0 in[0>0] out[] through[] active=1 width=1',
    ]);
  });

  it('runs the line of a new tip into the lane that waits for its parent already', () => {
    // g starts in lane 1, but its parent p is waited for by lane 0 already: g's line goes left.
    const { rows } = layoutAll([commit('a', ['p'], 'one'), commit('g', ['p'], 'two'), commit('p')]);

    expect(rows.map(describeRow)).toEqual([
      'a lane=0 in[] out[0>0] through[] active=1 width=1',
      'g lane=1 in[] out[1>0] through[0>0] active=2 width=2',
      'p lane=0 in[0>0] out[] through[] active=1 width=1',
    ]);
  });

  it('draws an octopus merge with a lane for every parent after the first, and runs them together later', () => {
    const { rows } = layoutAll([
      commit('O', ['m', 'p2', 'p3'], 'main'),
      commit('p3', ['m'], 'feature/c'),
      commit('p2', ['m'], 'feature/b'),
      commit('m', ['base']),
      commit('base'),
    ]);

    expect(rows.map(describeRow)).toEqual([
      'O lane=0 in[] out[0>0,0>1,0>2] through[] active=1 width=3',
      // p3 is in lane 2: its parent m is waited for by lane 0, so its line goes left and lane 2 is free.
      'p3 lane=2 in[2>2] out[2>0] through[0>0,1>1] active=3 width=3',
      'p2 lane=1 in[1>1] out[1>0] through[0>0] active=2 width=2',
      'm lane=0 in[0>0] out[0>0] through[] active=1 width=1',
      'base lane=0 in[0>0] out[] through[] active=1 width=1',
    ]);
  });

  it('starts every root commit as its own line and reuses the lane of a root that ended', () => {
    const { rows, state } = layoutAll([commit('a2', ['a1']), commit('r1', [], 'orphan'), commit('a1'), commit('r2', [], 'other')]);

    expect(rows.map(describeRow)).toEqual([
      'a2 lane=0 in[] out[0>0] through[] active=1 width=1',
      // r1 is a root with no lane waiting for it: it takes lane 1, and its line ends at the commit.
      'r1 lane=1 in[] out[] through[0>0] active=2 width=2',
      'a1 lane=0 in[0>0] out[] through[] active=1 width=1',
      // Every line has ended: r2 starts again in lane 0.
      'r2 lane=0 in[] out[] through[] active=1 width=1',
    ]);
    expect(state.lanes).toEqual([]);
  });

  it('gives a commit that nobody waits for the first free lane, also a gap in the middle', () => {
    // lanes after c1: [p1, p2, p3]; p2 ends (root), leaving a gap that the next tip takes.
    const { rows } = layoutAll([
      commit('t1', ['p1'], 'a'),
      commit('t2', ['p2'], 'b'),
      commit('t3', ['p3'], 'c'),
      commit('p2'),
      commit('t4', ['p4'], 'd'),
    ]);

    expect(rows.map((row) => row.lane)).toEqual([0, 1, 2, 1, 1]);
  });

  it('keeps the lanes that are still waiting in the state it returns, with what they wait for', () => {
    const { state } = layoutAll([commit('M', ['p1', 'p2'], 'main')]);

    expect(state.lanes.map((lane) => lane?.sha)).toEqual(['p1', 'p2']);
  });

  it('does not change the state it was given', () => {
    const { state } = layoutAll([commit('M', ['p1', 'p2'], 'main')]);
    const frozen = JSON.stringify(state);
    Object.freeze(state);
    Object.freeze(state.lanes);

    layoutAll([commit('p2', ['x']), commit('p1', ['x']), commit('x')], state);

    expect(JSON.stringify(state)).toBe(frozen);
  });
});

describe('layoutPage: colours', () => {
  it('gives the lane of a branch tip the colour of that branch, remote branches by their name without the remote', () => {
    const { rows } = layoutAll([commit('f', ['b'], 'feature/x'), commit('r', ['b'], 'origin/feature/y'), commit('t', ['b'], 'tag:v1'), commit('b')]);

    expect(rows.map((row) => row.colourKey)).toEqual(['feature/x', 'feature/y', null, 'feature/x']);
  });

  it('prefers main over other branches on the same commit, then the branch HEAD is on', () => {
    expect(branchKeyOf(refs('feature/x', 'main', 'origin/main'), 'main')).toBe('main');
    expect(branchKeyOf({ ...refs('a', 'b'), head: true, headBranch: 'b' }, 'main')).toBe('b');
    expect(branchKeyOf(refs('a', 'b'), 'main')).toBe('a');
    expect(branchKeyOf(refs('origin/z'), 'main')).toBe('z');
    expect(branchKeyOf(refs('tag:v1'), 'main')).toBeNull();
  });

  it('keeps the first-parent chain of main in main, also past a commit that another branch points at', () => {
    const { rows } = layoutAll([commit('m3', ['m2'], 'main'), commit('m2', ['m1'], 'feature/new'), commit('m1', [])]);

    expect(rows.map((row) => row.colourKey)).toEqual(['main', 'main', 'main']);
  });

  it('turns a line into the colour of the branch that points at a commit further down, as for a branch made from another branch', () => {
    // feature/b was made from the tip of feature/a: below b1 the commits are those of feature/a.
    const { rows } = layoutAll([commit('b2', ['b1'], 'feature/b'), commit('b1', ['a2']), commit('a2', ['a1'], 'feature/a', 'origin/feature/a'), commit('a1', ['base']), commit('base')]);

    expect(rows.map((row) => row.colourKey)).toEqual(['feature/b', 'feature/b', 'feature/a', 'feature/a', 'feature/a']);
  });

  it('keeps the colour of a line at a commit that carries the same branch on the shared copy, or only a tag', () => {
    const { rows } = layoutAll([commit('t', ['m'], 'feature/x'), commit('m', ['o'], 'origin/feature/x'), commit('o', ['p'], 'tag:v1'), commit('p')]);

    expect(rows.map((row) => row.colourKey)).toEqual(['feature/x', 'feature/x', 'feature/x', 'feature/x']);
  });

  it('lets main win where a branch line arrives at the commit that main points at', () => {
    const { rows } = layoutAll([commit('f', ['m'], 'feature/x'), commit('m', ['b'], 'main'), commit('b')]);

    expect(rows.map((row) => row.colourKey)).toEqual(['feature/x', 'main', 'main']);
  });

  it('keeps the colour of the branch where a branch leaves main, and the colour of main after they ran together', () => {
    const { rows } = layoutAll([
      commit('f2', ['f1'], 'feature/x'),
      commit('m2', ['base'], 'main'),
      commit('f1', ['base']),
      commit('base', ['older']),
      commit('older'),
    ]);

    // f1 is still the branch; the line that carries on below base is main's (it waited there first).
    expect(rows.map((row) => row.colourKey)).toEqual(['feature/x', 'main', 'feature/x', 'main', 'main']);
    // Where they run together, the line of main moves into lane 0 and the branch keeps its own colour up to the commit.
    expect(rows[2]?.edges).toContainEqual({ kind: 'through', from: 1, to: 0, colourKey: 'main' });
    expect(rows[2]?.edges).toContainEqual({ kind: 'out', from: 0, to: 0, colourKey: 'feature/x' });
  });

  it('draws a merged branch that was removed in the colour it came from, and takes up the branch a later commit carries', () => {
    const { rows } = layoutAll([
      commit('M', ['m1', 'tip'], 'main'),
      commit('m1', ['base']),
      commit('tip', ['older']),
      commit('older', ['base'], 'feature/kept'),
      commit('base'),
    ]);

    const [, , tipRow, olderRow] = rows;
    // Nothing says what the lane of `tip` is: it carries the colour of the merge it came from.
    expect(tipRow?.colourKey).toBe('main');
    // `older` is still pointed at by a branch: from there on the lane has that colour.
    expect(olderRow?.colourKey).toBe('feature/kept');
  });

  it('draws a line that is only handed down in the colour of the lane it started from', () => {
    const { rows } = layoutAll([commit('M', ['m1', 'x'], 'feature/y'), commit('m1', []), commit('x', [])]);

    expect(rows[0]?.edges.filter((edge) => edge.kind === 'out').map((edge) => edge.colourKey)).toEqual(['feature/y', 'feature/y']);
    expect(rows[2]?.colourKey).toBe('feature/y');
  });
});

describe('layoutPage: paging (a page boundary can fall anywhere, also in the middle of a branch)', () => {
  /** Main with two merged branches, an octopus merge, a branch that stays open, a tag and a second root. Newest first. */
  const HISTORY: GraphCommit[] = [
    commit('open2', ['open1'], 'feature/open'),
    commit('O', ['m5', 'o1', 'o2'], 'main', 'origin/main'),
    commit('open1', ['m3']),
    commit('o2', ['m4']),
    commit('o1', ['m4']),
    commit('m5', ['m4']),
    commit('m4', ['M2', 'g2']),
    commit('g2', ['g1'], 'feature/g'),
    commit('g1', ['m3']),
    commit('M2', ['m3']),
    commit('m3', ['M1', 'f2'], 'tag:v2'),
    commit('f2', ['f1']),
    commit('f1', ['m2']),
    commit('M1', ['m2']),
    commit('m2', ['m1']),
    commit('m1', []),
    commit('other', ['rootb'], 'orphan'),
    commit('rootb', []),
  ];

  const whole = layoutPage(EMPTY_LAYOUT, HISTORY, OPTIONS);

  it('is a real graph: it uses several lanes and several kinds of lines', () => {
    expect(Math.max(...whole.rows.map((row) => row.width))).toBeGreaterThanOrEqual(4);
    expect(whole.rows.some((row) => row.edges.some((edge) => edge.kind === 'through' && edge.from !== edge.to))).toBe(true);
    expect(whole.rows.some((row) => row.commit.parents.length === 3)).toBe(true);
    expect(whole.state.lanes).toEqual([]);
  });

  it('gives exactly the same rows when the history is laid out page by page, for every page size', () => {
    for (let size = 1; size <= HISTORY.length; size++) {
      let state: LayoutState = EMPTY_LAYOUT;
      const rows: GraphRow[] = [];
      for (let start = 0; start < HISTORY.length; start += size) {
        const page = layoutPage(state, HISTORY.slice(start, start + size), OPTIONS);
        state = page.state;
        rows.push(...page.rows);
      }
      expect(rows, `page size ${size}`).toEqual(whole.rows);
      expect(state, `page size ${size}`).toEqual(whole.state);
    }
  });

  it('is not shaken by a boundary in the middle of a branch: the lanes that wait carry over to the next page', () => {
    // The boundary falls inside the lines of g and o (open branches).
    const first = layoutPage(EMPTY_LAYOUT, HISTORY.slice(0, 7), OPTIONS);
    expect(first.state.lanes.filter((lane) => lane !== null).length).toBeGreaterThan(1);

    const second = layoutPage(first.state, HISTORY.slice(7), OPTIONS);

    expect([...first.rows, ...second.rows]).toEqual(whole.rows);
  });
});
