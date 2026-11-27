import type { DiscoveryResult } from '../../src/core/discovery/RepoDiscovery';
import type { GitCheck } from '../../src/core/git/GitEnvironment';
import { RepoStore, type RepoStoreOptions } from '../../src/core/repo/RepoStore';
import type { BranchSnapshot, RepoInfo } from '../../src/core/repo/types';

export const GIT_OK: GitCheck = { ok: true, path: '/usr/bin/git', version: '2.50.0', error: null };

export function fakeRepo(vaultPath: string): RepoInfo {
  return { id: vaultPath, name: vaultPath.split('/').pop() ?? vaultPath, vaultPath, absPath: `/vault/${vaultPath}` };
}

/** What `git status --porcelain=v2` prints for a clean (or, with `dirty`, a changed) repository on a branch. */
export function statusOutput(branch: string, dirty = false): string {
  const header = `# branch.oid 1111111111111111111111111111111111111111\n# branch.head ${branch}\n`;
  return dirty ? `${header}1 .M N... 100644 100644 100644 aaaa bbbb notes/plan.md\n` : header;
}

export interface FakeStore {
  store: RepoStore;
  discovery: { result: DiscoveryResult };
  git: { check: GitCheck };
  /** What `git status` says per repository id (clean `main` when not set). */
  status: Map<string, string>;
  /** What the branch service reports per repository id. Without an entry: the repository has `main` only, and main is the default branch. */
  branches: Map<string, BranchSnapshot>;
  /** The names `git remote` prints, for every repository. Empty it for a repository without a remote. */
  remotes: string[];
}

/** A repository that has a `main` branch only. */
export function mainOnlySnapshot(): BranchSnapshot {
  return {
    listing: {
      local: [{ name: 'main', sha: 'a'.repeat(40), upstream: null, ahead: null, behind: null, upstreamGone: false, date: 1_700_000_000, current: true, aheadOfDefault: null, behindDefault: null }],
      remote: [],
      recent: [],
    },
    defaultBranch: 'main',
    parked: [],
  };
}

/** A RepoStore wired to fakes: no process, no disk. Call `await store.rescan()` to fill it. */
export function createFakeStore(repos: readonly RepoInfo[], options: Partial<RepoStoreOptions> = {}): FakeStore {
  const discovery = { result: { status: 'ok', repos: [...repos] } as DiscoveryResult };
  const git = { check: GIT_OK };
  const status = new Map<string, string>();
  const branches = new Map<string, BranchSnapshot>();
  const remotes = ['origin'];
  const store = new RepoStore({
    loadBranches: (id) => Promise.resolve(branches.get(id) ?? mainOnlySnapshot()),
    checkGit: () => Promise.resolve(git.check),
    discover: () => Promise.resolve(discovery.result),
    createRunner: (info) => ({
      raw: () => Promise.resolve(''),
      read: (args) => {
        if (args[0] === 'remote') return Promise.resolve(remotes.map((name) => `${name}\n`).join(''));
        // Questions that answer "no" by printing nothing: no merge in progress.
        if (args[0] === 'rev-parse' || args[0] === 'symbolic-ref') return Promise.resolve('');
        const output = status.get(info.id) ?? statusOutput('main');
        // The full status is read with -z: entries end with a NUL byte instead of a new line.
        return Promise.resolve(args.includes('-z') ? output.replace(/\n/g, '\0') : output);
      },
    }),
    ...options,
  });
  return { store, discovery, git, status, branches, remotes };
}
