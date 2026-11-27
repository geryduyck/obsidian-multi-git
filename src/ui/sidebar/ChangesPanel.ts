import { setIcon } from 'obsidian';

import { countChangedFiles,isOnDefaultBranch } from '../../core/repo/status';
import type { ConflictedFile, FileChange, RepoInfo, RepoState, RepoStatus } from '../../core/repo/types';
import { EmptyCommitMessageError, NothingToCommitError } from '../../core/services/ChangesService';
import { Collapsible } from '../../shared/Collapsible';
import { IconButton } from '../../shared/IconButton';
import type { ConfirmOptions } from '../modals/ConfirmModal';
import { STRINGS } from '../strings';
import { buildTree, flattenTree, splitPath } from './changeTree';
import { CommitBox, type CommitBoxHandlers, type CommitBoxModel } from './CommitBox';
import { type ChangeArea, diffRequestFor } from './diffRequests';
import { KIND_LETTER, KIND_TONE, renderFileRow, type RowAction, type RowModel } from './FileRow';
import type { SidebarHost } from './SidebarHost';

export type ChangesLayout = 'flat' | 'tree';

/** The part of the sidebar host that the Changes tab uses. */
export type ChangesPanelHost = Pick<
  SidebarHost,
  'store' | 'changes' | 'getChangesSettings' | 'setAskStageAllOnCommit' | 'confirm' | 'notify' | 'openDiff' | 'openFile' | 'createBranch' | 'colours' | 'pendingSwitch'
>;

export interface ChangesPanelOptions {
  layout: ChangesLayout;
  onLayoutChange: (layout: ChangesLayout) => void;
  /** Tells the tab strip how many files changed. Null while that is not known yet. */
  onCount: (count: number | null) => void;
}

/** The first line of an error, without technical prefixes. */
function errorText(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  return message.split('\n', 1)[0]?.trim() ?? '';
}

const text = STRINGS.changes;

const byPath = (a: { path: string }, b: { path: string }): number => a.path.localeCompare(b.path, undefined, { numeric: true, sensitivity: 'base' });

/**
 * The Changes tab (functional plan 6): the Staged and Changes groups with their files, the layout
 * switch, and the commit box. It reads the status of the selected repository from the store, redraws
 * when it changes, and sends every action to the changes service through the host.
 */
export class ChangesPanel {
  readonly el: HTMLElement;
  private readonly listsEl: HTMLElement;
  private readonly pendingEl: HTMLElement;
  private readonly pendingText: HTMLElement;
  private readonly pendingCancel: HTMLElement;
  private readonly layoutButton: IconButton;
  private readonly commitBox: CommitBox;
  private readonly unsubscribe: (() => void)[] = [];
  private layout: ChangesLayout;
  private readonly collapsedGroups = new Set<string>();
  private readonly collapsedFolders = new Set<string>();
  private lastSignature = '';
  private pending = false;

  constructor(
    parent: HTMLElement,
    private readonly host: ChangesPanelHost,
    private readonly options: ChangesPanelOptions,
  ) {
    this.layout = options.layout;
    this.el = parent.createDiv({ cls: 'mgit-changes' });

    const toolbar = this.el.createDiv({ cls: 'mgit-changes__toolbar' });
    this.layoutButton = new IconButton(toolbar, {
      icon: 'folder-tree',
      label: text.layoutTree,
      onClick: () => {
        this.setLayout(this.layout === 'flat' ? 'tree' : 'flat');
      },
    });
    this.listsEl = this.el.createDiv({ cls: 'mgit-changes__lists' });

    // A switch that waits for this commit ("Commit first"): say so, and let the user give it up.
    this.pendingEl = this.el.createDiv({ cls: 'mgit-pending', attr: { role: 'status' } });
    this.pendingText = this.pendingEl.createSpan({ cls: 'mgit-pending__text' });
    const giveUp = this.pendingEl.createEl('button', { cls: 'mgit-pending__cancel', text: STRINGS.commitBox.pendingSwitchCancel, attr: { type: 'button' } });
    this.pendingCancel = giveUp;
    giveUp.addEventListener('click', () => {
      const id = this.host.store.selectedRepoId;
      if (id !== null) this.host.pendingSwitch.cancel(id);
    });

    const handlers: CommitBoxHandlers = {
      commit: (message, stageAll) => this.commit(message, stageAll),
      confirmStageAll: () => this.confirmStageAll(),
      createBranch: host.createBranch,
      notify: (message) => {
        host.notify(message);
      },
    };
    this.commitBox = new CommitBox(this.el, handlers, this.commitModel(this.currentState()));

    const { store } = host;
    this.unsubscribe.push(
      store.on('statusChanged', (id) => {
        if (id === store.selectedRepoId) this.render();
      }),
      store.on('selectionChanged', () => {
        this.render();
      }),
      store.on('busyChanged', (id) => {
        if (id === store.selectedRepoId) this.commitBox.update(this.commitModel(this.currentState()));
      }),
      // The default branch and the branch colours arrive with the branches.
      store.on('branchesChanged', (id) => {
        if (id === store.selectedRepoId) this.render();
      }),
      host.pendingSwitch.onChange(() => {
        this.renderPending();
      }),
    );
    this.applyLayoutButton();
    this.render();
  }

