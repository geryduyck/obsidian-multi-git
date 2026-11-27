import { createColourDot, setColourDot } from '../../shared/ColourDot';
import { STRINGS } from '../strings';

/** What the commit box needs to know to draw itself. The panel passes a new model after every status change. */
export interface CommitBoxModel {
  /** Name of the current branch. Null when HEAD is detached. */
  branch: string | null;
  /** Short commit id when HEAD is detached. */
  detachedAt: string | null;
  /** Colour of the branch. Null shows the neutral colour of main. */
  colour: string | null;
  stagedCount: number;
  /** Files that are changed but not staged, new files included. */
  changedCount: number;
  conflictCount: number;
  /** True while the current branch is the shared main branch: the commit box warns about it. */
  onDefaultBranch: boolean;
  /** Label of the operation that runs now, or null. */
  busyLabel: string | null;
}

export interface CommitBoxHandlers {
  /** Commits. Resolves true when the commit was made, false when it failed (the panel has told the user). */
  commit(message: string, stageAll: boolean): Promise<boolean>;
  /** Asks whether everything may be staged first. Resolves true when it may. */
  confirmStageAll(): Promise<boolean>;
  /** Opens the "create a branch" dialog. Null while that is not available: the button is switched off. */
  createBranch: (() => void) | null;
  /** Shows a short message to the user. */
  notify(message: string): void;
}

/**
 * The message field and the commit button at the bottom of the Changes tab (functional plan 6.2).
 * The button names the branch and, when nothing is staged but there are changes, offers "Stage all and
 * commit". Ctrl or Cmd with Enter commits; an empty message never does. On the main branch an inline hint
 * suggests a branch instead.
 */
export class CommitBox {
  readonly el: HTMLElement;
  readonly messageEl: HTMLTextAreaElement;
  readonly buttonEl: HTMLButtonElement;
  readonly warningEl: HTMLElement;
  private readonly warningText: HTMLElement;
  private readonly branchButton: HTMLButtonElement;
  private readonly dotEl: HTMLElement;
  private readonly labelEl: HTMLElement;
  private model: CommitBoxModel;
  private submitting = false;

  constructor(
    parent: HTMLElement,
    private readonly handlers: CommitBoxHandlers,
    initial: CommitBoxModel,
  ) {
    const text = STRINGS.commitBox;
    this.model = initial;
    this.el = parent.createDiv({ cls: 'mgit-commit', attr: { role: 'group', 'aria-label': text.label } });

    this.warningEl = this.el.createDiv({ cls: 'mgit-commit__warning', attr: { role: 'status' } });
    this.warningText = this.warningEl.createSpan({ cls: 'mgit-commit__warning-text' });
    this.branchButton = this.warningEl.createEl('button', { cls: 'mgit-commit__branch-button', text: text.createBranchInstead, attr: { type: 'button' } });
    this.branchButton.addEventListener('click', () => {
      if (this.handlers.createBranch) this.handlers.createBranch();
    });

    this.messageEl = this.el.createEl('textarea', {
      cls: 'mgit-commit__message',
      attr: { rows: '3', placeholder: text.placeholder, 'aria-label': text.messageLabel, spellcheck: 'true' },
    });
    this.messageEl.addEventListener('input', () => {
      this.refresh();
    });
    this.messageEl.addEventListener('keydown', (event) => {
      if (event.key !== 'Enter' || !(event.ctrlKey || event.metaKey)) return;
      event.preventDefault();
      void this.submit();
    });

    this.buttonEl = this.el.createEl('button', { cls: 'mod-cta mgit-commit__button', attr: { type: 'button' } });
    this.dotEl = createColourDot(this.buttonEl);
    this.labelEl = this.buttonEl.createSpan({ cls: 'mgit-commit__button-label' });
    this.buttonEl.addEventListener('click', () => {
      void this.submit();
    });

    this.refresh();
  }

  /** Takes a new model and redraws. The text the user typed stays. */
  update(model: CommitBoxModel): void {
    this.model = model;
    this.refresh();
  }

  /** The text in the message field. */
  get message(): string {
    return this.messageEl.value;
  }

  /** True when the button would stage everything first, because nothing is staged yet. */
  get stagesAll(): boolean {
    return this.model.stagedCount === 0 && this.model.changedCount > 0;
  }

  focus(): void {
    this.messageEl.focus();
  }

  destroy(): void {
    this.el.remove();
  }

  // -- drawing ---------------------------------------------------------------------------------

  private refresh(): void {
    const text = STRINGS.commitBox;
    const { model } = this;

    let label: string;
    if (this.stagesAll) label = text.stageAllAndCommit;
    else if (model.branch !== null) label = text.commitTo(model.branch);
    else label = model.detachedAt ? text.commitToDetached(model.detachedAt) : text.commitHere;
    this.labelEl.setText(label);
    setColourDot(this.dotEl, model.colour);

    const reason = this.blockedReason();
    this.buttonEl.disabled = reason !== null;
    this.buttonEl.setAttr('title', reason ?? text.shortcut);

    this.warningEl.hidden = !model.onDefaultBranch || model.branch === null;
    if (model.branch !== null) this.warningText.setText(text.onDefaultBranch(model.branch));
    const canCreate = this.handlers.createBranch !== null;
    this.branchButton.setAttr('aria-disabled', canCreate ? null : 'true');
    this.branchButton.setAttr('title', canCreate ? null : text.createBranchUnavailable);
    this.branchButton.toggleClass('mgit-commit__branch-button--disabled', !canCreate);
  }

  /** Why committing is not possible right now, or null when it is. */
  private blockedReason(): string | null {
    const text = STRINGS.commitBox;
    const { model } = this;
    if (this.submitting || model.busyLabel !== null) return model.busyLabel ?? '';
    if (model.conflictCount > 0) return text.hintConflicts;
    if (model.stagedCount === 0 && model.changedCount === 0) return text.hintNothingToCommit;
    if (this.messageEl.value.trim() === '') return text.hintEmptyMessage;
    return null;
  }

  // -- committing ------------------------------------------------------------------------------

  private async submit(): Promise<void> {
    const reason = this.blockedReason();
    if (reason !== null) {
      // The button is switched off, but Ctrl or Cmd with Enter can still be pressed: say why nothing happened.
      if (reason === STRINGS.commitBox.hintEmptyMessage) this.handlers.notify(STRINGS.changes.notices.emptyMessage);
      return;
    }

    const stageAll = this.stagesAll;
    if (stageAll && !(await this.handlers.confirmStageAll())) return;

    this.submitting = true;
    this.refresh();
    try {
      if (await this.handlers.commit(this.messageEl.value, stageAll)) this.messageEl.value = '';
    } finally {
      this.submitting = false;
      this.refresh();
    }
  }
}
