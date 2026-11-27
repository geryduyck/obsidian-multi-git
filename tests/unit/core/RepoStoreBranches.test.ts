import { describe, expect, it } from 'vitest';

import type { BranchSnapshot } from '../../../src/core/repo/types';
import { createFakeStore, fakeRepo, mainOnlySnapshot, statusOutput } from '../../helpers/fakeStore';

function snapshotWith(...names: string[]): BranchSnapshot {
  const base = mainOnlySnapshot();
  return {
    ...base,
    listing: {
      ...base.listing,
      local: [...base.listing.local, ...names.map((name) => ({ ...(base.listing.local[0] as (typeof base.listing.local)[number]), name, current: false }))],
    },
  };
}

describe('RepoStore: branches (technical plan 3.8)', () => {
  it('reads the branches with the status of the selected repository, and keeps the default branch', async () => {
    const fake = createFakeStore([fakeRepo('a')]);
    fake.branches.set('a', snapshotWith('feature/x'));
    await fake.store.rescan();

    await fake.store.refreshSelected();

    const state = fake.store.getState('a');
    expect(state?.defaultBranch).toBe('main');
    expect(state?.branches?.local.map((branch) => branch.name)).toEqual(['main', 'feature/x']);
  });

  it('tells the listeners when the branches changed, and stays quiet when they did not', async () => {
    const fake = createFakeStore([fakeRepo('a')]);
    await fake.store.rescan();
    const seen: string[] = [];
    fake.store.on('branchesChanged', (id) => seen.push(id));

    await fake.store.refreshBranches('a');
    await fake.store.refreshBranches('a');
    expect(seen).toEqual(['a']);

    fake.branches.set('a', snapshotWith('new-branch'));
    await fake.store.refreshBranches('a');
    expect(seen).toEqual(['a', 'a']);
  });

  it('reads the branches again when a commit or a switch moved HEAD (also one made in a terminal)', async () => {
    const fake = createFakeStore([fakeRepo('a')]);
    await fake.store.rescan();
    await fake.store.refreshSelected();
    const seen: string[] = [];
    fake.store.on('branchesChanged', (id) => seen.push(id));

    fake.branches.set('a', snapshotWith('made-in-terminal'));
    fake.status.set('a', statusOutput('made-in-terminal'));
    await fake.store.refreshStatus('a');
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(seen).toEqual(['a']);
    expect(fake.store.getState('a')?.branches?.local.map((branch) => branch.name)).toContain('made-in-terminal');
  });

  it('keeps what it had when reading the branches fails', async () => {
    const fake = createFakeStore([fakeRepo('a')]);
    await fake.store.rescan();
    await fake.store.refreshBranches('a');
    const before = fake.store.getState('a')?.branches;

    const failing = createFakeStore([fakeRepo('a')], { loadBranches: () => Promise.reject(new Error('boom')) });
    await failing.store.rescan();
    await expect(failing.store.refreshBranches('a')).resolves.toBeUndefined();

    expect(before?.local).toHaveLength(1);
    expect(failing.store.getState('a')?.branches).toBeNull();
  });

  it('asks for the default branch to be detected again only when told to', async () => {
    const calls: boolean[] = [];
    const fake = createFakeStore([fakeRepo('a')], {
      loadBranches: (_id, options) => {
        calls.push(options.recomputeDefault);
        return Promise.resolve(mainOnlySnapshot());
      },
    });
    await fake.store.rescan();

    await fake.store.refreshBranches('a');
    await fake.store.refreshBranches('a', { recomputeDefault: true });

    expect(calls).toEqual([false, true]);
  });

  it('keeps the state of parked changes that clash, and tells the listeners', async () => {
    const fake = createFakeStore([fakeRepo('a')]);
    await fake.store.rescan();
    const seen: string[] = [];
    fake.store.on('mergeStateChanged', (id) => seen.push(id));

    fake.store.setParkedRestore('a', { branch: 'main', sha: 'abc', files: ['a.md'] });
    fake.store.setParkedRestore('a', { branch: 'main', sha: 'abc', files: ['a.md'] });
    expect(fake.store.getState('a')?.parkedRestore).toEqual({ branch: 'main', sha: 'abc', files: ['a.md'] });

    fake.store.setParkedRestore('a', null);
    expect(seen).toEqual(['a', 'a']);
    expect(fake.store.getState('a')?.parkedRestore).toBeNull();
  });

  it('can tell the screens that something about the branches changed that it did not read (a colour)', async () => {
    const fake = createFakeStore([fakeRepo('a')]);
    await fake.store.rescan();
    const seen: string[] = [];
    fake.store.on('branchesChanged', (id) => seen.push(id));

    fake.store.notifyBranchesChanged('a');
    fake.store.notifyBranchesChanged('unknown');

    expect(seen).toEqual(['a']);
  });
});
