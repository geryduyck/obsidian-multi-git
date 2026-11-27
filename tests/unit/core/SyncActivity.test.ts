import { describe, expect, it } from 'vitest';

import type { GitCommandRunner, RawOptions } from '../../../src/core/git/GitRunner';
import { SyncService } from '../../../src/core/services/SyncService';
import { createFakeStore, fakeRepo } from '../../helpers/fakeStore';
import { ManualClock, ManualScheduler } from '../../helpers/manualTime';

const ID = 'project';

/** A runner whose network command waits until the test lets it finish or kills it. */
function createHangingRunner(): { runner: GitCommandRunner; options: () => RawOptions | null; finish: () => void } {
  let captured: RawOptions | null = null;
  let finish: () => void = () => undefined;
  const runner: GitCommandRunner = {
    read: (args) => Promise.resolve(args[0] === 'remote' ? 'origin\n' : ''),
    raw: (_args, options) => {
      captured = options ?? null;
      return new Promise<string>((resolve, reject) => {
        finish = () => {
          resolve('');
        };
        options?.signal?.addEventListener('abort', () => {
          reject(new Error('Abort signal received'));
        });
      });
    },
  };
  return { runner, options: () => captured, finish: () => { finish(); } };
}

async function setup(stallAfterMs = 60_000): Promise<{
  sync: SyncService;
  scheduler: ManualScheduler;
  hanging: ReturnType<typeof createHangingRunner>;
  events: string[];
}> {
  const hanging = createHangingRunner();
  const fake = createFakeStore([fakeRepo(ID)], { createRunner: () => hanging.runner });
  await fake.store.rescan();
  const scheduler = new ManualScheduler(new ManualClock());
  const sync = new SyncService({
    store: fake.store,
    labels: { fetch: 'Fetching', pull: 'Pulling', push: 'Pushing' },
    getRemoteName: () => 'origin',
    now: () => scheduler.clock.now,
    scheduler,
    stallAfterMs,
  });
  const events: string[] = [];
  sync.onActivityChange((id) => {
    const activity = sync.activity(id);
    events.push(activity === null ? 'ended' : activity.stalled ? 'stalled' : 'running');
  });
  return { sync, scheduler, hanging, events };
}

const started = async (hanging: ReturnType<typeof createHangingRunner>): Promise<void> => {
  while (hanging.options() === null) await new Promise((resolve) => setTimeout(resolve, 0));
};

describe('SyncService activity: the button offers Cancel after 60 seconds without progress (functional plan 8)', () => {
  it('is stalled only after 60 seconds without progress, and ends when the command ends', async () => {
    const { sync, scheduler, hanging, events } = await setup();
    const fetching = sync.fetch(ID);
    await started(hanging);

    expect(sync.activity(ID)).toMatchObject({ action: 'fetch', stalled: false });
    scheduler.advance(59_999);
    expect(sync.activity(ID)?.stalled).toBe(false);
    scheduler.advance(1);
    expect(sync.activity(ID)?.stalled).toBe(true);

    hanging.finish();
    await expect(fetching).resolves.toEqual({ status: 'fetched' });
    expect(sync.activity(ID)).toBeNull();
    expect(events).toEqual(['running', 'stalled', 'ended']);
    expect(scheduler.pending).toBe(0);
  });

  it('progress from git starts the 60 seconds again, and a stalled action that shows progress is not stalled any more', async () => {
    const { sync, scheduler, hanging, events } = await setup();
    const fetching = sync.fetch(ID);
    await started(hanging);

    scheduler.advance(50_000);
    hanging.options()?.onProgress?.();
    scheduler.advance(50_000);
    expect(sync.activity(ID)?.stalled).toBe(false);
    scheduler.advance(10_000);
    expect(sync.activity(ID)?.stalled).toBe(true);

    hanging.options()?.onProgress?.();
    expect(sync.activity(ID)?.stalled).toBe(false);
    scheduler.advance(60_000);
    expect(sync.activity(ID)?.stalled).toBe(true);

    hanging.finish();
    await fetching;
    expect(events).toEqual(['running', 'stalled', 'running', 'stalled', 'ended']);
  });

  it('Cancel aborts the signal that the git command was given, and the action ends as "cancelled" without an error', async () => {
    const { sync, hanging, scheduler } = await setup();
    const fetching = sync.fetch(ID);
    await started(hanging);

    expect(sync.cancel(ID)).toBe(true);

    expect(hanging.options()?.signal?.aborted).toBe(true);
    await expect(fetching).resolves.toEqual({ status: 'cancelled' });
    expect(sync.activity(ID)).toBeNull();
    expect(scheduler.pending).toBe(0);
    expect(sync.cancel(ID)).toBe(false);
  });

  it('uses the network environment and a signal for every command that talks to the remote', async () => {
    const { sync, hanging } = await setup();
    const fetching = sync.fetch(ID);
    await started(hanging);

    expect(hanging.options()?.network).toBe(true);
    expect(hanging.options()?.signal).toBeInstanceOf(AbortSignal);
    expect(typeof hanging.options()?.onProgress).toBe('function');

    hanging.finish();
    await fetching;
  });
});
