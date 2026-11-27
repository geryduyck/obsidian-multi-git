import type { GraphCommit, GraphRefs } from './graphLog';

/**
 * The lanes of the history graph (technical plan 3.7). A pure, incremental function: `layoutPage(state, commits)` places the
 * commits of one page on lanes and returns the state the next page continues from, so laying out page by page gives exactly the
 * rows of laying out everything at once.
 *
 * A lane is a vertical line that waits for one commit (the parent of the commit above). A commit takes the first lane waiting for
 * it, or the first free lane when no lane waits for it (the tip of a branch); then its lane waits for its first parent, and every
 * further parent of a merge gets a lane too. A parent that a lane waits for already is not given a second lane: the lines run
 * together at once, as `git log --graph` draws them (the lane with the lowest number stays).
 *
 * Lane colours: a commit that carries a branch gives the lane that branch's colour from there down, main (the default branch)
 * always wins, and a lane that is not known to belong to a branch hands down the colour of the lane it came from. Colours are branch NAMES here: the
 * screen turns them into colours, so this file knows nothing about palettes.
 */

/** One line of a row. `from` and `to` are lane numbers. */
export interface GraphEdge {
  /**
   *   in       comes from above (lane `from`) and ends at the commit
   *   out      starts at the commit and goes down to lane `to`
   *   through  passes the row without touching the commit: from lane `from` at the top to lane `to` at the bottom (they differ
   *            when two lines run together)
   */
  kind: 'in' | 'out' | 'through';
  from: number;
  to: number;
  /** Name of the branch whose colour the line has. Null: the neutral colour. */
  colourKey: string | null;
}

/** What the screen needs to draw the graph cell of one commit. */
export interface GraphRow {
  commit: GraphCommit;
  /** The lane of the commit. */
  lane: number;
  /** Colour of the commit's own lane (a branch name, null for the neutral colour). */
  colourKey: string | null;
  edges: GraphEdge[];
  /** How many lines are alive at the height of the commit: the lanes that wait for something, plus the commit's own. */
  activeLanes: number;
  /** Number of lanes the row needs room for (the highest lane it touches, plus one). */
  width: number;
}

/** A lane that waits for the commit `sha`. */
export interface Lane {
  sha: string;
  colourKey: string | null;
  /** True while the colour was only handed down (a lane that nothing is known about): a branch found further down takes over. */
  inferred: boolean;
}

/** Where the layout of the next page starts: which commit each lane waits for. */
export interface LayoutState {
  readonly lanes: readonly (Lane | null)[];
}

export const EMPTY_LAYOUT: LayoutState = { lanes: [] };

export interface LayoutOptions {
  /** Name of the main branch. Its colour is the neutral one and its first-parent chain keeps it. */
  main: string | null;
}

/** The branch a commit carries, as the name its lane takes the colour of: main first, then the branch HEAD is on, then the others. */
export function branchKeyOf(refs: GraphRefs, main: string | null): string | null {
  const remote = refs.remote.map((ref) => ref.name);
  if (main !== null && (refs.local.includes(main) || remote.includes(main))) return main;
  if (refs.headBranch !== null) return refs.headBranch;
  return refs.local[0] ?? remote[0] ?? null;
}

function firstFree(lanes: readonly (Lane | null)[]): number {
  const free = lanes.indexOf(null);
  return free < 0 ? lanes.length : free;
}

function laneWaitingFor(lanes: readonly (Lane | null)[], sha: string): number {
  return lanes.findIndex((lane) => lane !== null && lane.sha === sha);
}

