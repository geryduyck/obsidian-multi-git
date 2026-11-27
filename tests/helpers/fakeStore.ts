import type { DiscoveryResult } from '../../src/core/discovery/RepoDiscovery';
import type { GitCheck } from '../../src/core/git/GitEnvironment';
import { RepoStore, type RepoStoreOptions } from '../../src/core/repo/RepoStore';
import type { RepoInfo } from '../../src/core/repo/types';

export const GIT_OK: GitCheck = { ok: true, path: '/usr/bin/git', version: '2.50.0', error: null };

export function fakeRepo(vaultPath: string): RepoInfo {
  return { id: vaultPath, name: vaultPath.split('/').pop() ?? vaultPath, vaultPath, absPath: `/vault/${vaultPath}` };
}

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
      read: (args) => Promise.resolve(args[0] === 'remote' ? 'origin\n' : (status.get(info.id) ?? statusOutput('main'))),
    }),
    ...options,
  });
  return { store, discovery, git, status };
}
