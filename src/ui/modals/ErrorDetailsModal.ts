import type { App } from 'obsidian';

import { STRINGS } from '../strings';
import { BaseModal } from './BaseModal';

/** What the "Show details" dialog shows about a failure. */
export interface ErrorDetails {
  /** The plain-language sentence the user already saw. */
  summary: string;
  /** The git command that failed, for example `git push origin feature/intro`. Null when unknown. */
  command: string | null;
  /** What git printed, readable but otherwise as it came. */
  output: string;
}

/**
 * Shows what git actually said (technical plan 4.4), for the user or for whoever helps them, with a button that copies
 * it. The text can be selected. Closing the dialog is the only other action.
 */
export class ErrorDetailsModal extends BaseModal {
  private copyButton: HTMLButtonElement | null = null;

  constructor(
    app: App,
    private readonly details: ErrorDetails,
  ) {
    super(app);
  }

  protected build(contentEl: HTMLElement): void {
    const text = STRINGS.errorDetails;
    const { details } = this;
    this.setTitle(text.title);
    contentEl.addClass('mgit-modal');
    contentEl.createEl('p', { cls: 'mgit-modal__message', text: details.summary });
    contentEl.createEl('p', { cls: 'mgit-modal__hint', text: text.intro });

    if (details.command !== null) {
      contentEl.createDiv({ cls: 'mgit-details__label', text: text.commandLabel });
      contentEl.createEl('code', { cls: 'mgit-details__command', text: details.command });
    }
    contentEl.createDiv({ cls: 'mgit-details__label', text: text.outputLabel });
    contentEl.createEl('pre', { cls: 'mgit-details__output', text: details.output === '' ? text.empty : details.output });

    const actions = contentEl.createDiv({ cls: 'mgit-modal__actions' });
    this.copyButton = actions.createEl('button', { text: text.copy, attr: { type: 'button' } });
    this.copyButton.addEventListener('click', () => {
      void this.copy();
    });
    const close = actions.createEl('button', { cls: 'mod-cta', text: text.close, attr: { type: 'button' } });
    close.addEventListener('click', () => {
      this.close();
    });
  }

  protected initialFocus(): HTMLElement | null {
    return this.copyButton;
  }

  /** Enter only presses the button that has the focus. */
  protected canSubmitWithEnter(): boolean {
    return false;
  }

  protected submit(): void {
    // Not used: see canSubmitWithEnter.
  }

  /** Everything that is shown, as one piece of text for a bug report. */
  copyText(): string {
    const { details } = this;
    return [details.summary, details.command, details.output].filter((part): part is string => part !== null && part !== '').join('\n\n');
  }

  private async copy(): Promise<void> {
    const text = STRINGS.errorDetails;
    try {
      await navigator.clipboard.writeText(this.copyText());
      this.copyButton?.setText(text.copied);
    } catch {
      this.copyButton?.setText(text.copyFailed);
    }
  }
}
