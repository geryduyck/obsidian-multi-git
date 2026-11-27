/** Payload arguments of an event: none for `void` events, one value otherwise. */
export type EventArgs<T> = [T] extends [void] ? [] : [payload: T];

export type Unsubscribe = () => void;

/**
 * A small typed event emitter. `Events` maps each event name to its payload type (`void` for none).
 * `on` returns the function that removes the listener again, so callers can hand it straight to
 * `plugin.register` or `component.register` for cleanup.
 */
export class TypedEmitter<Events extends object> {
  private readonly listeners = new Map<keyof Events, Set<(...args: never[]) => void>>();

  on<K extends keyof Events>(name: K, listener: (...args: EventArgs<Events[K]>) => void): Unsubscribe {
    const set = this.listeners.get(name) ?? new Set<(...args: never[]) => void>();
    const stored = listener as (...args: never[]) => void;
    set.add(stored);
    this.listeners.set(name, set);
    return () => {
      set.delete(stored);
    };
  }

  /** Calls every listener of the event. A listener that throws does not stop the others; the first error is rethrown afterwards. */
  emit<K extends keyof Events>(name: K, ...args: EventArgs<Events[K]>): void {
    const set = this.listeners.get(name);
    if (!set) return;
    let failure: { error: unknown } | null = null;
    for (const listener of [...set]) {
      try {
        (listener as (...rest: unknown[]) => void)(...args);
      } catch (error) {
        failure ??= { error };
      }
    }
    if (failure) throw failure.error;
  }

  /** Removes every listener. */
  clear(): void {
    this.listeners.clear();
  }
}
