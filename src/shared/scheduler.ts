/**
 * Timer access behind a small interface, so code that debounces can be tested without real
 * timers and never touches a global timer function directly.
 */
export interface Scheduler {
  /** Runs `callback` once after `delayMs`. Returns the function that cancels it. */
  schedule(callback: () => void, delayMs: number): () => void;
}

/** The real scheduler. Uses the window timers, which also work in pop-out windows. */
export const windowScheduler: Scheduler = {
  schedule(callback, delayMs) {
    const id = window.setTimeout(callback, delayMs);
    return () => {
      window.clearTimeout(id);
    };
  },
};

/** Calls `run` once, `delayMs` after the last `trigger`. `flush` runs it now when something is pending. */
export class Debouncer {
  private cancel: (() => void) | null = null;

  constructor(
    private readonly run: () => void,
    private readonly delayMs: number,
    private readonly scheduler: Scheduler = windowScheduler,
  ) {}

  get pending(): boolean {
    return this.cancel !== null;
  }

  trigger(): void {
    this.cancel?.();
    this.cancel = this.scheduler.schedule(() => {
      this.cancel = null;
      this.run();
    }, this.delayMs);
  }

  /** Runs the pending call right now. Returns whether there was one. */
  flush(): boolean {
    if (!this.cancel) return false;
    this.cancel();
    this.cancel = null;
    this.run();
    return true;
  }

  /** Drops the pending call without running it. */
  cancelPending(): void {
    this.cancel?.();
    this.cancel = null;
  }
}
