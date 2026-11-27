import type { ChangesFixture } from './changesFixture';
import { commitFile } from './gitFixtures';

/** Makes one commit that adds a file of its own. Returns the commit id. */
export function addCommit(f: ChangesFixture, name: string): string {
  return commitFile(f.sandbox, f.dir, `${name}.md`, `${name}\n`, name);
}

/** A merge commit (`--no-ff`) of the named branches into the current branch. Returns the commit id. */
export function mergeBranches(f: ChangesFixture, message: string, ...branches: string[]): string {
  f.git('merge', '--no-ff', '-m', message, ...branches);
  return f.git('rev-parse', 'HEAD');
}

/**
 * A history with everything the graph has to draw, in a repository that has one commit ("Initial commit") already:
 *
 *   - two branches (`feature/a`, then `feature/b` made from it) and a third one (`feature/c`) made from main
 *   - a merge of feature/a into main, and of main into feature/c (a merge whose second parent is main)
 *   - an octopus merge of two more branches (three parents)
 *   - a second root commit (an orphan branch), a tag, an annotated tag and a branch of the "shared copy" (a remote-tracking ref)
 *
 * Ends on `main`.
 */
export function buildBranchyHistory(f: ChangesFixture): void {
  addCommit(f, 'main-1');
  f.git('switch', '-c', 'feature/a');
  addCommit(f, 'a-1');
  addCommit(f, 'a-2');
  f.git('switch', '-c', 'feature/b');
  addCommit(f, 'b-1');
  f.git('switch', 'main');
  addCommit(f, 'main-2');
  f.git('switch', '-c', 'feature/c');
  addCommit(f, 'c-1');
  f.git('switch', 'main');
  addCommit(f, 'main-3');
  mergeBranches(f, 'Merge feature/a', 'feature/a');
  f.git('tag', 'v1');
  f.git('switch', 'feature/c');
  addCommit(f, 'c-2');
  mergeBranches(f, 'Merge main into feature/c', 'main');
  f.git('switch', 'main');
  addCommit(f, 'main-4');
  f.git('switch', '-c', 'octo/one');
  addCommit(f, 'o-1');
  f.git('switch', 'main');
  f.git('switch', '-c', 'octo/two');
  addCommit(f, 'o-2');
  f.git('switch', 'main');
  mergeBranches(f, 'Octopus merge', 'octo/one', 'octo/two');
  f.git('tag', '-a', 'v2', '-m', 'Version 2');
  f.git('update-ref', 'refs/remotes/origin/main', 'HEAD');
  f.git('switch', '--orphan', 'orphan');
  addCommit(f, 'orphan-root');
  f.git('switch', 'main');
}
