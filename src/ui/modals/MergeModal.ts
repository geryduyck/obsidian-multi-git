import type { App } from 'obsidian';

import type { MergeChoiceRequest, MergeChoices, MergeStyle } from '../../core/services/MergeFlow';
import { STRINGS } from '../strings';
import { BaseModal } from './BaseModal';

let modalSequence = 0;

/**
 * The merge dialog (functional plan 9): "Merge feature/intro into main", how much work it is, the merge style (a merge commit by
 * default, or one squashed commit with a message that starts from the commits of the branch), and what happens afterwards: push main
 * (ticked when there is a remote) and delete the branch (not ticked). `prompt()` resolves with the choices, or with null when the
 * dialog was closed without merging.
 *
 * When a review is approved (`variant` "approve") it is the same dialog with another title and button. The delete choice then
 * follows the merge style, because a squash never makes the branch look merged: it starts as the caller said for each style, until
 * the user ticks or unticks it themselves.
 */
export class MergeModal extends BaseModal {
  private style: MergeStyle = 'commit';
  private messageEl: HTMLTextAreaElement | null = null;
  private messageWrapper: HTMLElement | null = null;
  private pushEl: HTMLInputElement | null = null;
  private deleteEl: HTMLInputElement | null = null;
  private deleteHintEl: HTMLElement | null = null;
  /** The user ticked or unticked "delete": the choice no longer follows the merge style. */
  private deleteTouched = false;
  private remoteCopyEl: HTMLInputElement | null = null;
  private mergeButton: HTMLButtonElement | null = null;
  private firstRadio: HTMLInputElement | null = null;
  private outcome: MergeChoices | null = null;
  private finish: ((choices: MergeChoices | null) => void) | null = null;

  constructor(
    app: App,
    private readonly request: MergeChoiceRequest,
  ) {
    super(app);
  }

  prompt(): Promise<MergeChoices | null> {
    return new Promise((resolve) => {
      this.finish = resolve;
      this.open();
    });
  }

  protected build(contentEl: HTMLElement): void {
    const text = STRINGS.merge;
    const { request } = this;
    const id = `mgit-merge-${++modalSequence}`;
    const approving = request.variant === 'approve';
    this.setTitle(approving ? text.approve.title(request.source.label) : text.title(request.source.label, request.main));
    contentEl.addClass('mgit-modal');
    if (approving) contentEl.createEl('p', { cls: 'mgit-modal__message', text: text.approve.intro(request.main) });
    contentEl.createEl('p', { cls: 'mgit-modal__message', text: text.summary(request.commits, request.files, request.main) });

    // Merge style: two radio buttons, each with a line that says what it does.
    const styles = contentEl.createDiv({ cls: 'mgit-merge__group', attr: { role: 'radiogroup', 'aria-labelledby': `${id}-style` } });
    styles.createDiv({ cls: 'mgit-merge__heading', text: text.styleLabel, attr: { id: `${id}-style` } });
    const addStyle = (style: MergeStyle, label: string, hint: string): HTMLInputElement => {
      const row = styles.createEl('label', { cls: 'mgit-merge__option' });
      const input = row.createEl('input', { attr: { type: 'radio', name: `${id}-style`, value: style, 'aria-describedby': `${id}-${style}-hint` } });
      input.checked = style === this.style;
      const body = row.createDiv({ cls: 'mgit-merge__option-body' });
      body.createSpan({ cls: 'mgit-merge__option-label', text: label });
      body.createDiv({ cls: 'mgit-merge__hint', text: hint, attr: { id: `${id}-${style}-hint` } });
      input.addEventListener('change', () => {
        if (!input.checked) return;
        this.style = style;
        this.followStyle();
        this.refresh();
      });
      return input;
    };
    this.firstRadio = addStyle('commit', text.styleCommit, text.styleCommitHint);
    addStyle('squash', text.styleSquash, text.styleSquashHint);

    // The message of a squash: only shown when the squash is chosen.
    this.messageWrapper = contentEl.createDiv({ cls: 'mgit-field' });
    this.messageWrapper.createEl('label', { cls: 'mgit-field__label', text: text.messageLabel, attr: { for: `${id}-message` } });
    this.messageEl = this.messageWrapper.createEl('textarea', {
      cls: 'mgit-field__input mgit-merge__message',
      attr: { id: `${id}-message`, rows: '6', title: text.messageHint, spellcheck: 'true' },
    });
    this.messageEl.value = text.squashMessage(request.source.label, request.subjects);
    this.messageEl.addEventListener('input', () => {
      this.refresh();
    });

    // What happens afterwards.
    const after = contentEl.createDiv({ cls: 'mgit-merge__group', attr: { role: 'group', 'aria-labelledby': `${id}-after` } });
    after.createDiv({ cls: 'mgit-merge__heading', text: text.afterLabel, attr: { id: `${id}-after` } });

    this.pushEl = this.addCheckbox(after, {
      label: text.push(request.main),
      hint: request.hasRemote ? text.pushHint(request.remoteName) : text.pushNoRemote,
      checked: request.hasRemote && request.defaults.push,
      disabled: !request.hasRemote,
    });

    const remoteOnly = request.source.kind === 'remote';
    this.deleteEl = this.addCheckbox(after, {
      label: remoteOnly ? text.deleteRemoteOnly(request.remoteName) : text.deleteBranch,
      hint: remoteOnly ? text.deleteRemoteOnlyHint : text.deleteBranchHint,
      checked: request.defaults.deleteBranch,
      disabled: false,
    });
    this.deleteHintEl = this.deleteEl.closest('label')?.querySelector<HTMLElement>('.mgit-merge__hint') ?? null;
    this.deleteEl.addEventListener('change', () => {
      this.deleteTouched = true;
      this.refresh();
    });

    // A local branch that was shared: deleting its copy on the remote is a separate, explicit choice (functional plan 7.4).
    if (request.remoteCopy !== null) {
      this.remoteCopyEl = this.addCheckbox(after, {
        label: text.deleteRemoteToo(request.remoteName),
        hint: '',
        checked: request.defaults.deleteRemoteBranch,
        disabled: false,
        nested: true,
      });
    }

    const actions = contentEl.createDiv({ cls: 'mgit-modal__actions' });
    const cancel = actions.createEl('button', { text: text.cancel, attr: { type: 'button' } });
    cancel.addEventListener('click', () => {
      this.close();
    });
    this.mergeButton = actions.createEl('button', {
      cls: 'mod-cta',
      text: approving ? text.approve.confirm : text.merge,
      attr: { type: 'button', title: approving ? text.approve.confirmHint(request.source.label, request.main) : text.mergeHint(request.source.label, request.main) },
    });
    this.mergeButton.addEventListener('click', () => {
      this.submit();
    });
    this.refresh();
  }

