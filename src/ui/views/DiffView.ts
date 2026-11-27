import { MergeView } from '@codemirror/merge';
import { EditorState, type Extension } from '@codemirror/state';
import { EditorView, lineNumbers } from '@codemirror/view';
import { ItemView, type ViewStateResult, type WorkspaceLeaf } from 'obsidian';

import { ICON_DIFF, VIEW_TYPE_DIFF } from '../../constants';
import type { RepoStore } from '../../core/repo/RepoStore';
import { type DiffContent, type DiffRequest, type DiffService, parseDiffRequest, type RevisionSpec, UnknownRepoError } from '../../core/services/DiffService';
import { splitPath } from '../sidebar/changeTree';
import { STRINGS } from '../strings';
import { diffTheme } from './diffTheme';

/** What the diff view needs from the plugin. */
export interface DiffHost {
  readonly store: RepoStore;
  readonly diff: Pick<DiffService, 'load'>;
}

const text = STRINGS.diff;

/** The heading above one side of the comparison. */
export function sideLabel(spec: RevisionSpec): string {
  if (spec.label) return spec.label;
  switch (spec.kind) {
    case 'revision':
      return spec.rev;
    case 'index':
      return text.labels.staged;
    case 'worktree':
      return text.labels.workingCopy;
    case 'empty':
      return text.labels.newFile;
  }
}

/**
 * The side-by-side comparison of one file in the main area (technical plan 4.3). Both sides are
 * read-only; the header names the file and the two versions. The view keeps its request in its state,
 * so Obsidian restores it, and it redraws when the repository's status changes (a save, a commit).
 */
export class DiffView extends ItemView {
  private request: DiffRequest | null = null;
  private merge: MergeView | null = null;
  private shown: { key: string; left: string; right: string } | null = null;
  private loadCounter = 0;
  private readonly unsubscribe: (() => void)[] = [];

  constructor(
    leaf: WorkspaceLeaf,
    private readonly host: DiffHost,
  ) {
    super(leaf);
  }

  getViewType(): string {
    return VIEW_TYPE_DIFF;
  }

  getDisplayText(): string {
    return this.request ? text.title(splitPath(this.request.path).name) : text.untitled;
  }

  override getIcon(): string {
    return ICON_DIFF;
  }

  override getState(): Record<string, unknown> {
    return this.request ? { ...this.request } : {};
  }

  override async setState(state: unknown, result: ViewStateResult): Promise<void> {
    const request = parseDiffRequest(state);
    result.history = request !== null;
    this.request = request;
    await super.setState(state, result);
    await this.reload();
  }

  override onOpen(): Promise<void> {
    this.contentEl.empty();
    this.contentEl.addClass('mgit-diff-view');
    const { store } = this.host;
    this.unsubscribe.push(
      // The file or the repository changed: draw again, but only when the text itself is different.
      store.on('statusChanged', (id) => {
        if (id === this.request?.repoId) void this.reload();
      }),
      // The repositories may arrive after the view was restored.
      store.on('reposChanged', () => {
        void this.reload();
      }),
    );
    this.showMessage(text.invalid);
    return Promise.resolve();
  }

  override onClose(): Promise<void> {
    for (const stop of this.unsubscribe.splice(0)) stop();
    this.loadCounter += 1;
    this.destroyMerge();
    return Promise.resolve();
  }

  // -- loading ---------------------------------------------------------------------------------

  private async reload(): Promise<void> {
    const request = this.request;
    const ticket = ++this.loadCounter;
    if (!request) {
      this.showMessage(text.invalid);
      return;
    }
    if (!this.host.store.getRepo(request.repoId)) {
      // Before the first scan has finished the repository is not known yet: wait for `reposChanged`.
      this.showMessage(this.host.store.phase === 'idle' || this.host.store.scanning ? text.loading : text.repoMissing);
      return;
    }

    let content: DiffContent;
    try {
      content = await this.host.diff.load(request);
    } catch (error) {
      if (ticket !== this.loadCounter) return;
      this.showMessage(error instanceof UnknownRepoError ? text.repoMissing : `${text.failed} ${error instanceof Error ? (error.message.split('\n')[0] ?? '') : ''}`.trim());
      return;
    }
    if (ticket !== this.loadCounter) return;

    const key = JSON.stringify(request);
    if (this.shown && this.shown.key === key && this.shown.left === content.left && this.shown.right === content.right && !content.binary) return;
    this.show(request, content, key);
  }

  // -- drawing ---------------------------------------------------------------------------------

  private destroyMerge(): void {
    this.merge?.destroy();
    this.merge = null;
  }

  private showMessage(message: string): void {
    this.destroyMerge();
    this.shown = null;
    this.contentEl.empty();
    this.contentEl.createDiv({ cls: 'mgit-diff__message', text: message, attr: { role: 'status' } });
  }

  private show(request: DiffRequest, content: DiffContent, key: string): void {
    const scrollTop = this.shown?.key === key ? (this.merge?.dom.scrollTop ?? 0) : 0;
    this.destroyMerge();
    this.contentEl.empty();

    const root = this.contentEl.createDiv({ cls: 'mgit-diff' });
    const { dir, name } = splitPath(request.path);
    const header = root.createDiv({ cls: 'mgit-diff__header' });
    header.createSpan({ cls: 'mgit-diff__name', text: name });
    if (dir !== '') header.createSpan({ cls: 'mgit-diff__dir', text: dir });
    header.setAttr('title', request.path);

    if (content.binary) {
      this.shown = null;
      const message = root.createDiv({ cls: 'mgit-diff__message', attr: { role: 'status' } });
      message.createEl('strong', { text: text.binary });
      message.createDiv({ cls: 'mgit-diff__hint', text: text.binaryHint });
      return;
    }

    const leftLabel = sideLabel(request.left);
    const rightLabel = sideLabel(request.right);
    const labels = root.createDiv({ cls: 'mgit-diff__labels' });
    labels.createSpan({ cls: 'mgit-diff__label', text: leftLabel });
    labels.createSpan({ cls: 'mgit-diff__label', text: rightLabel });
    this.shown = { key, left: content.left, right: content.right };

    if (content.left === content.right) {
      root.createDiv({ cls: 'mgit-diff__message', text: text.noTextChanges, attr: { role: 'status' } });
      return;
    }

    const body = root.createDiv({ cls: 'mgit-diff__body' });
    const side = (doc: string, label: string): { doc: string; extensions: Extension[] } => ({
      doc,
      extensions: [
        EditorState.readOnly.of(true),
        EditorView.editable.of(false),
        EditorView.lineWrapping,
        EditorView.contentAttributes.of({ 'aria-label': label, 'aria-readonly': 'true' }),
        lineNumbers(),
        diffTheme,
      ],
    });
    this.merge = new MergeView({
      a: side(content.left, leftLabel),
      b: side(content.right, rightLabel),
      parent: body,
      gutter: true,
      highlightChanges: true,
      collapseUnchanged: { margin: 3, minSize: 8 },
    });
    this.merge.dom.addClass('mgit-diff__merge');
    if (scrollTop > 0) this.merge.dom.scrollTop = scrollTop;
  }
}
