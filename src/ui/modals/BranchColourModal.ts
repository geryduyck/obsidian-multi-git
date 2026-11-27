import type { App } from 'obsidian';

import { STRINGS } from '../strings';
import { BaseModal } from './BaseModal';
import { renderSwatches } from './branchFields';

export interface BranchColourModel {
  name: string;
  palette: readonly string[];
  /** The colour the branch has now. */
  current: string | null;
}

/** Lets the user pick another colour for a branch. `prompt()` resolves with the colour, or with null when nothing was chosen. */
export class BranchColourModal extends BaseModal {
  private colour: string | null;
  private outcome: string | null = null;
  private saveButton: HTMLButtonElement | null = null;
  private finish: ((colour: string | null) => void) | null = null;

  constructor(
    app: App,
    private readonly model: BranchColourModel,
  ) {
    super(app);
    this.colour = model.current;
  }

  prompt(): Promise<string | null> {
    return new Promise((resolve) => {
      this.finish = resolve;
      this.open();
    });
  }

  protected build(contentEl: HTMLElement): void {
    this.setTitle(STRINGS.colourBranch.title(this.model.name));
    contentEl.addClass('mgit-modal');
    renderSwatches(contentEl, {
      palette: this.model.palette,
      selected: this.colour,
      onSelect: (colour) => {
        this.colour = colour;
        this.refresh();
      },
    });

    const actions = contentEl.createDiv({ cls: 'mgit-modal__actions' });
    const cancel = actions.createEl('button', { text: STRINGS.modal.cancel, attr: { type: 'button' } });
    cancel.addEventListener('click', () => {
      this.close();
    });
    this.saveButton = actions.createEl('button', { cls: 'mod-cta', text: STRINGS.colourBranch.save, attr: { type: 'button' } });
    this.saveButton.addEventListener('click', () => {
      this.submit();
    });
    this.refresh();
  }

  protected initialFocus(): HTMLElement | null {
    return this.saveButton;
  }

  protected canSubmitWithEnter(): boolean {
    return this.canSave();
  }

  protected submit(): void {
    if (!this.canSave()) return;
    this.outcome = this.colour;
    this.close();
  }

  override onClose(): void {
    super.onClose();
    const finish = this.finish;
    this.finish = null;
    finish?.(this.outcome);
  }

  private canSave(): boolean {
    return this.colour !== null && this.colour !== this.model.current;
  }

  private refresh(): void {
    if (this.saveButton) this.saveButton.disabled = !this.canSave();
  }
}
