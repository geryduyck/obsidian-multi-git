import type { App } from 'obsidian';

import type { GuardChoice, GuardRequest } from '../../core/services/SwitchFlow';
import { STRINGS } from '../strings';
import { BaseModal } from './BaseModal';

/** The words of the dialog. The branch switch and the pull each have their own (the choices are the same). */
export interface GuardTexts {
  title: string;
  message(count: number, from: string, to: string): string;
  commitFirst: string;
  commitFirstHint: string;
  park: string;
  parkHint(from: string): string;
  cancel: string;
}

/**
 * Asks what to do with unfinished changes before the branch changes (functional plan 7.3) or before a pull
 * (functional plan 8): commit first, park the changes and go on, or cancel. Closing the dialog any other way is
 * "cancel". `prompt()` resolves once the dialog is closed.
 */
export class SwitchGuardModal extends BaseModal {
  private commitButton: HTMLButtonElement | null = null;
  private choice: GuardChoice = 'cancel';
  private finish: ((choice: GuardChoice) => void) | null = null;

  constructor(
    app: App,
    private readonly request: GuardRequest,
    private readonly texts: GuardTexts = STRINGS.switchGuard,
  ) {
    super(app);
  }

  prompt(): Promise<GuardChoice> {
    return new Promise((resolve) => {
      this.finish = resolve;
      this.open();
    });
  }

  protected build(contentEl: HTMLElement): void {
    const text = this.texts;
    const { request } = this;
    this.setTitle(text.title);
    contentEl.addClass('mgit-modal');
    contentEl.createEl('p', { cls: 'mgit-modal__message', text: text.message(request.changeCount, request.from ?? '', request.to) });

    const options = contentEl.createDiv({ cls: 'mgit-guard' });
    const add = (choice: GuardChoice, label: string, hint: string, cls: string): HTMLButtonElement => {
      const wrapper = options.createDiv({ cls: 'mgit-guard__option' });
      const button = wrapper.createEl('button', { cls, text: label, attr: { type: 'button' } });
      wrapper.createDiv({ cls: 'mgit-guard__hint', text: hint });
      button.addEventListener('click', () => {
        this.choice = choice;
        this.close();
      });
      return button;
    };
    this.commitButton = add('commit', text.commitFirst, text.commitFirstHint, 'mod-cta');
    add('park', text.park, text.parkHint(request.from ?? ''), '');

    const actions = contentEl.createDiv({ cls: 'mgit-modal__actions' });
    const cancel = actions.createEl('button', { text: text.cancel, attr: { type: 'button' } });
    cancel.addEventListener('click', () => {
      this.choice = 'cancel';
      this.close();
    });
  }

  protected initialFocus(): HTMLElement | null {
    return this.commitButton;
  }

  /** Enter only presses the button that has the focus: the choice is never made by accident. */
  protected canSubmitWithEnter(): boolean {
    return false;
  }

  protected submit(): void {
    // Not used: see canSubmitWithEnter.
  }

  override onClose(): void {
    super.onClose();
    const finish = this.finish;
    this.finish = null;
    finish?.(this.choice);
  }
}