  destroy(): void {
    for (const stop of this.unsubscribe.splice(0)) stop();
    this.commitBox.destroy();
    this.el.remove();
  }

  /** Puts the cursor in the commit message field (the "Commit" command and "Commit first"). */
  focusCommitBox(): void {
    this.commitBox.focus();
  }

  // -- state -----------------------------------------------------------------------------------

  private currentState(): RepoState | undefined {
    const id = this.host.store.selectedRepoId;
    return id === null ? undefined : this.host.store.getState(id);
  }

  private commitModel(state: RepoState | undefined): CommitBoxModel {
    const status = state?.status ?? null;
    const branch = status?.branch;
    const id = this.host.store.selectedRepoId;
    return {
      branch: branch?.head ?? null,
      detachedAt: branch?.detached && branch.oid ? branch.oid.slice(0, 7) : null,
      colour: id !== null && branch?.head ? this.host.colours.colourOf(id, branch.head) : null,
      stagedCount: status?.staged.length ?? 0,
      changedCount: status?.unstaged.length ?? 0,
      conflictCount: status?.conflicted.length ?? 0,
      onDefaultBranch: state !== undefined && branch !== undefined && !branch.noCommits && isOnDefaultBranch(state, branch.head),
      busyLabel: state?.busyLabel ?? null,
    };
  }

  private setLayout(layout: ChangesLayout): void {
    this.layout = layout;
    this.options.onLayoutChange(layout);
    this.applyLayoutButton();
    this.render();
  }

  private applyLayoutButton(): void {
    const tree = this.layout === 'tree';
    const label = tree ? text.layoutFlat : text.layoutTree;
    this.layoutButton.el.setAttr('aria-label', label);
    this.layoutButton.el.setAttr('title', label);
    setIcon(this.layoutButton.el.querySelector<HTMLElement>('.mgit-icon-button__icon') ?? this.layoutButton.el, tree ? 'list' : 'folder-tree');
  }

  // -- drawing ---------------------------------------------------------------------------------

  private renderPending(): void {
    const id = this.host.store.selectedRepoId;
    const pending = id === null ? null : this.host.pendingSwitch.get(id);
    this.pendingEl.hidden = pending === null;
    const pulling = pending?.kind === 'pull';
    this.pendingText.setText(pending ? (pulling ? STRINGS.commitBox.pendingPull : STRINGS.commitBox.pendingSwitch(pending.target)) : '');
    this.pendingCancel.setText(pulling ? STRINGS.commitBox.pendingPullCancel : STRINGS.commitBox.pendingSwitchCancel);
  }

  private render(): void {
    const state = this.currentState();
    const status = state?.status ?? null;
    this.options.onCount(status ? countChangedFiles(status) : null);
    this.commitBox.update(this.commitModel(state));
    this.renderPending();

    // Redrawing loses the hover and the focus: skip it when nothing visible changed.
    const signature = JSON.stringify([status, state?.summaryError ?? null, this.layout, [...this.collapsedGroups], [...this.collapsedFolders]]);
    if (signature === this.lastSignature) return;
    this.lastSignature = signature;

    const focused = this.captureFocus();
    this.listsEl.empty();
    this.listsEl.setAttr('aria-busy', status === null && !state?.summaryError ? 'true' : null);

    if (!status) {
      this.renderMessage(state?.summaryError ? text.readFailed : text.loading);
    } else if (countChangedFiles(status) === 0) {
      this.renderMessage(text.clean);
    } else {
      if (status.conflicted.length > 0) this.renderConflicts(status.conflicted);
      this.renderGroup('staged', status.staged, status);
      this.renderGroup('unstaged', status.unstaged, status);
    }
    this.restoreFocus(focused);
  }

