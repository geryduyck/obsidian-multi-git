import type { GraphEdge, GraphRow } from '../../core/services/GraphService';
import { BRANCH_COLOUR_PROPERTY } from '../../shared/ColourDot';

/** Height of one row of the history, in pixels. Fixed, so the list can be windowed. */
export const ROW_HEIGHT = 28;

/** Width of one lane, in pixels. */
export const LANE_WIDTH = 14;

/** The graph cell never grows beyond this many lanes: a commit in a lane further out is cut off rather than pushing the text away. */
export const MAX_GRAPH_LANES = 10;

const NODE_RADIUS = 4;
const MIDDLE = ROW_HEIGHT / 2;

/** Turns the name of a branch (what the layout calls a colour) into a colour. `null` is main's neutral colour. */
export type ColourOfKey = (key: string | null) => string | null;

/** Horizontal middle of a lane. */
export function laneX(lane: number): number {
  return lane * LANE_WIDTH + LANE_WIDTH / 2;
}

/** How wide the drawing of a row that needs `lanes` lanes is. */
export function graphWidth(lanes: number): number {
  return Math.max(1, Math.min(lanes, MAX_GRAPH_LANES)) * LANE_WIDTH;
}

/** The path of one line: a straight line when it stays in its lane, otherwise a smooth bend between the two lanes. */
export function edgePath(edge: GraphEdge, nodeLane: number): string {
  // An "in" line ends at the commit (the middle of the row), an "out" line starts there, the others cross the whole row.
  const topY = edge.kind === 'out' ? MIDDLE : 0;
  const bottomY = edge.kind === 'in' ? MIDDLE : ROW_HEIGHT;
  const x0 = laneX(edge.kind === 'out' ? nodeLane : edge.from);
  const x1 = laneX(edge.kind === 'in' ? nodeLane : edge.to);
  if (x0 === x1) return `M ${x0} ${topY} V ${bottomY}`;
  const bend = (bottomY - topY) / 2;
  return `M ${x0} ${topY} C ${x0} ${topY + bend}, ${x1} ${bottomY - bend}, ${x1} ${bottomY}`;
}

function setColour(el: SVGElement, colour: string | null): void {
  if (colour !== null) el.setCssProps({ [BRANCH_COLOUR_PROPERTY]: colour });
}

/**
 * Draws the graph cell of one row (functional plan 12): one inline SVG with the lines that pass, come in and go out, and the
 * commit on top. The colours are CSS custom properties, so the stylesheet decides how a line looks; a review note is drawn as a ring.
 */
export function drawGraphCell(parent: HTMLElement, row: GraphRow, colourOf: ColourOfKey): SVGElement {
  const width = graphWidth(row.width);
  const svg = parent.createSvg('svg', {
    cls: 'mgit-graph',
    attr: { width, height: ROW_HEIGHT, viewBox: `0 0 ${width} ${ROW_HEIGHT}`, 'aria-hidden': 'true', focusable: 'false' },
  });
  for (const edge of row.edges) {
    // createSvg adds a string as ONE class token and throws on a space, so several classes go in as an array.
    const path = svg.createSvg('path', { cls: ['mgit-graph__edge', `mgit-graph__edge--${edge.kind}`], attr: { d: edgePath(edge, row.lane) } });
    setColour(path, colourOf(edge.colourKey));
  }
  const node = svg.createSvg('circle', {
    cls: row.commit.review === null ? ['mgit-graph__node'] : ['mgit-graph__node', 'mgit-graph__node--review'],
    attr: { cx: laneX(row.lane), cy: MIDDLE, r: NODE_RADIUS },
  });
  setColour(node, colourOf(row.colourKey));
  return svg;
}
