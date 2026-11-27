import { type Scheduler, windowScheduler } from '../../shared/scheduler';
import { STRINGS } from '../strings';
import type { SidebarHost } from './SidebarHost';

/** What the announcer needs from the host. */
export type BusyAnnouncerHost = Pick<SidebarHost, 'store' | 'sync' | 'announce'>;

/** An operation that ends sooner than this is not announced: staging a file would otherwise speak on every click. */
export const BUSY_ANNOUNCE_DELAY_MS = 1_500;

/**
 * Tells screen reader users that something is still running ("Fetching from the shared copy..."), once, when an operation of the
 * selected repository has lasted a moment. The spinner on a button says it to the eyes; this says it to the ears. A short operation
 * is silent, and so is every change of the label while the same operation goes on.
 */
export class BusyAnnouncer {
  private readonly unsubscribe: (() => void)[] = [];
  private current: string | null = null;
  private cancel: (() => void) | null = null;

  constructor(
    private readonly host: BusyAnnouncerHost,
    private readonly scheduler: Scheduler = windowScheduler,
  ) {
    const check = (): void => {
      this.check();
    };
    this.unsubscribe.push(host.store.on('busyChanged', check), host.store.on('selectionChanged', check), host.sync.onActivityChange(check));
    this.check();
  }

  destroy(): void {
    for (const stop of this.unsubscribe.splice(0)) stop();
    this.cancel?.();
    this.cancel = null;
  }

  /** What runs in the selected repository, in words, or null. A network action is named by what it does, anything else by its own label. */
  private label(): string | null {
    const { store, sync } = this.host;
    const id = store.selectedRepoId;
    if (id === null) return null;
    const activity = sync.activity(id);
    if (activity) return STRINGS.sync.running[activity.action];
    return store.getState(id)?.busyLabel ?? null;
  }

  private check(): void {
    const label = this.label();
    if (label === null) {
      this.cancel?.();
      this.cancel = null;
      this.current = null;
      return;
    }
    // The same operation goes on (a new label of one of its steps does not count as a new operation).
    if (this.current !== null) return;
    this.current = label;
    this.cancel = this.scheduler.schedule(() => {
      this.cancel = null;
      // Still running: say what it is now.
      const now = this.label();
      if (now !== null) this.host.announce?.(now);
    }, BUSY_ANNOUNCE_DELAY_MS);
  }
}