  private renderMessage(message: string): void {
    this.listsEl.createDiv({ cls: 'mgit-panel__empty', text: message, attr: { role: 'status' } });
  }

  private renderConflicts(files: readonly ConflictedFile[]): void {
    const group = new Collapsible(this.listsEl, {
      title: text.conflicts,
      hint: text.conflictsHint,
      count: files.length,
      expanded: !this.collapsedGroups.has('conflicts'),
      cls: 'mgit-collapsible--conflicts',
      onToggle: (expanded) => {
        this.rememberGroup('conflicts', expanded);
      },
    });
    group.toggleEl.setAttr('data-mgit-focus', 'group:conflicts');
    const list = group.bodyEl.createDiv({ cls: 'mgit-file-list', attr: { role: 'list', 'aria-label': text.conflicts } });
    const repo = this.host.store.selectedRepo;
    for (const file of [...files].sort(byPath)) {
      const { dir, name } = splitPath(file.path);
      const open = (): void => {
        if (repo) this.host.openFile(repo, file.path);
      };
      renderFileRow(list, {
        key: `conflicts:${file.path}`,
        path: file.path,
        name,
        dir: this.layout === 'flat' ? dir : '',
        letter: 'U',
        tone: 'conflict',
        toneLabel: text.kinds.conflict,
        tooltip: `${file.path}\n${text.conflictCodes[file.code]}`,
        depth: 0,
        openLabel: text.action(text.openFile, file.path),
        actions: [],
        onOpen: open,
      });
    }
  }

  private renderGroup(area: ChangeArea, files: readonly FileChange[], status: RepoStatus): void {
    const staged = area === 'staged';
    const group = new Collapsible(this.listsEl, {
      title: staged ? text.staged : text.unstaged,
      hint: staged ? text.stagedHint : text.unstagedHint,
      count: files.length,
      expanded: !this.collapsedGroups.has(area),
      onToggle: (expanded) => {
        this.rememberGroup(area, expanded);
      },
    });
    group.toggleEl.setAttr('data-mgit-focus', `group:${area}`);

    const empty = files.length === 0;
    const addGroupAction = (id: string, icon: string, label: string, hint: string, onClick: () => void): void => {
      const button = new IconButton(group.actionsEl, { icon, label, hint, onClick });
      button.setDisabled(empty);
      button.el.setAttr('data-mgit-focus', `group:${area}|${id}`);
      button.el.setAttr('aria-label', label);
      button.el.setAttr('title', hint);
    };
    if (staged) {
      addGroupAction('unstage-all', 'minus', text.unstageAll, text.unstageAllHint, () => {
        void this.unstageAll();
      });
    } else {
      addGroupAction('stage-all', 'plus', text.stageAll, text.stageAllHint, () => {
        void this.stageAll();
      });
      addGroupAction('discard-all', 'undo-2', text.discardAll, text.discardAllHint, () => {
        void this.discard(files);
      });
    }

    if (empty) {
      group.bodyEl.createDiv({ cls: 'mgit-collapsible__empty', text: staged ? text.stagedEmpty : text.unstagedEmpty });
      return;
    }

    const list = group.bodyEl.createDiv({ cls: 'mgit-file-list', attr: { role: 'list', 'aria-label': staged ? text.staged : text.unstaged } });
    if (this.layout === 'flat') {
      for (const file of [...files].sort(byPath)) renderFileRow(list, this.rowFor(file, area, status, 0, true));
      return;
    }

    for (const { node, depth } of flattenTree(buildTree(files), this.foldersCollapsedIn(area))) {
      if (node.kind === 'file') renderFileRow(list, this.rowFor(node.file, area, status, depth, false));
      else this.renderFolder(list, area, node.name, node.path, depth);
    }
  }

