import { mkdirSync } from 'node:fs';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { GitRunner } from '../../src/core/git/GitRunner';
import { RepoStore } from '../../src/core/repo/RepoStore';
import type { RepoInfo } from '../../src/core/repo/types';
import { BranchColourService } from '../../src/core/services/BranchColourService';
import { BranchService } from '../../src/core/services/BranchService';
import { type ChangesLabels,ChangesService } from '../../src/core/services/ChangesService';
import { ConflictService } from '../../src/core/services/ConflictService';
import { DiffService } from '../../src/core/services/DiffService';
import { ParkedChangesService } from '../../src/core/services/ParkedChangesService';
import { SwitchFlow } from '../../src/core/services/SwitchFlow';
import { DEFAULT_PALETTE } from '../../src/settings/types';
import { sandboxRunnerConfig } from './fakeGit';
import { GIT_OK } from './fakeStore';
import { commitFile, createSandbox, type Sandbox, setIdentity } from './gitFixtures';

export const LABELS: ChangesLabels = { stage: 'Staging', unstage: 'Unstaging', discard: 'Discarding', commit: 'Committing' };

const BRANCH_LABELS = { create: 'Creating', switch: 'Switching', checkout: 'Checking out', rename: 'Renaming', delete: 'Deleting' };

export interface ChangesFixture {
  sandbox: Sandbox;
  /** Absolute path of the repository (a project folder inside a vault folder of the sandbox). */
  dir: string;
  repo: RepoInfo;
  store: RepoStore;
  changes: ChangesService;
  diff: DiffService;
  branches: BranchService;
  parked: ParkedChangesService;
  switchFlow: SwitchFlow;
  /** Settles conflicts. Its vault writes go straight to the file system and are recorded in `writes`. */
  conflicts: ConflictService;
  /** `<repoPath>` of every file the conflict service wrote (the vault writes of the plugin), in order. */
  writes: string[];
  colours: BranchColourService;
  /** The colours the colour service stored, by branch name. */
  storedColours: Record<string, string>;
  /** The main branch the user chose in the settings (by repository id), for the default branch tests. */
  overrides: Record<string, string>;
  /** Names of the branches whose colours changed (`onChange` of the colour service). */
  colourChanges: string[];
  /** Repositories whose open notes were "saved" before an operation, in order. */
  flushed: string[];
  git(...args: string[]): string;
  write(repoPath: string, content: string): string;
  /** Reads the status through the store (the way the UI does) and returns it. */
  status(): Promise<NonNullable<ReturnType<RepoStore['getState']>>['status']>;
}

export interface FixtureOptions {
  /** Use this existing repository (for example a clone) instead of making a new one. */
  existingDir?: string;
  /** How long git may stay silent before it is stopped (default: the real 60 seconds). */
  blockTimeoutMs?: number;
  /** Receives every git command that the store's runner is asked to run (`raw: fetch origin`, `read: status ...`). */
  log?: string[];
  /** Make an initial commit with README.md. Default true. */
  commits?: boolean;
  /** Hook that runs before an operation reads or changes files (the "save open notes" step). */
  beforeWorkingTreeChange?: (repo: RepoInfo) => Promise<void>;
  /** How long a look at the shared copy (the delete dialog) may stay silent. Default: the real limit of the branch service. */
  inspectTimeoutMs?: number;
  sandbox?: Sandbox;
}

/** A real repository in a throw-away folder, a RepoStore that runs real git on it, and the Changes and Diff services. */
export async function createChangesFixture(options: FixtureOptions = {}): Promise<ChangesFixture> {
  const sandbox = options.sandbox ?? createSandbox();
  const dir = options.existingDir ?? sandbox.path('vault', 'project');
  if (options.existingDir === undefined) {
    mkdirSync(dir, { recursive: true });
    sandbox.git(dir, 'init');
    setIdentity(sandbox, dir, { name: 'Test Person', email: 'test.person@example.test' });
    if (options.commits !== false) commitFile(sandbox, dir, 'README.md', '# Project\n', 'Initial commit');
  }

  const repo: RepoInfo = { id: 'project', name: 'project', vaultPath: 'project', absPath: dir };
  const overrides: Record<string, string> = {};
  const storedColours: Record<string, string> = {};
  const colourChanges: string[] = [];
  // The branch service and the store need each other: the store reads branches through the service.
  const services: { branches: BranchService | null; conflicts: ConflictService | null } = { branches: null, conflicts: null };
  const store = new RepoStore({
    checkGit: () => Promise.resolve(GIT_OK),
    discover: () => Promise.resolve({ status: 'ok', repos: [repo] }),
    createRunner: (info) => {
      const runner = new GitRunner(info.absPath, () => sandboxRunnerConfig(sandbox), undefined, { blockTimeoutMs: options.blockTimeoutMs });
      const { log } = options;
      if (!log) return runner;
      return {
        raw: (args, rawOptions) => {
          log.push(`raw: ${args.join(' ')}`);
          return runner.raw(args, rawOptions);
        },
        read: (args) => {
          log.push(`read: ${args.join(' ')}`);
          return runner.read(args);
        },
      };
    },
    loadBranches: (id, loadOptions) => {
      if (!services.branches) throw new Error('The branch service is not ready.');
      return services.branches.snapshot(id, loadOptions);
    },
    detectMergeContext: (id, status) => (services.conflicts ? services.conflicts.detect(id, status) : Promise.resolve(null)),
  });
  await store.rescan();

  const flushed: string[] = [];
  const beforeWorkingTreeChange = async (info: RepoInfo): Promise<void> => {
    flushed.push(info.id);
    await options.beforeWorkingTreeChange?.(info);
  };
  const changes = new ChangesService({ store, labels: LABELS, beforeWorkingTreeChange });

  const colours = new BranchColourService({
    storage: {
      read: () => storedColours,
      write: (_id, next) => {
        for (const key of Object.keys(storedColours)) delete storedColours[key];
        Object.assign(storedColours, next);
      },
    },
    getPalette: () => DEFAULT_PALETTE,
    getDefaultBranch: (id) => store.getState(id)?.defaultBranch ?? null,
    onChange: (id) => {
      colourChanges.push(id);
    },
  });
  const parked = new ParkedChangesService({ store, labels: { park: 'Parking', restore: 'Restoring' }, beforeWorkingTreeChange });
  const branches = new BranchService({
    store,
    labels: BRANCH_LABELS,
    getRemoteName: () => 'origin',
    getDefaultOverride: (id) => overrides[id],
    beforeWorkingTreeChange,
    parked,
    colours,
    inspectTimeoutMs: options.inspectTimeoutMs,
  });
  services.branches = branches;
  const writes: string[] = [];
  const conflicts = new ConflictService({
    store,
    labels: { resolve: 'Resolving', finish: 'Finishing', cancel: 'Cancelling' },
    parked,
    writeText: async (info, repoPath, text) => {
      writes.push(repoPath);
      await writeFile(join(info.absPath, repoPath), text);
    },
    beforeWorkingTreeChange,
  });
  services.conflicts = conflicts;
  const switchFlow = new SwitchFlow({ store, branches, parked, beforeWorkingTreeChange });

  return {
    sandbox,
    dir,
    repo,
    store,
    changes,
    branches,
    parked,
    switchFlow,
    conflicts,
    writes,
    colours,
    storedColours,
    overrides,
    colourChanges,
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
