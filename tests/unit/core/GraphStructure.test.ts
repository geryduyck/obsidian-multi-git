import { describe, expect, it } from 'vitest';

import { GraphService } from '../../../src/core/services/GraphService';
import { createChangesFixture } from '../../helpers/changesFixture';
import { buildBranchyHistory } from '../../helpers/graphFixture';

/** One commit of `git log --graph`: the drawing in front of the commit id, and the connector lines under it up to the next commit. */
interface GitGraphRow {
  sha: string;
  prefix: string;
  connectors: string[];
}

/** Reads the drawing of `git log --graph --all --topo-order --format=%H`. A line with a commit id is a commit, other lines are connectors. */
function readGitGraph(output: string): GitGraphRow[] {
  const rows: GitGraphRow[] = [];
  for (const line of output.split('\n')) {
    if (line === '') continue;
    const match = /^([*|\\/ _.-]*?)([0-9a-f]{40})$/.exec(line);
    if (match) rows.push({ sha: match[2] ?? '', prefix: match[1] ?? '', connectors: [] });
    else rows.at(-1)?.connectors.push(line);
  }
  return rows;
}

/**
 * What is compared with `git log --graph --all --topo-order`, and why it is only this:
 *
 * git packs its columns to the left and draws extra lines to shift them, while Multi Git keeps every line in its lane and
 * leaves a gap where a line ended. So the lane NUMBERS may differ (a gap, or a line that git moved). What has to be the same is
 * the structure that those numbers stand for:
 *
 *   - the order of the commits;
 *   - for every commit, how many lines are alive at its height (git: the `*` and `|` in front of the id, Multi Git: `activeLanes`);
 *   - which commits are merges (git draws a `\` line under them, we have more than one parent);
 *   - which other commits are forks, where the line of a commit runs into a line that waits for its parent already (git draws
 *     a `/` line under them, we have a line whose lane changes). A root commit is left out of this: git shifts the columns to its
 *     right with a `/` line, we leave the lane free.
 */
describe('the layout has the structure of `git log --graph --all --topo-order`', () => {
  it('on a repository with branches, merges, an octopus merge, a root commit, tags and a remote branch', async () => {
    const f = await createChangesFixture();
    buildBranchyHistory(f);
    const service = new GraphService(f.store);

    const session = service.open(f.repo.id, { scope: 'all', pageSize: 1000, main: 'main' });
    await session.loadNext();
    const ours = session.rows;
    const git = readGitGraph(f.git('log', '--graph', '--all', '--topo-order', '--format=%H'));

    expect(ours).toHaveLength(16);
    expect(ours.map((row) => row.commit.sha)).toEqual(git.map((row) => row.sha));

    ours.forEach((row, index) => {
      const theirs = git[index];
      const name = `${row.commit.subject} (row ${index})`;
      expect(row.activeLanes, `lines alive at ${name}`).toBe((theirs?.prefix.match(/[*|]/g) ?? []).length);
      const merge = row.commit.parents.length > 1;
      expect(merge, `merge row ${name}`).toBe(theirs?.connectors.some((line) => line.includes('\\')));
      if (row.commit.parents.length === 1) {
        const fork = row.edges.some((edge) => edge.from !== edge.to);
        expect(fork, `fork row ${name}`).toBe(theirs?.connectors.some((line) => line.includes('/')));
      }
    });

    // The history has the shapes the comparison is about: merges, an octopus merge, forks and a second root commit.
    expect(ours.some((row) => row.commit.parents.length === 3)).toBe(true);
    expect(ours.filter((row) => row.commit.parents.length === 2).length).toBeGreaterThanOrEqual(2);
    expect(ours.filter((row) => row.commit.parents.length === 1 && row.edges.some((edge) => edge.from !== edge.to)).length).toBeGreaterThanOrEqual(2);
    expect(ours.filter((row) => row.commit.parents.length === 0)).toHaveLength(2);
    expect(Math.max(...ours.map((row) => row.activeLanes))).toBeGreaterThanOrEqual(3);
  });

  it('also when the history is read in small pages', async () => {
    const f = await createChangesFixture();
    buildBranchyHistory(f);
    const service = new GraphService(f.store);

    const whole = service.open(f.repo.id, { scope: 'all', pageSize: 1000, main: 'main' });
    await whole.loadNext();
    const paged = service.open(f.repo.id, { scope: 'all', pageSize: 4, main: 'main' });
    while (!paged.ended) await paged.loadNext();

    expect(paged.rows).toEqual(whole.rows);
  });
});
