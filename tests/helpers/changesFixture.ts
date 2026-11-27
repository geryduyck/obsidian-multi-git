import { mkdirSync } from 'node:fs';

import { GitRunner } from '../../src/core/git/GitRunner';
import { RepoStore } from '../../src/core/repo/RepoStore';
import type { RepoInfo } from '../../src/core/repo/types';
import { type ChangesLabels,ChangesService } from '../../src/core/services/ChangesService';
import { DiffService } from '../../src/core/services/DiffService';
import { sandboxRunnerConfig } from './fakeGit';
import { GIT_OK } from './fakeStore';
import { commitFile, createSandbox, type Sandbox, setIdentity } from './gitFixtures';

export const LABELS: ChangesLabels = { stage: 'Staging', unstage: 'Unstaging', discard: 'Discarding', commit: 'Committing' };

export interface ChangesFixture {
  sandbox: Sandbox;
  /** Absolute path of the repository (a project folder inside a vault folder of the sandbox). */
  dir: string;
  repo: RepoInfo;
  store: RepoStore;
  changes: ChangesService;
  diff: DiffService;
  /** Repositories whose open notes were "saved" before an operation, in order. */
  flushed: string[];
  git(...args: string[]): string;
  write(repoPath: string, content: string): string;
  /** Reads the status through the store (the way the UI does) and returns it. */
  status(): Promise<NonNullable<ReturnType<RepoStore['getState']>>['status']>;
}

export interface FixtureOptions {
  /** Make an initial commit with README.md. Default true. */
  commits?: boolean;
  /** Hook that runs before an operation reads or changes files (the "save open notes" step). */
  beforeWorkingTreeChange?: (repo: RepoInfo) => Promise<void>;
  sandbox?: Sandbox;
}

/** A real repository in a throw-away folder, a RepoStore that runs real git on it, and the Changes and Diff services. */
export async function createChangesFixture(options: FixtureOptions = {}): Promise<ChangesFixture> {
  const sandbox = options.sandbox ?? createSandbox();
  const dir = sandbox.path('vault', 'project');
  mkdirSync(dir, { recursive: true });
  sandbox.git(dir, 'init');
  setIdentity(sandbox, dir, { name: 'Test Person', email: 'test.person@example.test' });
  if (options.commits !== false) commitFile(sandbox, dir, 'README.md', '# Project\n', 'Initial commit');

  const repo: RepoInfo = { id: 'project', name: 'project', vaultPath: 'project', absPath: dir };
  const store = new RepoStore({
    checkGit: () => Promise.resolve(GIT_OK),
    discover: () => Promise.resolve({ status: 'ok', repos: [repo] }),
    createRunner: (info) => new GitRunner(info.absPath, () => sandboxRunnerConfig(sandbox)),
  });
  await store.rescan();

  const flushed: string[] = [];
  const changes = new ChangesService({
    store,
    labels: LABELS,
    beforeWorkingTreeChange: async (info) => {
      flushed.push(info.id);
      await options.beforeWorkingTreeChange?.(info);
    },
  });

  return {
    sandbox,
    dir,
    repo,
    store,
    changes,
    diff: new DiffService(store),
    flushed,
    git: (...args) => sandbox.git(dir, ...args),
    write: (repoPath, content) => sandbox.writeFile(dir, repoPath, content),
    status: async () => {
      await store.refreshStatus(repo.id);
      return store.getState(repo.id)?.status ?? null;
    },
  };
}
