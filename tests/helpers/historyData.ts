import type { GraphCommit, GraphRefs } from '../../src/core/services/GraphService';
import { NOW_SECONDS } from './branchData';

/** A commit id that reads like a number: `sha(26)` is `000...01a`. */
export function sha(index: number): string {
  return index.toString(16).padStart(40, '0');
}

export function refsOf(patch: Partial<GraphRefs> = {}): GraphRefs {
  return { head: false, headBranch: null, local: [], remote: [], tags: [], ...patch };
}

export interface FakeCommitOptions {
  subject?: string;
  author?: string;
  email?: string;
  /** Seconds before `NOW_SECONDS`. */
  ago?: number;
  refs?: Partial<GraphRefs>;
  review?: GraphCommit['review'];
}

/** A commit made up for a test. Without options it is two hours old, by Alice. */
export function fakeCommit(index: number, parents: readonly number[], options: FakeCommitOptions = {}): GraphCommit {
  return {
    sha: sha(index),
    parents: parents.map(sha),
    authorName: options.author ?? 'Alice Author',
    authorEmail: options.email ?? 'alice.author@example.test',
    at: NOW_SECONDS - (options.ago ?? 7200),
    refs: refsOf(options.refs),
    subject: options.subject ?? `Commit ${index}`,
    review: options.review ?? null,
  };
}

/** `count` commits in a row, newest first: commit `count` is on top, commit 1 is the first one. */
export function linearHistory(count: number): GraphCommit[] {
  return Array.from({ length: count }, (_, offset) => {
    const index = count - offset;
    return fakeCommit(index, index === 1 ? [] : [index - 1], { ago: 60 * offset + 60 });
  });
}

/**
 * A small history with a branch that was merged:
 *
 *   6  Merge feature/x (main, HEAD)       parents 5 and 4
 *   5  Work on main
 *   4  Finish the intro (feature/x)
 *   3  Start the intro
 *   2  Second commit
 *   1  First commit (root)
 */
export function branchyHistory(): GraphCommit[] {
  return [
    fakeCommit(6, [5, 4], { subject: 'Merge feature/x', ago: 600, refs: { head: true, headBranch: 'main', local: ['main'], remote: [{ remote: 'origin', name: 'main' }] } }),
    fakeCommit(5, [2], { subject: 'Work on main', ago: 3600 }),
    fakeCommit(4, [3], { subject: 'Finish the intro', ago: 7200, author: 'Bob Builder', email: 'bob.builder@example.test', refs: { local: ['feature/x'], tags: ['v1'] } }),
    fakeCommit(3, [2], { subject: 'Start the intro', ago: 86_400, author: 'Bob Builder', email: 'bob.builder@example.test' }),
    fakeCommit(2, [1], { subject: 'Second commit', ago: 172_800 }),
    fakeCommit(1, [], { subject: 'First commit', ago: 259_200 }),
  ];
}
