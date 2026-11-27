import type { Scheduler } from '../../src/shared/scheduler';

/** A clock that only moves when a test says so. */
export class ManualClock {
  constructor(public now = 1_700_000_000_000) {}
}

/** A scheduler on a manual clock: `advance(ms)` moves the clock and runs what became due, in order. */
export class ManualScheduler implements Scheduler {
  private readonly tasks: { at: number; run: () => void; cancelled: boolean }[] = [];

  constructor(readonly clock: ManualClock = new ManualClock()) {}

  schedule(callback: () => void, delayMs: number): () => void {
    const task = { at: this.clock.now + delayMs, run: callback, cancelled: false };
    this.tasks.push(task);
    return () => {
      task.cancelled = true;
    };
  }

  /** Number of tasks that wait and were not cancelled. */
  get pending(): number {
    return this.tasks.filter((task) => !task.cancelled).length;
  }

  advance(ms: number): void {
    const target = this.clock.now + ms;
    for (;;) {
      const due = this.tasks
        .filter((task) => !task.cancelled && task.at <= target)
        .sort((a, b) => a.at - b.at)[0];
      if (!due) break;
      due.cancelled = true;
      this.clock.now = Math.max(this.clock.now, due.at);
      due.run();
    }
    this.clock.now = target;
  }
}
