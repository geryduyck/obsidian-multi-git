import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import type { ChangesFixture } from './changesFixture';
import { commitFile } from './gitFixtures';

/** Adds a bare remote called `origin` to the fixture's repository and pushes `main` to it. Returns the remote's path. */
export function addRemote(f: ChangesFixture): string {
  const remote = f.sandbox.path('remote.git');
  f.sandbox.git(f.sandbox.root, 'init', '--bare', '--initial-branch=main', remote);
  f.git('remote', 'add', 'origin', remote);
  f.git('push', '-u', 'origin', 'main');
  f.git('remote', 'set-head', 'origin', 'main');
  return remote;
}

/** Commits a file on the current branch of the fixture's repository. */
export function commit(f: ChangesFixture, path: string, content: string, message = `Change ${path}`): string {
  return commitFile(f.sandbox, f.dir, path, content, message);
}

/** The current content of a file of the working tree, or null when it does not exist. */
export function read(f: ChangesFixture, path: string): string | null {
  const file = join(f.dir, path);
  return existsSync(file) ? readFileSync(file, 'utf8') : null;
}

/** The names of the local branches, sorted. */
export function localBranches(f: ChangesFixture): string[] {
  return f.git('for-each-ref', '--format=%(refname:short)', 'refs/heads').split('\n').filter(Boolean).sort();
}

/** The current branch name, or '(detached)'. */
export function currentBranch(f: ChangesFixture): string {
  const name = f.git('branch', '--show-current');
  return name === '' ? '(detached)' : name;
}

/** Number of entries in the stash list. */
export function stashCount(f: ChangesFixture): number {
  return f.git('stash', 'list').split('\n').filter(Boolean).length;
}
