import { describe, expect, it, vi } from 'vitest';

import type { DetectedMerge } from '../../../src/core/conflicts/mergeContext';
import { createFakeStore, fakeRepo, statusOutput } from '../../helpers/fakeStore';

const conflictLine = (path: string): string => `u UU N... 100644 100644 100644 100644 aaaa bbbb cccc ${path}\n`;
const withConflicts = (...paths: string[]): string => statusOutput('main') + paths.map(conflictLine).join('');

async function setup(detect?: (...args: never[]) => Promise<DetectedMerge | null>) {
  const fake = createFakeStore([fakeRepo('a')], detect ? { detectMergeContext: detect as never } : {});
  await fake.store.rescan();
  const changes: string[] = [];
  fake.store.on('mergeStateChanged', (id) => changes.push(id));
  return { fake, store: fake.store, changes };
}

const settle = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));

describe('RepoStore: the merge state (technical plan 3.5 and 3.8)', () => {
  it('lets a flow register where a merge came from, with the names of the sides and what happens afterwards', async () => {
    const { fake, store, changes } = await setup();
    fake.status.set('a', withConflicts('notes.md'));
    await store.refreshStatus('a');
    const onFinished = vi.fn();

    store.setMergeContext('a', { context: 'merge', theirsLabel: 'feature/intro', onFinished });

    const state = store.getMergeState('a');
    expect(state).toMatchObject({ context: 'merge', mineLabel: 'main', theirsLabel: 'feature/intro', source: 'started', files: ['notes.md'] });
    expect(state?.onFinished).toBe(onFinished);
    expect(changes.length).toBeGreaterThan(0);
  });

  it('takes the names the flow gives, and forgets the merge when told to', async () => {
    const { fake, store } = await setup();
    fake.status.set('a', withConflicts('notes.md'));
    await store.refreshStatus('a');

    store.setMergeContext('a', { context: 'pull', mineLabel: 'feature/x', theirsLabel: 'origin/feature/x' });
    expect(store.getMergeState('a')).toMatchObject({ mineLabel: 'feature/x', theirsLabel: 'origin/feature/x' });

    store.setMergeContext('a', null);
    expect(store.getMergeState('a')).toBeNull();
  });

  it('forgets the merge when a status read finds nothing in progress any more (resolved in a terminal)', async () => {
    const { fake, store } = await setup();
    fake.status.set('a', withConflicts('notes.md'));
    await store.refreshStatus('a');
    store.setMergeContext('a', { context: 'pull', theirsLabel: 'origin/main' });

    fake.status.set('a', statusOutput('main'));
    await store.refreshStatus('a');

    expect(store.getMergeState('a')).toBeNull();
  });

  it('remembers every file that was in conflict, so the progress can say "1 of 3 resolved"', async () => {
    const { fake, store } = await setup();
    fake.status.set('a', withConflicts('a.md', 'b.md', 'c.md'));
    await store.refreshStatus('a');
    store.setMergeContext('a', { context: 'pull', theirsLabel: 'origin/main' });

    fake.status.set('a', withConflicts('b.md', 'c.md'));
    await store.refreshStatus('a');

    expect(store.getMergeState('a')?.files).toEqual(['a.md', 'b.md', 'c.md']);
    expect(store.getState('a')?.status?.conflicted.map((file) => file.path)).toEqual(['b.md', 'c.md']);
  });

  it('makes up a generic "external" merge at once for conflicts nobody announced, then takes what the detection found', async () => {
    let answer: (found: DetectedMerge | null) => void = () => undefined;
    const detect = vi.fn(() => new Promise<DetectedMerge | null>((resolve) => (answer = resolve)));
    const { fake, store } = await setup(detect);
    fake.status.set('a', withConflicts('notes.md'));

    await store.refreshStatus('a');
    expect(store.getMergeState('a')).toMatchObject({ context: 'external', theirsLabel: null, source: 'detected' });
    expect(detect).toHaveBeenCalledTimes(1);

    answer({ context: 'external', mineLabel: 'main', theirsLabel: 'feature/terminal' });
    await settle();
    expect(store.getMergeState('a')).toMatchObject({ context: 'external', theirsLabel: 'feature/terminal', source: 'detected', files: ['notes.md'] });
  });

  it('never lets a late detection replace what a flow registered', async () => {
    let answer: (found: DetectedMerge | null) => void = () => undefined;
    const detect = vi.fn(() => new Promise<DetectedMerge | null>((resolve) => (answer = resolve)));
    const { fake, store } = await setup(detect);
    fake.status.set('a', withConflicts('notes.md'));
    await store.refreshStatus('a');

    store.setMergeContext('a', { context: 'pull', theirsLabel: 'origin/main' });
    answer({ context: 'external', mineLabel: 'main', theirsLabel: 'something-else' });
    await settle();

    expect(store.getMergeState('a')).toMatchObject({ context: 'pull', theirsLabel: 'origin/main', source: 'started' });
  });

  it('takes a detected restore of parked changes together with the restore it belongs to', async () => {
    const detect = vi.fn(() =>
      Promise.resolve<DetectedMerge | null>({ context: 'parkedRestore', mineLabel: 'main', theirsLabel: 'main', parkedRestore: { branch: 'main', sha: 'abc', files: ['notes.md'] } }),
    );
    const { fake, store } = await setup(detect);
    fake.status.set('a', withConflicts('notes.md'));

    await store.refreshStatus('a');
    await settle();

    expect(store.getMergeState('a')).toMatchObject({ context: 'parkedRestore', source: 'detected' });
    expect(store.getState('a')?.parkedRestore).toEqual({ branch: 'main', sha: 'abc', files: ['notes.md'] });
  });

  it('a restore of parked changes is a merge of its own, and it waits even when every file is resolved', async () => {
    const { fake, store } = await setup();
    await store.refreshStatus('a');

    store.setParkedRestore('a', { branch: 'feature/intro', sha: 'abc', files: ['notes.md'] });
    expect(store.getMergeState('a')).toMatchObject({ context: 'parkedRestore', mineLabel: 'feature/intro', files: ['notes.md'] });

    // No conflict left and no merge in progress: the restore still waits for "Finish".
    fake.status.set('a', statusOutput('main'));
    await store.refreshStatus('a');
    expect(store.getMergeState('a')?.context).toBe('parkedRestore');

    store.setParkedRestore('a', null);
    expect(store.getMergeState('a')).toBeNull();
  });

  it('clearing the merge also ends the restore of parked changes', async () => {
    const { store } = await setup();
    store.setParkedRestore('a', { branch: 'main', sha: 'abc', files: ['notes.md'] });

    store.clearMergeState('a');

    expect(store.getMergeState('a')).toBeNull();
    expect(store.getState('a')?.parkedRestore).toBeNull();
  });
});
