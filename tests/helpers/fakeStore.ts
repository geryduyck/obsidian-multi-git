import type { DiscoveryResult } from '../../src/core/discovery/RepoDiscovery';
import type { GitCheck } from '../../src/core/git/GitEnvironment';
import { RepoStore, type RepoStoreOptions } from '../../src/core/repo/RepoStore';
import type { RepoInfo } from '../../src/core/repo/types';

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
}

/** A RepoStore wired to fakes: no process, no disk. Call `await store.rescan()` to fill it. */
export function createFakeStore(repos: readonly RepoInfo[], options: Partial<RepoStoreOptions> = {}): FakeStore {
  const discovery = { result: { status: 'ok', repos: [...repos] } as DiscoveryResult };
  const git = { check: GIT_OK };
  const status = new Map<string, string>();
  const store = new RepoStore({
    checkGit: () => Promise.resolve(git.check),
    discover: () => Promise.resolve(discovery.result),
    createRunner: (info) => ({
      raw: () => Promise.resolve(''),
      read: (args) => {
        if (args[0] === 'remote') return Promise.resolve('origin\n');
        // Questions that answer "no" by printing nothing: no merge in progress.
        if (args[0] === 'rev-parse' || args[0] === 'symbolic-ref') return Promise.resolve('');
        const output = status.get(info.id) ?? statusOutput('main');
        // The full status is read with -z: entries end with a NUL byte instead of a new line.
        return Promise.resolve(args.includes('-z') ? output.replace(/\n/g, '\0') : output);
      },
    }),
    ...options,
  });
  return { store, discovery, git, status };
}
