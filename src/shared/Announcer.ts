import { type Scheduler, windowScheduler } from './scheduler';

/** Messages that arrive within this time are read as one. */
const BATCH_MS = 150;

/** The text stays in the region this long, so the same message a little later is announced again, but not twice in a row. */
const HOLD_MS = 5_000;

/** The document that has the focus. Obsidian provides it (pop-out windows have their own); a test may not. */
function currentDocument(): Document | null {
  return typeof activeDocument === 'undefined' ? null : activeDocument;
}

/**
 * Says short messages to screen readers: one visually hidden live region (`aria-live="polite"`) in the page. The notices of the
 * plugin are shown through it too, so what a sighted user sees in a notice is also heard. Messages that arrive together are joined,
 * and the same message is not repeated within a few seconds, so a burst of notices is read once and in order.
 */
export class Announcer {
  private region: HTMLElement | null = null;
  private queue: string[] = [];
  private cancelFlush: (() => void) | null = null;
  private cancelClear: (() => void) | null = null;

  constructor(
    private readonly scheduler: Scheduler = windowScheduler,
    private readonly getDocument: () => Document | null = currentDocument,
  ) {}

  announce(message: string): void {
    const text = message.trim();
    if (text === '' || this.queue.includes(text)) return;
    this.queue.push(text);
    this.cancelFlush ??= this.scheduler.schedule(() => {
      this.flush();
    }, BATCH_MS);
  }

  destroy(): void {
    this.cancelFlush?.();
    this.cancelClear?.();
    this.cancelFlush = null;
    this.cancelClear = null;
    this.queue = [];
    this.region?.remove();
    this.region = null;
  }

  private flush(): void {
    this.cancelFlush = null;
    const messages = this.queue.splice(0);
    const region = this.ensureRegion();
    if (!region || messages.length === 0) return;
    region.setText(messages.join(' '));
    this.cancelClear?.();
    this.cancelClear = this.scheduler.schedule(() => {
      this.cancelClear = null;
      region.setText('');
    }, HOLD_MS);
  }

  private ensureRegion(): HTMLElement | null {
    const doc = this.getDocument();
    if (!doc) return null;
    if (this.region?.isConnected && this.region.ownerDocument === doc) return this.region;
    this.region?.remove();
    this.region = doc.body.createDiv({ cls: 'mgit-announcer', attr: { role: 'status', 'aria-live': 'polite', 'aria-atomic': 'true' } });
    return this.region;
  }
}
