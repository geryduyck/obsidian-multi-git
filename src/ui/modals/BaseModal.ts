import { type App, Modal } from 'obsidian';

/**
 * The base of every dialog of the plugin (technical plan 4.4): it builds its content once, puts the
 * keyboard focus where the user expects it, and uses native buttons only. Escape closes the dialog
 * (Obsidian's `Modal` does that itself). Enter presses the default action, unless the focus is on a
 * button or a text field, which then act on their own.
 */
export abstract class BaseModal extends Modal {
  constructor(app: App) {
    super(app);
    this.scope.register([], 'Enter', (event: KeyboardEvent) => this.onEnter(event));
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
    this.contentEl.empty();
    this.build(this.contentEl);
    this.initialFocus()?.focus();
  }

  override onClose(): void {
    this.contentEl.empty();
  }

  private onEnter(event: KeyboardEvent): boolean | undefined {
    const target = event.target;
    const native = target instanceof HTMLButtonElement || target instanceof HTMLTextAreaElement || target instanceof HTMLInputElement || target instanceof HTMLAnchorElement;
    if (native || !this.canSubmitWithEnter()) return undefined;
    this.submit();
    // Returning false stops the browser from also acting on the key.
    return false;
  }
}