  private foldersCollapsedIn(area: ChangeArea): Set<string> {
    const prefix = `${area}:`;
    return new Set([...this.collapsedFolders].filter((key) => key.startsWith(prefix)).map((key) => key.slice(prefix.length)));
  }

  private renderFolder(parent: HTMLElement, area: ChangeArea, name: string, path: string, depth: number): void {
    const key = `${area}:${path}`;
    const collapsed = this.collapsedFolders.has(key);
    const row = parent.createDiv({ cls: 'mgit-folder', attr: { role: 'listitem' } });
    row.setCssProps({ '--mgit-depth': String(depth) });
    const button = row.createEl('button', {
      cls: 'mgit-folder__toggle',
      attr: { type: 'button', 'aria-expanded': String(!collapsed), 'aria-label': text.folderToggle(path), title: path, 'data-mgit-focus': `folder:${key}` },
    });
    setIcon(button.createSpan({ cls: 'mgit-folder__chevron', attr: { 'aria-hidden': 'true' } }), collapsed ? 'chevron-right' : 'chevron-down');
    button.createSpan({ cls: 'mgit-folder__name', text: name });
    button.addEventListener('click', () => {
      if (collapsed) this.collapsedFolders.delete(key);
      else this.collapsedFolders.add(key);
      this.render();
    });
  }

  private rememberGroup(key: string, expanded: boolean): void {
    // The group already shows its new state: only remember it, for the next time the lists are drawn.
    if (expanded) this.collapsedGroups.delete(key);
    else this.collapsedGroups.add(key);
  }

  private rowFor(file: FileChange, area: ChangeArea, status: RepoStatus, depth: number, flat: boolean): RowModel {
    const repo = this.host.store.selectedRepo;
    const staged = area === 'staged';
    const { dir, name } = splitPath(file.path);
    const actions: RowAction[] = [];

    if (staged) {
      actions.push({
        id: 'unstage',
        icon: 'minus',
        label: text.unstage,
        hint: text.unstageHint,
        disabled: false,
        onClick: () => {
          void this.unstage([file]);
        },
      });
    } else {
      actions.push({
        id: 'stage',
        icon: 'plus',
        label: text.stage,
        hint: text.stageHint,
        disabled: false,
        onClick: () => {
          void this.stage([file]);
        },
      });
      actions.push({
        id: 'discard',
        icon: 'undo-2',
        label: text.discard,
        hint: file.kind === 'untracked' ? text.discardNewHint : text.discardHint,
        disabled: false,
        onClick: () => {
          void this.discard([file]);
        },
      });
    }
    if (file.kind !== 'deleted' && repo) {
      actions.push({
        id: 'open',
        icon: 'file-text',
        label: text.openFile,
        hint: text.openFileHint,
        disabled: false,
        onClick: () => {
          this.host.openFile(repo, file.path);
        },
      });
    }

    const tooltip = file.originalPath !== null ? `${file.path}\n${text.renamedFrom(file.originalPath)}` : file.path;
    return {
      key: `${area}:${file.path}`,
      path: file.path,
      name,
      dir: flat ? dir : '',
      letter: KIND_LETTER[file.kind],
      tone: KIND_TONE[file.kind],
      toneLabel: text.kinds[file.kind],
      tooltip,
      depth,
      openLabel: text.showChanges(file.path),
      actions,
      onOpen: () => {
        const id = this.host.store.selectedRepoId;
        if (id !== null) this.host.openDiff(diffRequestFor(id, file, area, { noCommits: status.branch.noCommits }));
      },
    };
  }

  // -- keyboard focus --------------------------------------------------------------------------

  /** The focus key of the control that has the focus in the lists, and the group it is in. */
  private captureFocus(): { key: string; group: string | null } | null {
    const active = this.listsEl.ownerDocument.activeElement;
    if (!active || !this.listsEl.contains(active)) return null;
    const key = active.getAttribute('data-mgit-focus');
    if (key === null) return null;
    const group = active.closest('.mgit-collapsible')?.querySelector('.mgit-collapsible__toggle')?.getAttribute('data-mgit-focus') ?? null;
    return { key, group };
  }

