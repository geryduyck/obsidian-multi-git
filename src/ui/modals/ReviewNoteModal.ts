import type { App } from 'obsidian';

import { STRINGS } from '../strings';
import { BaseModal } from './BaseModal';

let modalSequence = 0;

/**
 * What the dialog is for: `request` asks for a review (the description is optional), `changes` asks the author for changes (the
 * feedback is required).
 */
export type ReviewNoteMode = 'request' | 'changes';

export interface ReviewNoteModel {
  mode: ReviewNoteMode;
  branch: string;
  /** The remote ("origin"), named in the explanation of a request. */
  remote: string;
}

/**
 * The dialog of a review note (functional plan 11.2 and 11.3, technical plan 4.4). Asking for a review has an optional description
 * ("What should the reviewer look at?"); asking for changes needs feedback, and the button stays off until there is some.
 * `prompt()` resolves with the text (empty for a request without a description), or with null when the dialog was closed.
 * Ctrl or Cmd and Enter confirm from the text field.
 */
export class ReviewNoteModal extends BaseModal {
  private textEl: HTMLTextAreaElement | null = null;
  private confirmButton: HTMLButtonElement | null = null;
  private outcome: string | null = null;
  private finish: ((text: string | null) => void) | null = null;

  constructor(
    app: App,
    private readonly model: ReviewNoteModel,
  ) {
    super(app);
  }

  prompt(): Promise<string | null> {
    return new Promise((resolve) => {
      this.finish = resolve;
      this.open();
    });
  }

  protected build(contentEl: HTMLElement): void {
    const { model } = this;
    const id = `mgit-review-note-${++modalSequence}`;
    const requesting = model.mode === 'request';
    const text = requesting ? STRINGS.reviewNote.request : STRINGS.reviewNote.changes;
    this.setTitle(requesting ? STRINGS.reviewNote.request.title(model.branch) : STRINGS.reviewNote.changes.title(model.branch));
    contentEl.addClass('mgit-modal');
    contentEl.createEl('p', {
      cls: 'mgit-modal__message',
      text: requesting ? STRINGS.reviewNote.request.explain(model.branch, model.remote) : STRINGS.reviewNote.changes.explain,
    });

    const field = contentEl.createDiv({ cls: 'mgit-field' });
    field.createEl('label', { cls: 'mgit-field__label', text: text.label, attr: { for: id } });
    this.textEl = field.createEl('textarea', {
      cls: 'mgit-field__input mgit-review-note__text',
      attr: { id, rows: '6', placeholder: text.placeholder, spellcheck: 'true', 'aria-describedby': `${id}-hint`, 'aria-required': String(!requesting) },
    });
    field.createDiv({ cls: 'mgit-field__hint', text: text.hint, attr: { id: `${id}-hint` } });
    this.textEl.addEventListener('input', () => {
      this.refresh();
    });
    this.textEl.addEventListener('keydown', (event) => {
      if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) {
        event.preventDefault();
        this.submit();
      }
    });

    const actions = contentEl.createDiv({ cls: 'mgit-modal__actions' });
    const cancel = actions.createEl('button', { text: STRINGS.reviewNote.cancel, attr: { type: 'button' } });
    cancel.addEventListener('click', () => {
      this.close();
    });
    this.confirmButton = actions.createEl('button', { cls: 'mod-cta', text: text.confirm, attr: { type: 'button', title: STRINGS.reviewNote.shortcut } });
    this.confirmButton.addEventListener('click', () => {
      this.submit();
    });
    this.refresh();
  }

  protected initialFocus(): HTMLElement | null {
    return this.textEl;
  }

  protected canSubmitWithEnter(): boolean {
    return this.isValid();
  }

  protected submit(): void {
    if (!this.isValid()) return;
    this.outcome = this.textEl?.value.trim() ?? '';
    this.close();
  }

  override onClose(): void {
    super.onClose();
    const finish = this.finish;
    this.finish = null;
    finish?.(this.outcome);
  }

  private isValid(): boolean {
    return this.model.mode === 'request' || (this.textEl?.value.trim() ?? '') !== '';
  }

  private refresh(): void {
    const valid = this.isValid();
    if (this.confirmButton) {
      this.confirmButton.disabled = !valid;
      this.confirmButton.setAttr('title', valid ? STRINGS.reviewNote.shortcut : STRINGS.reviewNote.changes.required);
    }
  }
}