  protected initialFocus(): HTMLElement | null {
    return this.firstRadio;
  }

  protected canSubmitWithEnter(): boolean {
    return this.isValid();
  }

  protected submit(): void {
    if (!this.isValid()) return;
    const deleteBranch = this.deleteEl?.checked === true;
    this.outcome = {
      style: this.style,
      message: this.style === 'squash' ? (this.messageEl?.value.trim() ?? '') : '',
      push: this.pushEl?.checked === true && this.request.hasRemote,
      deleteBranch,
      deleteRemoteBranch: deleteBranch && this.remoteCopyEl?.checked === true,
    };
    this.close();
  }

  override onClose(): void {
    super.onClose();
    const finish = this.finish;
    this.finish = null;
    finish?.(this.outcome);
  }

  // -- internals -------------------------------------------------------------------------------

  private isValid(): boolean {
    return this.style === 'commit' || (this.messageEl?.value.trim() ?? '') !== '';
  }

  /** "Delete the branch" starts as the caller said for the chosen style, until the user has made the choice themselves. */
  private followStyle(): void {
    const { defaults, variant } = this.request;
    const wanted = defaults.deleteBranchWhenSquashing;
    if (wanted === undefined) return;
    if (this.deleteEl && !this.deleteTouched) this.deleteEl.checked = this.style === 'squash' ? wanted : defaults.deleteBranch;
    if (this.deleteHintEl && variant === 'approve' && this.request.source.kind === 'remote') {
      this.deleteHintEl.setText(this.style === 'squash' ? STRINGS.merge.approve.squashDeleteHint : STRINGS.merge.deleteRemoteOnlyHint);
    }
  }

  /** The message only shows for a squash, the remote copy can only be deleted together with the branch, and Merge needs a message for a squash. */
  private refresh(): void {
    if (this.messageWrapper) this.messageWrapper.hidden = this.style !== 'squash';
    if (this.remoteCopyEl) {
      const enabled = this.deleteEl?.checked === true;
      this.remoteCopyEl.disabled = !enabled;
      this.remoteCopyEl.closest('label')?.toggleClass('mgit-merge__option--off', !enabled);
    }
    if (this.mergeButton) this.mergeButton.disabled = !this.isValid();
  }

  private addCheckbox(
    parent: HTMLElement,
    options: { label: string; hint: string; checked: boolean; disabled: boolean; nested?: boolean },
  ): HTMLInputElement {
    const row = parent.createEl('label', { cls: ['mgit-merge__option', options.nested ? 'mgit-merge__option--nested' : ''].filter(Boolean).join(' ') });
    const input = row.createEl('input', { attr: { type: 'checkbox' } });
    input.checked = options.checked;
    input.disabled = options.disabled;
    const body = row.createDiv({ cls: 'mgit-merge__option-body' });
    body.createSpan({ cls: 'mgit-merge__option-label', text: options.label });
    if (options.hint !== '') body.createDiv({ cls: 'mgit-merge__hint', text: options.hint });
    // A switched-off option keeps its explanation as a tooltip, for the pointer as well as for the text.
    if (options.disabled && options.hint !== '') row.setAttr('title', options.hint);
    return input;
  }
}
