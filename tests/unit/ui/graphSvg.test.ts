import { describe, expect, it } from 'vitest';

import type { GraphEdge } from '../../../src/core/services/GraphService';
import { edgePath, graphWidth, LANE_WIDTH, laneX, MAX_GRAPH_LANES, ROW_HEIGHT } from '../../../src/ui/sidebar/graphSvg';

const edge = (kind: GraphEdge['kind'], from: number, to: number): GraphEdge => ({ kind, from, to, colourKey: null });

describe('the lines of the graph cell', () => {
  it('puts a lane in the middle of its 14 pixels, and a row is 28 pixels high', () => {
    expect(LANE_WIDTH).toBe(14);
    expect(ROW_HEIGHT).toBe(28);
    expect([laneX(0), laneX(1), laneX(3)]).toEqual([7, 21, 49]);
  });

  it('draws a line that stays in its lane straight: through the whole row, into the commit, out of the commit', () => {
    expect(edgePath(edge('through', 1, 1), 0)).toBe('M 21 0 V 28');
    expect(edgePath(edge('in', 2, 2), 2)).toBe('M 35 0 V 14');
    expect(edgePath(edge('out', 2, 2), 2)).toBe('M 35 14 V 28');
  });

  it('bends a line that changes lane, from where it is to where it goes', () => {
    // Two lines run together: the one in lane 1 ends in lane 0 at the bottom of the row.
    expect(edgePath(edge('through', 1, 0), 0)).toBe('M 21 0 C 21 14, 7 14, 7 28');
    // A line from the lane above to the lane of the commit, and from the commit to the lane of its parent.
    expect(edgePath(edge('in', 2, 1), 1)).toBe('M 35 0 C 35 7, 21 7, 21 14');
    expect(edgePath(edge('out', 0, 2), 0)).toBe('M 7 14 C 7 21, 35 21, 35 28');
  });

  it('has room for the lanes of a row, but never more than ten', () => {
    expect(graphWidth(1)).toBe(14);
    expect(graphWidth(3)).toBe(42);
    expect(graphWidth(50)).toBe(MAX_GRAPH_LANES * LANE_WIDTH);
    expect(graphWidth(0)).toBe(14);
  });
});
