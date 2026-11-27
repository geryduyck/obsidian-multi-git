/**
 * Real-git test fixtures.
 *
 * Every sandbox lives in its own temp folder and uses an isolated git configuration (see
 * scripts/lib/isolated-git.mjs): the real user and system config are never read, the default
 * branch is `main`, credentials are never prompted for, and git refuses to run outside the sandbox.
 * Sandboxes are removed automatically after each test; a sandbox created with `{ persistent: true }`
 * (for example in `beforeAll`) is left alone and must be removed with `cleanup()` in `afterAll`.
 */
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

import { afterEach } from 'vitest';

import { createGitRunner, createIsolatedHome, isolatedGitEnv } from '../../scripts/lib/isolated-git.mjs';

export interface Identity {
  name: string;
  email: string;
}

export interface Sandbox {
  /** Real path of the temp folder that holds everything of this sandbox. */
  readonly root: string;
  /** Throw-away HOME with the isolated global git config. */
  readonly home: string;
  /** Environment for spawning git (or code that spawns git) with the isolated configuration. */
  readonly env: NodeJS.ProcessEnv;
  /** Runs git in `cwd` (must be inside the sandbox) and returns stdout without trailing whitespace. Throws with stderr on failure. */
  git(cwd: string, ...args: string[]): string;
  /** Joins path segments below the sandbox root. */
  path(...segments: string[]): string;
  /** Writes a file (creating folders) and returns its absolute path. */
  writeFile(cwd: string, repoPath: string, content: string): string;
  /** Removes the sandbox. Safe to call more than once. */
  cleanup(): void;
}

export interface Clone extends Identity {
  /** Absolute path of the working copy. */
  readonly dir: string;
}

export interface Collaboration {
  readonly sandbox: Sandbox;
  /** Absolute path of the bare remote. */
  readonly remote: string;
  /** The clone that created the repository and made the initial commit. */
  readonly author: Clone;
  /** A second clone with a different identity, as a colleague would have. */
  readonly reviewer: Clone;
}

const live = new Set<Sandbox>();

afterEach(() => {
  for (const sandbox of [...live]) sandbox.cleanup();
});

export interface SandboxOptions {
  /** Keep the sandbox after the current test. The caller must call `cleanup()`. */
  persistent?: boolean;
}

/** Creates an isolated sandbox in the system temp folder. */
export function createSandbox(prefix = 'mgit-test-', options: SandboxOptions = {}): Sandbox {
  const root = realpathSync(mkdtempSync(join(tmpdir(), prefix)));
  const home = join(root, '.home');
  createIsolatedHome(home);
  const env = isolatedGitEnv(home);
  const run = createGitRunner({ env, allowedRoots: [root] });

  const sandbox: Sandbox = {
    root,
    home,
    env,
    git: (cwd, ...args) => run(cwd, ...args),
    path: (...segments) => join(root, ...segments),
    writeFile(cwd, repoPath, content) {
      const target = join(cwd, repoPath);
      mkdirSync(dirname(target), { recursive: true });
      writeFileSync(target, content);
      return target;
    },
    cleanup() {
      live.delete(sandbox);
      rmSync(root, { recursive: true, force: true });
    },
  };
  if (!options.persistent) live.add(sandbox);
  return sandbox;
}

/** Sets the identity (`user.name`, `user.email`) of one repository, so commits made there are attributed to it. */
export function setIdentity(sandbox: Sandbox, dir: string, identity: Identity): void {
  sandbox.git(dir, 'config', 'user.name', identity.name);
  sandbox.git(dir, 'config', 'user.email', identity.email);
}

/** Writes `repoPath`, stages everything and commits it. Returns the new commit sha. */
export function commitFile(sandbox: Sandbox, dir: string, repoPath: string, content: string, message: string): string {
  sandbox.writeFile(dir, repoPath, content);
  sandbox.git(dir, 'add', '--', repoPath);
  sandbox.git(dir, 'commit', '-m', message);
  return sandbox.git(dir, 'rev-parse', 'HEAD');
}

export interface CollaborationOptions {
  author?: Identity;
  reviewer?: Identity;
}

/**
 * Creates a bare remote plus two clones, `author` and `reviewer`, each with its own identity.
 * The author makes the initial commit on `main` (a README.md) and pushes it; the reviewer clones it.
 */
export function createCollaboration(options: CollaborationOptions = {}, sandbox: Sandbox = createSandbox()): Collaboration {
  const authorIdentity = options.author ?? { name: 'Alice Author', email: 'alice.author@example.test' };
  const reviewerIdentity = options.reviewer ?? { name: 'Rob Reviewer', email: 'rob.reviewer@example.test' };

  const remote = sandbox.path('remote.git');
  mkdirSync(remote);
  sandbox.git(remote, 'init', '--bare', '--initial-branch=main');

  const authorDir = sandbox.path('author');
  mkdirSync(authorDir);
  sandbox.git(authorDir, 'init', '--initial-branch=main');
  setIdentity(sandbox, authorDir, authorIdentity);
  sandbox.git(authorDir, 'remote', 'add', 'origin', remote);
  commitFile(sandbox, authorDir, 'README.md', '# Fixture project\n', 'Initial commit');
  sandbox.git(authorDir, 'push', '--set-upstream', 'origin', 'main');

  const reviewerDir = sandbox.path('reviewer');
  sandbox.git(sandbox.root, 'clone', remote, reviewerDir);
  setIdentity(sandbox, reviewerDir, reviewerIdentity);

  return {
    sandbox,
    remote,
    author: { ...authorIdentity, dir: authorDir },
    reviewer: { ...reviewerIdentity, dir: reviewerDir },
  };
}