/** Places one commit on the lanes (which it changes) and returns its row. */
function placeCommit(lanes: (Lane | null)[], commit: GraphCommit, options: LayoutOptions): GraphRow {
  const waiting: number[] = [];
  lanes.forEach((lane, index) => {
    if (lane !== null && lane.sha === commit.sha) waiting.push(index);
  });
  const alive = lanes.flatMap((lane, index) => (lane === null ? [] : [index]));
  const own = branchKeyOf(commit.refs, options.main);

  const lane = waiting[0] ?? firstFree(lanes);
  // The colour of the commit's lane. Main wins: its first-parent chain keeps the neutral colour, past commits that other branches point
  // at. Otherwise the line goes on in the colour it has, unless this commit is pointed at by a branch of its own: the commits below
  // belong to that branch (a branch made from another one is stacked on top of it). A line that nothing is known about hands its
  // colour down until a commit with a branch turns up.
  let colour: { key: string | null; inferred: boolean };
  const sure = waiting.map((index) => lanes[index]).find((entry) => entry !== null && entry !== undefined && !entry.inferred);
  const names = [...commit.refs.local, ...commit.refs.remote.map((ref) => ref.name)];
  if (own !== null && own === options.main) colour = { key: own, inferred: false };
  else if (sure && (own === null || sure.colourKey === options.main || (sure.colourKey !== null && names.includes(sure.colourKey)))) colour = { key: sure.colourKey, inferred: false };
  else if (own !== null) colour = { key: own, inferred: false };
  else colour = { key: lanes[waiting[0] ?? -1]?.colourKey ?? null, inferred: true };

  const edges: GraphEdge[] = [];
  for (const index of alive) {
    const entry = lanes[index];
    if (!entry) continue;
    if (waiting.includes(index)) edges.push({ kind: 'in', from: index, to: lane, colourKey: entry.colourKey });
    else edges.push({ kind: 'through', from: index, to: index, colourKey: entry.colourKey });
  }
  for (const index of waiting) lanes[index] = null;

  const [first, ...others] = commit.parents;
  if (first !== undefined) {
    const existing = laneWaitingFor(lanes, first);
    if (existing < 0) {
      lanes[lane] = { sha: first, colourKey: colour.key, inferred: colour.inferred };
      edges.push({ kind: 'out', from: lane, to: lane, colourKey: colour.key });
    } else {
      // Another line waits for this parent already: the two run together, and the lane with the lowest number stays.
      const joined = lanes[existing];
      const mergedColour = joinColours(colour, joined, options.main);
      if (existing < lane) {
        edges.push({ kind: 'out', from: lane, to: existing, colourKey: colour.key });
        if (joined) lanes[existing] = { ...joined, ...mergedColour };
      } else {
        const moving = edges.find((edge) => edge.kind === 'through' && edge.from === existing);
        if (moving) moving.to = lane;
        edges.push({ kind: 'out', from: lane, to: lane, colourKey: colour.key });
        lanes[existing] = null;
        lanes[lane] = { sha: first, ...mergedColour };
      }
    }
  }

  for (const parent of others) {
    const existing = laneWaitingFor(lanes, parent);
    if (existing >= 0) {
      edges.push({ kind: 'out', from: lane, to: existing, colourKey: lanes[existing]?.colourKey ?? null });
    } else {
      const target = firstFree(lanes);
      lanes[target] = { sha: parent, colourKey: colour.key, inferred: true };
      edges.push({ kind: 'out', from: lane, to: target, colourKey: colour.key });
    }
  }

  const touched = [...alive, lane, ...edges.flatMap((edge) => [edge.from, edge.to])];
  return {
    commit,
    lane,
    colourKey: colour.key,
    edges,
    activeLanes: new Set([...alive, lane]).size,
    width: Math.max(...touched) + 1,
  };
}

/**
 * The colour of a line where two lines run together: main wins, otherwise the line that was there first (`joined`, the lane that
 * waited for the commit already) keeps its colour.
 */
function joinColours(coming: { key: string | null; inferred: boolean }, joined: Lane | null | undefined, main: string | null): { colourKey: string | null; inferred: boolean } {
  if (!joined) return { colourKey: coming.key, inferred: coming.inferred };
  if (main !== null && coming.key === main && !coming.inferred) return { colourKey: coming.key, inferred: false };
  return { colourKey: joined.colourKey, inferred: joined.inferred && coming.inferred };
}

/**
 * Lays out one page of commits (newest first, a commit never before its parents) on top of what the earlier pages left. Returns
 * the rows of this page and the state for the next one. The state that came in is not changed.
 */
export function layoutPage(state: LayoutState, commits: readonly GraphCommit[], options: LayoutOptions): { state: LayoutState; rows: GraphRow[] } {
  const lanes = [...state.lanes];
  const rows = commits.map((commit) => placeCommit(lanes, commit, options));
  while (lanes.length > 0 && lanes[lanes.length - 1] === null) lanes.pop();
  return { state: { lanes }, rows };
}
