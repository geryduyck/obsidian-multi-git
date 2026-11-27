import { TypedEmitter } from '../../shared/emitter';

export interface QueueState {
  /** True while an operation runs or waits. */
  busy: boolean;
  /** Label of the operation that runs now, or of the next one waiting. Null when idle. */
  label: string | null;
}

interface Job {
  label: string;
  /** Runs the operation. Returns the function that settles the caller's promise, so it can happen after the queue state is final. */
  execute: () => Promise<() => void>;
}

/**
 * Runs the operations of one repository one after the other, in the order they were requested
 * (technical plan 3.2). Everything that changes the index, the working tree, refs or the stash goes
 * through `run`. A failing operation rejects its own promise and never blocks the ones behind it.
 */
export class OperationQueue {
  private readonly waiting: Job[] = [];
  private running: Job | null = null;
  private published: QueueState = { busy: false, label: null };
  private readonly emitter = new TypedEmitter<{ change: QueueState }>();

  get busy(): boolean {
    return this.state().busy;
  }

  /** Label of the operation in progress (or the next one waiting), for the spinner tooltip. */
  get label(): string | null {
    return this.state().label;
  }

  /** Number of operations that run or wait. */
  get size(): number {
    return this.waiting.length + (this.running ? 1 : 0);
  }

  run<T>(label: string, operation: () => Promise<T>): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      this.waiting.push({
        label,
        execute: async () => {
          try {
            const value = await operation();
            return () => {
              resolve(value);
            };
          } catch (error) {
            return () => {
              reject(error instanceof Error ? error : new Error(String(error)));
            };
          }
        },
      });
      this.publish();
      void this.pump();
    });
  }

  /** Calls `listener` whenever `busy` or `label` changes. Returns the function that stops listening. */
  onChange(listener: (state: QueueState) => void): () => void {
    return this.emitter.on('change', listener);
  }

  private state(): QueueState {
    const current = this.running ?? this.waiting[0] ?? null;
    return { busy: current !== null, label: current?.label ?? null };
  }

  private publish(): void {
    const next = this.state();
    if (next.busy === this.published.busy && next.label === this.published.label) return;
    this.published = next;
    try {
      this.emitter.emit('change', next);
    } catch (error) {
      // A failing listener must never stall the queue: report the error on its own turn instead.
      queueMicrotask(() => {
        throw error;
      });
    }
  }

  private async pump(): Promise<void> {
    if (this.running) return;
    const next = this.waiting.shift();
    if (!next) return;
    this.running = next;
    this.publish();
    const settle = await next.execute();
    this.running = null;
    this.publish();
    // The caller only hears about the result once `busy` and `label` are up to date.
    settle();
    void this.pump();
  }
}
