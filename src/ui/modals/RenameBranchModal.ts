import type { App } from 'obsidian';

import { STRINGS } from '../strings';
import { BaseModal } from './BaseModal';
import { type NameField, renderNameField } from './branchFields';

export interface RenameBranchModel {
  name: string;
  /** Names of the other local branches, to catch a name that is taken. */
  existing: readonly string[];
  /** True when the branch has a counterpart on the shared copy: the dialog explains that it is not renamed. */
  hasUpstream: boolean;
}

/** Asks for the new name of a branch. `prompt()` resolves with the name, or with null when the dialog was closed without renaming. */
export class RenameBranchModal extends BaseModal {
  private nameField: NameField | null = null;
  private renameButton: HTMLButtonElement | null = null;
  private outcome: string | null = null;
  private finish: ((name: string | null) => void) | null = null;

  constructor(
    app: App,
    private readonly model: RenameBranchModel,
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
    const text = STRINGS.renameBranch;
    this.setTitle(text.title(this.model.name));
    contentEl.addClass('mgit-modal');

    this.nameField = renderNameField(contentEl, {
      label: text.nameLabel,
      initial: this.model.name,
      existing: this.model.existing,
      onChange: () => {
        this.refresh();
      },
      onEnter: () => {
        this.submit();
      },
    });
    this.nameField.inputEl.select();
    if (this.model.hasUpstream) contentEl.createEl('p', { cls: 'mgit-modal__message', text: text.upstreamNote });

    const actions = contentEl.createDiv({ cls: 'mgit-modal__actions' });
    const cancel = actions.createEl('button', { text: STRINGS.modal.cancel, attr: { type: 'button' } });
    cancel.addEventListener('click', () => {
      this.close();
    });
    this.renameButton = actions.createEl('button', { cls: 'mod-cta', text: text.rename, attr: { type: 'button' } });
    this.renameButton.addEventListener('click', () => {
      this.submit();
    });
    this.refresh();
  }

  protected initialFocus(): HTMLElement | null {
    return this.nameField?.inputEl ?? null;
  }

  protected canSubmitWithEnter(): boolean {
    return this.canRename();
  }

  protected submit(): void {
    if (!this.canRename() || !this.nameField) return;
    this.outcome = this.nameField.value();
    this.close();
  }

  override onClose(): void {
    super.onClose();
    const finish = this.finish;
    this.finish = null;
    finish?.(this.outcome);
  }

  private canRename(): boolean {
    const name = this.nameField?.value() ?? '';
    return name !== '' && name !== this.model.name && this.nameField?.problem() === null;
  }

  private refresh(): void {
    if (this.renameButton) this.renameButton.disabled = !this.canRename();
  }
}