  /** Puts the focus back on the same control, or on the header of its group when the row moved elsewhere. */
  private restoreFocus(previous: { key: string; group: string | null } | null): void {
    if (previous === null) return;
    const controls = Array.from(this.listsEl.querySelectorAll<HTMLElement>('[data-mgit-focus]'));
    const target =
      controls.find((el) => el.getAttribute('data-mgit-focus') === previous.key) ?? controls.find((el) => el.getAttribute('data-mgit-focus') === previous.group);
    target?.focus();
  }

  // -- actions ---------------------------------------------------------------------------------

  /** Runs a change of the repository once at a time and tells the user when it fails. Returns whether it worked. */
  private async perform(action: (repoId: string, repo: RepoInfo) => Promise<void>, describeFailure: (error: unknown) => string): Promise<boolean> {
    const { store } = this.host;
    const repo = store.selectedRepo;
    if (!repo || this.pending) return false;
    this.pending = true;
    try {
      await action(repo.id, repo);
      return true;
    } catch (error) {
      this.host.notify(describeFailure(error));
      return false;
    } finally {
      this.pending = false;
    }
  }

  private async stage(files: readonly FileChange[]): Promise<void> {
    await this.perform((id) => this.host.changes.stage(id, files), (error) => text.notices.stageFailed(errorText(error)));
  }

  private async unstage(files: readonly FileChange[]): Promise<void> {
    await this.perform((id) => this.host.changes.unstage(id, files), (error) => text.notices.unstageFailed(errorText(error)));
  }

  private async stageAll(): Promise<void> {
    await this.perform((id) => this.host.changes.stageAll(id), (error) => text.notices.stageFailed(errorText(error)));
  }

  private async unstageAll(): Promise<void> {
    await this.perform((id) => this.host.changes.unstageAll(id), (error) => text.notices.unstageFailed(errorText(error)));
  }

  /** Throws the changes of files away, after asking (unless the setting says not to). */
  private async discard(files: readonly FileChange[]): Promise<void> {
    if (files.length === 0 || this.pending) return;
    if (this.host.getChangesSettings().confirmDiscard) {
      const result = await this.host.confirm(this.discardQuestion(files));
      if (!result.confirmed) return;
    }
    await this.perform(
      async (id) => {
        const result = await this.host.changes.discard(id, files);
        const done = result.restored.length + result.deleted.length;
        if (done > 0) this.host.notify(text.notices.discarded(done));
        if (result.skipped.length > 0) this.host.notify(text.notices.discardSkipped(result.skipped.length));
      },
      (error) => text.notices.discardFailed(errorText(error)),
    );
  }

  private discardQuestion(files: readonly FileChange[]): ConfirmOptions {
    const question = text.confirmDiscard;
    const [only] = files;
    let message: string;
    if (files.length === 1 && only) message = only.kind === 'untracked' ? question.oneNew(only.path) : question.one(only.path);
    else message = question.many(files.length);
    return {
      title: question.title,
      message,
      items: [...files].sort(byPath).map((file) => (file.kind === 'untracked' ? question.itemNew(file.path) : question.itemChanged(file.path))),
      confirmLabel: question.confirm,
      cancelLabel: question.cancel,
      destructive: true,
    };
  }

  private async confirmStageAll(): Promise<boolean> {
    if (!this.host.getChangesSettings().askStageAllOnCommit) return true;
    const question = STRINGS.commitBox.stageAllConfirm;
    const result = await this.host.confirm({
      title: question.title,
      message: question.message,
      confirmLabel: question.confirm,
      cancelLabel: question.cancel,
      rememberLabel: question.remember,
    });
    if (result.confirmed && result.remember) this.host.setAskStageAllOnCommit(false);
    return result.confirmed;
  }

  private async commit(message: string, stageAll: boolean): Promise<boolean> {
    const branch = this.currentState()?.status?.branch;
    const where = branch?.head ?? (branch?.oid ? branch.oid.slice(0, 7) : '');
    return this.perform(
      async (id) => {
        const result = stageAll ? await this.host.changes.stageAllAndCommit(id, message) : await this.host.changes.commit(id, message);
        this.host.notify(text.notices.committed(where, result.sha));
      },
      (error) => {
        if (error instanceof EmptyCommitMessageError) return text.notices.emptyMessage;
        if (error instanceof NothingToCommitError) return text.notices.nothingToCommit;
        return text.notices.commitFailed(errorText(error));
      },
    );
  }
}
