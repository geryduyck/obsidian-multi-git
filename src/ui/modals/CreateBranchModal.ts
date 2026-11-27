import type { App } from 'obsidian';

import type { StartPoint } from '../../core/services/BranchService';
import { STRINGS } from '../strings';
import { BaseModal } from './BaseModal';
import { type NameField, renderNameField, renderSwatches } from './branchFields';

/** What the dialog is shown (functional plan 7.2). */
export interface CreateBranchModel {
  /** Names of the local branches, to catch a name that is taken. */
  existing: readonly string[];
  /** Name of the default branch ("main") when it exists as a local branch, otherwise null. It is the default place to start from. */
  defaultBranch: string | null;
  /** Name of the branch HEAD is on, or null on a detached HEAD. */
  currentBranch: string | null;
  /** Short commit id when HEAD is detached. */
  detachedAt: string | null;
  /** Other local branches that can be a start point (not the default and not the current one). */
  otherBranches: readonly string[];
  /** Branches of the remote that can be a start point. */
  remoteBranches: readonly { remote: string; name: string }[];
  /** One commit of the history to start from (the History tab, "Create branch from here"). It is the first choice and preselected. */
  commit?: { sha: string; subject: string };
  /** Number of files with uncommitted changes: they move to the new branch. */
  changeCount: number;
  palette: readonly string[];
  /** The colour that is preselected (the next unused one). */
  colour: string | null;
}

export interface CreateBranchResult {
  name: string;
  start: StartPoint;
  colour: string | null;
}

/**
 * The "new branch" dialog: a name with live validation, the place to start from (main by default), a colour
 * with the next palette colour preselected, and a line that says the uncommitted changes move along.
 * `prompt()` resolves with the choices, or with null when the dialog was closed without creating.
 */
export class CreateBranchModal extends BaseModal {
  private nameField: NameField | null = null;
  private createButton: HTMLButtonElement | null = null;
  private startSelect: HTMLSelectElement | null = null;
  private readonly starts = new Map<string, StartPoint>();
  private colour: string | null;
  private outcome: CreateBranchResult | null = null;
  private finish: ((result: CreateBranchResult | null) => void) | null = null;

  constructor(
    app: App,
    private readonly model: CreateBranchModel,
  ) {
    super(app);
    this.colour = model.colour;
  }

  prompt(): Promise<CreateBranchResult | null> {
    return new Promise((resolve) => {
      this.finish = resolve;
      this.open();
    });
  }

  protected build(contentEl: HTMLElement): void {
    const text = STRINGS.createBranch;
    const { model } = this;
    this.setTitle(text.title);
    contentEl.addClass('mgit-modal');

    this.nameField = renderNameField(contentEl, {
      label: text.nameLabel,
      placeholder: text.namePlaceholder,
      existing: model.existing,
      onChange: () => {
        this.refresh();
      },
      onEnter: () => {
        this.submit();
      },
    });

    const startWrapper = contentEl.createDiv({ cls: 'mgit-field' });
    const startId = 'mgit-create-start';
    startWrapper.createEl('label', { cls: 'mgit-field__label', text: text.startLabel, attr: { for: startId } });
    this.startSelect = startWrapper.createEl('select', { cls: 'dropdown mgit-field__input', attr: { id: startId } });
    this.fillStarts(this.startSelect);

    const colourWrapper = contentEl.createDiv({ cls: 'mgit-field' });
    colourWrapper.createDiv({ cls: 'mgit-field__label', text: text.colourLabel });
    renderSwatches(colourWrapper, {
      palette: model.palette,
      selected: this.colour,
      onSelect: (colour) => {
        this.colour = colour;
      },
    });

    if (model.changeCount > 0) contentEl.createEl('p', { cls: 'mgit-modal__message', text: text.carried(model.changeCount) });

    const actions = contentEl.createDiv({ cls: 'mgit-modal__actions' });
    const cancel = actions.createEl('button', { text: text.cancel, attr: { type: 'button' } });
    cancel.addEventListener('click', () => {
      this.close();
    });
    this.createButton = actions.createEl('button', { cls: 'mod-cta', text: text.create, attr: { type: 'button' } });
    this.createButton.addEventListener('click', () => {
      this.submit();
    });
    this.refresh();
  }

  protected initialFocus(): HTMLElement | null {
    return this.nameField?.inputEl ?? null;
  }

  protected canSubmitWithEnter(): boolean {
    return this.isValid();
  }

  protected submit(): void {
    if (!this.isValid() || !this.nameField) return;
    const start = this.starts.get(this.startSelect?.value ?? '') ?? { type: 'head' };
    this.outcome = { name: this.nameField.value(), start, colour: this.colour };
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
    return this.nameField !== null && this.nameField.value() !== '' && this.nameField.problem() === null;
  }

  private refresh(): void {
    if (this.createButton) this.createButton.disabled = !this.isValid();
  }

  /** The commit that was asked for (when there is one), then main (the default), the current branch, and every other branch. */
  private fillStarts(select: HTMLSelectElement): void {
    const text = STRINGS.createBranch;
    const { model } = this;
    let index = 0;
    const add = (parent: HTMLElement, label: string, start: StartPoint): void => {
      const value = `start-${index++}`;
      this.starts.set(value, start);
      parent.createEl('option', { text: label, attr: { value } });
    };

    if (model.commit) add(select, text.startCommit(model.commit.sha.slice(0, 7), model.commit.subject), { type: 'commit', sha: model.commit.sha });
    const main = model.defaultBranch;
    if (main !== null) add(select, text.startMain(main), { type: 'local', name: main });
    if (model.currentBranch !== null && model.currentBranch !== main) add(select, text.startCurrent(model.currentBranch), { type: 'head' });
    if (model.currentBranch === null && model.detachedAt !== null) add(select, text.startDetached(model.detachedAt), { type: 'head' });
    if (this.starts.size === 0) add(select, text.startCurrent(model.currentBranch ?? ''), { type: 'head' });

    if (model.otherBranches.length > 0) {
      const group = select.createEl('optgroup', { attr: { label: text.startOthers } });
      for (const name of model.otherBranches) add(group, name, { type: 'local', name });
    }
    if (model.remoteBranches.length > 0) {
      const group = select.createEl('optgroup', { attr: { label: text.startRemote } });
      for (const { remote, name } of model.remoteBranches) add(group, `${remote}/${name}`, { type: 'remote', remote, name });
    }
  }
}
