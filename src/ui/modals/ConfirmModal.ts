import type { App } from 'obsidian';

import { STRINGS } from '../strings';
import { BaseModal } from './BaseModal';

export interface ConfirmOptions {
  title: string;
  message: string;
  /** What the action affects, one line each (file names, for example). Scrolls when long. */
  items?: readonly string[];
  confirmLabel: string;
  cancelLabel?: string;
  /** Destructive action: the confirm button is drawn as a warning and the focus starts on Cancel. */
  destructive?: boolean;
  /** Adds a checkbox with this label, for "do not ask again". */
  rememberLabel?: string;
}

export interface ConfirmResult {
  confirmed: boolean;
  /** True when the user ticked the checkbox (`rememberLabel`) and confirmed. */
  remember: boolean;
}

/**
 * Asks the user to confirm an action and says what it affects (technical plan 4.4, safety rule 2).
 * `prompt()` resolves once the dialog is closed: with `confirmed` only when the confirm button was pressed.
 */
export class ConfirmModal extends BaseModal {
  private confirmButton: HTMLButtonElement | null = null;
  private cancelButton: HTMLButtonElement | null = null;
  private remember: HTMLInputElement | null = null;
  private outcome: ConfirmResult = { confirmed: false, remember: false };
  private finish: ((result: ConfirmResult) => void) | null = null;

  constructor(
    app: App,
    private readonly options: ConfirmOptions,
  ) {
    super(app);
  }

  prompt(): Promise<ConfirmResult> {
    return new Promise((resolve) => {
      this.finish = resolve;
      this.open();
    });
  }

  protected build(contentEl: HTMLElement): void {
    const { options } = this;
    this.setTitle(options.title);
    contentEl.addClass('mgit-modal');
    contentEl.createEl('p', { cls: 'mgit-modal__message', text: options.message });

    if (options.items && options.items.length > 0) {
      const list = contentEl.createEl('ul', { cls: 'mgit-modal__list' });
      for (const item of options.items) list.createEl('li', { text: item });
    }

    if (options.rememberLabel) {
      const label = contentEl.createEl('label', { cls: 'mgit-modal__remember' });
      this.remember = label.createEl('input', { attr: { type: 'checkbox' } });
      label.createSpan({ text: options.rememberLabel });
    }

    const actions = contentEl.createDiv({ cls: 'mgit-modal__actions' });
    this.cancelButton = actions.createEl('button', { text: options.cancelLabel ?? STRINGS.modal.cancel, attr: { type: 'button' } });
    this.confirmButton = actions.createEl('button', {
      cls: options.destructive ? 'mod-warning' : 'mod-cta',
      text: options.confirmLabel,
      attr: { type: 'button' },
    });
    this.cancelButton.addEventListener('click', () => {
      this.close();
    });
    this.confirmButton.addEventListener('click', () => {
      this.submit();
    });
  }

  protected initialFocus(): HTMLElement | null {
    return this.options.destructive ? this.cancelButton : this.confirmButton;
  }

  /** Enter confirms, except for a destructive action: there it only presses the button that has the focus. */
  protected canSubmitWithEnter(): boolean {
    return !this.options.destructive;
  }

  protected submit(): void {
    this.outcome = { confirmed: true, remember: this.remember?.checked ?? false };
    this.close();
  }

  override onClose(): void {
    super.onClose();
    const finish = this.finish;
    this.finish = null;
    finish?.(this.outcome);
  }
}
