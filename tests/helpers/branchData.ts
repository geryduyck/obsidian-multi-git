import type { BranchSnapshot, LocalBranch, ParkedEntry, RemoteBranch } from '../../src/core/repo/types';

const SHA = 'a'.repeat(40);
/** A fixed "now" for the relative dates: 2023-11-14 22:13:20 UTC. */
export const NOW_SECONDS = 1_700_000_000;

export function local(name: string, patch: Partial<LocalBranch> = {}): LocalBranch {
  return {
    name,
    sha: SHA,
    upstream: null,
    ahead: null,
    behind: null,
    upstreamGone: false,
    date: NOW_SECONDS - 3600,
    current: false,
    aheadOfDefault: 0,
    behindDefault: 0,
    ...patch,
  };
}

export function remote(name: string, patch: Partial<RemoteBranch> = {}): RemoteBranch {
  return { remote: 'origin', name, sha: SHA, date: NOW_SECONDS - 7200, ...patch };
}

export function snapshot(options: { local: LocalBranch[]; remote?: RemoteBranch[]; recent?: string[]; parked?: ParkedEntry[]; defaultBranch?: string | null }): BranchSnapshot {
  return {
    listing: { local: options.local, remote: options.remote ?? [], recent: options.recent ?? [] },
    defaultBranch: options.defaultBranch === undefined ? 'main' : options.defaultBranch,
    parked: options.parked ?? [],
  };
}

/** `main` is the default branch and `current` is the branch HEAD is on (its status line must say the same). */
export function sampleSnapshot(current = 'feature/intro'): BranchSnapshot {
  return snapshot({
    local: [
      local('feature/old', { date: NOW_SECONDS - 86_400 * 3, aheadOfDefault: 1, behindDefault: 0 }),
      local('feature/intro', {
        current: current === 'feature/intro',
        upstream: 'origin/feature/intro',
        ahead: 1,
        behind: 2,
        aheadOfDefault: 3,
        behindDefault: 1,
        date: NOW_SECONDS - 600,
      }),
      local('main', { current: current === 'main', aheadOfDefault: null, behindDefault: null, date: NOW_SECONDS - 86_400 * 10, upstream: 'origin/main', ahead: 0, behind: 0 }),
      local('same-as-main', { aheadOfDefault: 0, behindDefault: 0 }),
      local('only-behind', { aheadOfDefault: 0, behindDefault: 4 }),
    ],
    remote: [remote('main'), remote('feature/intro'), remote('colleague/work', { date: NOW_SECONDS - 86_400 })],
    recent: ['feature/old', 'main', 'feature/intro'],
    parked: [{ branch: 'feature/old', sha: 'b'.repeat(40) }],
  });
}
