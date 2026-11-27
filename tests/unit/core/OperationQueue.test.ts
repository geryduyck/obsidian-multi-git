import { describe, expect, it } from 'vitest';

import { OperationQueue, type QueueState } from '../../../src/core/git/OperationQueue';

/** A promise that the test settles by hand. */
function deferred<T = void>(): { promise: Promise<T>; resolve: (value: T) => void; reject: (error: Error) => void } {
  let resolve!: (value: T) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

const tick = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));

describe('OperationQueue', () => {
  it('runs operations one at a time, in the order they were requested', async () => {
    const queue = new OperationQueue();
    const log: string[] = [];
    const first = deferred();
    const second = deferred();

    const a = queue.run('first', async () => {
      log.push('first starts');
      await first.promise;
      log.push('first ends');
      return 1;
    });
    const b = queue.run('second', async () => {
      log.push('second starts');
      await second.promise;
      log.push('second ends');
      return 2;
    });
    const c = queue.run('third', () => {
      log.push('third runs');
      return Promise.resolve(3);
    });

    await tick();
    expect(log).toEqual(['first starts']);

    first.resolve();
    await tick();
    expect(log).toEqual(['first starts', 'first ends', 'second starts']);

    second.resolve();
    expect(await Promise.all([a, b, c])).toEqual([1, 2, 3]);
    expect(log).toEqual(['first starts', 'first ends', 'second starts', 'second ends', 'third runs']);
  });

  it('keeps going after a failing operation, and rejects only the failing one', async () => {
    const queue = new OperationQueue();

    const failing = queue.run('fails', () => Promise.reject(new Error('boom')));
    const after = queue.run('after', () => Promise.resolve('fine'));

    await expect(failing).rejects.toThrow('boom');
    await expect(after).resolves.toBe('fine');
    expect(queue.busy).toBe(false);
  });

  it('turns a synchronous throw into a rejection and does not stall', async () => {
    const queue = new OperationQueue();

    const failing = queue.run('throws', () => {
      throw new Error('sync boom');
    });
    const after = queue.run('after', () => Promise.resolve(1));

    await expect(failing).rejects.toThrow('sync boom');
    await expect(after).resolves.toBe(1);
  });

  it('reports busy and the label of the running operation, and tells listeners when they change', async () => {
    const queue = new OperationQueue();
    const seen: QueueState[] = [];
    queue.onChange((state) => seen.push(state));
    const gate = deferred();

    expect(queue.busy).toBe(false);
    expect(queue.label).toBeNull();

    const a = queue.run('Committing', () => gate.promise);
    const b = queue.run('Switching branch', () => Promise.resolve());
    expect(queue.busy).toBe(true);
    expect(queue.label).toBe('Committing');
    expect(queue.size).toBe(2);

    gate.resolve();
    await Promise.all([a, b]);

    expect(queue.busy).toBe(false);
    expect(queue.label).toBeNull();
    expect(seen).toEqual([
      { busy: true, label: 'Committing' },
      { busy: true, label: 'Switching branch' },
      { busy: false, label: null },
    ]);
  });

  it('is up to date by the time the caller hears that an operation finished', async () => {
    const queue = new OperationQueue();

    await queue.run('only', () => Promise.resolve());
    expect(queue.busy).toBe(false);

    const first = queue.run('first', () => Promise.resolve());
    const second = queue.run('second', () => Promise.resolve());
    await first;
    expect(queue.busy).toBe(true);
    expect(queue.label).toBe('second');
    await second;
  });

  it('stops notifying a listener after it unsubscribes', async () => {
    const queue = new OperationQueue();
    const seen: QueueState[] = [];
    const stop = queue.onChange((state) => seen.push(state));
    stop();

    await queue.run('one', () => Promise.resolve());

    expect(seen).toEqual([]);
  });
});
