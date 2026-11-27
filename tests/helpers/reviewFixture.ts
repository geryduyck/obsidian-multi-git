import { MergeFlow } from '../../src/core/services/MergeFlow';
import { MergeService } from '../../src/core/services/MergeService';
import { ReviewFlow } from '../../src/core/services/ReviewFlow';
import { ReviewService } from '../../src/core/services/ReviewService';
import { type Collaboration, commitFile, createCollaboration } from './gitFixtures';
import { createSyncFixtureFor, type SyncFixture } from './syncFixture';

export const ID = 'project';

export const REVIEW_LABELS = {
  note: 'Writing a review note',
  subjects: { requested: 'Review requested', 'changes-requested': 'Changes requested', approved: 'Approved' },
} as const;

/** One person's clone: its own store, sync service, review service and flows, all working on real git in the sandbox. */
export interface ReviewSide extends Omit<SyncFixture, 'collab' | 'colleaguePush' | 'remoteBranch'> {
  reviews: ReviewService;
  mergeService: MergeService;
  mergeFlow: MergeFlow;
  reviewFlow: ReviewFlow;
}

export interface ReviewFixture {
  collab: Collaboration;
  /** The author clone ("Alice Author"): makes the branches. */
  alice: ReviewSide;
  /** The reviewer clone ("Rob Reviewer"): looks at them. */
  rob: ReviewSide;
  /** Alice makes a branch with one commit per entry (`[path, content]`), pushes it and goes back to main. Returns the commit ids, oldest first. */
  aliceBranch(name: string, commits: readonly (readonly [string, string])[]): string[];
  /** Alice adds one more commit to a branch that is on the shared copy, and pushes it. */
  aliceCommits(name: string, path: string, content: string): string;
  /** The commit a branch of the shared copy points to. */
  remoteTip(branch: string): string;
  /** The names of the branches on the shared copy. */
  remoteBranches(): string[];
  /** Rob's `git` in his clone, Alice's `git` in hers. */
  robGit(...args: string[]): string;
  aliceGit(...args: string[]): string;
}

async function createSide(collab: Collaboration, dir: string): Promise<ReviewSide> {
  const f = await createSyncFixtureFor(collab.sandbox, dir);
  await f.store.refreshSelected();
  const beforeWorkingTreeChange = (repo: { id: string }): Promise<void> => {
    f.flushed.push(repo.id);
    return Promise.resolve();
  };
  const mergeService = new MergeService({ store: f.store, labels: { merge: 'Merging', abort: 'Taking the merge back' }, beforeWorkingTreeChange });
  const mergeFlow = new MergeFlow({
    store: f.store,
    merge: mergeService,
    switchFlow: f.switchFlow,
    sync: f.sync,
    branches: f.branches,
    parked: f.parked,
    getRemoteName: () => 'origin',
    beforeWorkingTreeChange,
  });
  const reviews = new ReviewService({ store: f.store, sync: f.sync, labels: REVIEW_LABELS, getRemoteName: () => 'origin' });
  const reviewFlow = new ReviewFlow({ store: f.store, reviews, sync: f.sync, merge: mergeFlow, getRemoteName: () => 'origin' });
  return { ...f, reviews, mergeService, mergeFlow, reviewFlow };
}

/** A bare remote with two people (`createCollaboration`), each with a store, the services and the flows of a review. */
export async function createReviewFixture(): Promise<ReviewFixture> {
  const collab = createCollaboration();
  const { sandbox } = collab;
  const alice = await createSide(collab, collab.author.dir);
  const rob = await createSide(collab, collab.reviewer.dir);
  return {
    collab,
    alice,
    rob,
    aliceBranch: (name, commits) => {
      sandbox.git(collab.author.dir, 'switch', '-c', name);
      const ids = commits.map(([path, content]) => commitFile(sandbox, collab.author.dir, path, content, `Add ${path}`));
      sandbox.git(collab.author.dir, 'push', '-u', 'origin', name);
      sandbox.git(collab.author.dir, 'switch', 'main');
      return ids;
    },
    aliceCommits: (name, path, content) => {
      sandbox.git(collab.author.dir, 'switch', name);
      const sha = commitFile(sandbox, collab.author.dir, path, content, `Update ${path}`);
      sandbox.git(collab.author.dir, 'push', 'origin', name);
      sandbox.git(collab.author.dir, 'switch', 'main');
      return sha;
    },
    remoteTip: (branch) => sandbox.git(collab.remote, 'rev-parse', `refs/heads/${branch}`),
    remoteBranches: () => sandbox.git(collab.remote, 'for-each-ref', '--format=%(refname:short)', 'refs/heads').split('\n').filter(Boolean).sort(),
    robGit: (...args) => sandbox.git(collab.reviewer.dir, ...args),
    aliceGit: (...args) => sandbox.git(collab.author.dir, ...args),
  };
}
