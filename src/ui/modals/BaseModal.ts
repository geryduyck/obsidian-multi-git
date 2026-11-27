import { type App, Modal } from 'obsidian';

/** What can take the keyboard focus inside a dialog. */
const FOCUSABLE = 'button, input, select, textarea, a[href], [tabindex]';

/**
 * The base of every dialog of the plugin (technical plan 4.4): it builds its content once, puts the
 * keyboard focus where the user expects it, and uses native buttons only. Escape closes the dialog
 * (Obsidian's `Modal` does that itself). Enter presses the default action, unless the focus is on a
 * button or a text field, which then act on their own. Tab and Shift+Tab stay inside the dialog while it
 * is open, and the focus goes back to the control that opened it when it closes.
 */
export abstract class BaseModal extends Modal {
  /** The control that had the focus when the dialog opened. */
  private opener: HTMLElement | null = null;

  constructor(app: App) {
    super(app);
    this.scope.register([], 'Enter', (event: KeyboardEvent) => this.onEnter(event));
    // `null` captures Tab with or without Shift.
    this.scope.register(null, 'Tab', (event: KeyboardEvent) => this.onTab(event));
  }

  /** Fills `contentEl`. */
  protected abstract build(contentEl: HTMLElement): void;

  /** The element that gets the focus when the dialog opens. */
  protected abstract initialFocus(): HTMLElement | null;

  /** Whether Enter outside a button counts as the default action. */
  protected abstract canSubmitWithEnter(): boolean;

  /** The default action (Enter). */
  protected abstract submit(): void;

  override onOpen(): void {
    // Not `instanceof`: the control may live in another window (a pop-out), where HTMLElement is another class.
    const active = this.contentEl.ownerDocument.activeElement as HTMLElement | null;
    this.opener = active !== null && typeof active.focus === 'function' && !this.contentEl.contains(active) ? active : null;
    this.contentEl.empty();
    this.build(this.contentEl);
    this.initialFocus()?.focus();
  }

  override onClose(): void {
    this.contentEl.empty();
    const opener = this.opener;
    this.opener = null;
    // The control may be gone (the sidebar was drawn again): then there is nowhere to go back to.
    if (opener?.isConnected) opener.focus();
  }

  private onEnter(event: KeyboardEvent): boolean | undefined {
    const target = event.target;
    const native = target instanceof HTMLButtonElement || target instanceof HTMLTextAreaElement || target instanceof HTMLInputElement || target instanceof HTMLAnchorElement;
    if (native || !this.canSubmitWithEnter()) return undefined;
    this.submit();
    // Returning false stops the browser from also acting on the key.
    return false;
  }

  /** Keeps the focus inside the dialog: Tab on the last control goes to the first, Shift+Tab on the first goes to the last. */
  private onTab(event: KeyboardEvent): boolean | undefined {
    const controls = Array.from(this.contentEl.querySelectorAll<HTMLElement>(FOCUSABLE)).filter(
      (el) => el.tabIndex >= 0 && !el.hasAttribute('disabled') && !el.closest('[hidden]'),
    );
    const first = controls[0];
    const last = controls[controls.length - 1];
    if (!first || !last) return undefined;
    const active = this.contentEl.ownerDocument.activeElement;
    const inside = active !== null && this.contentEl.contains(active);
    if (event.shiftKey && (!inside || active === first)) {
      last.focus();
      return false;
    }
    if (!event.shiftKey && (!inside || active === last)) {
      first.focus();
      return false;
    }
    return undefined;
  }
}
