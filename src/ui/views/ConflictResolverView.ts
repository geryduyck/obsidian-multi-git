import { ItemView, type ViewStateResult, type WorkspaceLeaf } from 'obsidian';

import { ICON_RESOLVER, VIEW_TYPE_RESOLVER } from '../../constants';
import type { CarriedDecision } from '../../core/conflicts/ResolutionModel';
import type { RepoStore } from '../../core/repo/RepoStore';
import {
  type ConflictFileData,
  type ConflictService,
  type ConflictSide,
  type ConflictVersions,
  FileChangedError,
  NotConflictedError,
  OutsideOperationError,
} from '../../core/services/ConflictService';
import { describeMerge, type MergeLabels } from '../conflicts/mergeLabels';
import { splitPath } from '../sidebar/changeTree';
import { STRINGS } from '../strings';
import { ResolverSections } from './ResolverSections';
import { ResolverWhole } from './ResolverWhole';

/** What the resolver needs from the plugin. */
export interface ResolverHost {
  readonly store: RepoStore;
  readonly conflicts: Pick<ConflictService, 'load' | 'getVersions' | 'saveResolved' | 'resolveWhole'>;
  /** Shows a short message. */
  notify(message: string): void;
  /** Shows another conflicted file in the resolver (the "next file" button). */
  openFile(repoId: string, path: string): void;
}

/** The state Obsidian stores for the view: which file of which repository (technical plan 4.1). */
export interface ResolverRequest {
  repoId: string;
  /** Relative to the repository. */
  path: string;
}

/** Reads a request from stored view state. Returns null when it is not valid. */
export function parseResolverRequest(value: unknown): ResolverRequest | null {
  if (typeof value !== 'object' || value === null) return null;
  const { repoId, path } = value as Record<string, unknown>;
  return typeof repoId === 'string' && typeof path === 'string' && path !== '' ? { repoId, path } : null;
}

const text = STRINGS.conflicts.resolver;

function firstLine(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  return message.split('\n', 1)[0]?.trim() ?? '';
}

/**
 * The conflict resolver in the main area (technical plan 4.3, functional plan 10.2 and 10.3): one conflicted file at a time.
 * A text file is shown as unchanged text and conflict cards to decide one by one; a binary file, a file whose sections cannot
 * be read and a file that one side deleted are settled as a whole. Saving writes the file without conflict markers and marks
 * it as resolved, and the banner in the sidebar follows through the store.
 */
export class ConflictResolverView extends ItemView {
  private request: ResolverRequest | null = null;
  private loadCounter = 0;
  private sections: ResolverSections | null = null;
  private whole: ResolverWhole | null = null;
  private progressEl: HTMLElement | null = null;
  private buttons: { mine: HTMLButtonElement; theirs: HTMLButtonElement; save: HTMLButtonElement } | null = null;
  private busy = false;
  private done = false;
  /** The text of the file as it was read: saving checks that the file still is that text (a changed file is never overwritten). */
  private loadedText: string | null = null;
  /** Set when the file changed while the user was deciding: the decisions to keep and a note for the next drawing. */
  private carried: { decisions: readonly CarriedDecision[] } | null = null;
  private readonly unsubscribe: (() => void)[] = [];

  constructor(
    leaf: WorkspaceLeaf,
    private readonly host: ResolverHost,
  ) {
    super(leaf);
  }

  getViewType(): string {
    return VIEW_TYPE_RESOLVER;
  }

  getDisplayText(): string {
    return this.request ? text.title(splitPath(this.request.path).name) : text.untitled;
  }

  override getIcon(): string {
    return ICON_RESOLVER;
  }

  override getState(): Record<string, unknown> {
    return this.request ? { ...this.request } : {};
  }

  override async setState(state: unknown, result: ViewStateResult): Promise<void> {
    const request = parseResolverRequest(state);
    result.history = request !== null;
    this.request = request;
    await super.setState(state, result);
    await this.reload();
  }

  override onOpen(): Promise<void> {
    this.contentEl.empty();
    this.contentEl.addClass('mgit-resolver-view');
    const { store } = this.host;
    this.unsubscribe.push(
      // The file was settled (here, in the banner, or in a terminal): say so instead of showing old decisions.
      store.on('statusChanged', (id) => {
        if (id === this.request?.repoId) this.checkStillConflicted();
      }),
      // The repositories may arrive after the view was restored.
      store.on('reposChanged', () => {
        if (!this.sections && !this.whole && !this.done) void this.reload();
      }),
      // Something that was started outside Multi Git is recognised a moment after the conflicts show up: choices are not offered for it.
      store.on('mergeStateChanged', (id) => {
        if (id === this.request?.repoId && this.isOutside(id) && (this.sections || this.whole)) this.showMessage(STRINGS.conflicts.outside.resolver);
      }),
    );
    this.showMessage(text.invalid);
    return Promise.resolve();
  }

  override onClose(): Promise<void> {
    for (const stop of this.unsubscribe.splice(0)) stop();
    this.loadCounter += 1;
    this.clearBody();
    return Promise.resolve();
  }

  // -- loading ---------------------------------------------------------------------------------

  private async reload(): Promise<void> {
    const request = this.request;
    const ticket = ++this.loadCounter;
    this.done = false;
    if (!request) {
      this.showMessage(text.invalid);
      return;
    }
    const { store, conflicts } = this.host;
    if (!store.getRepo(request.repoId)) {
      // Before the first scan has finished the repository is not known yet: wait for `reposChanged`.
      this.showMessage(store.phase === 'idle' || store.scanning ? text.loading : text.repoMissing);
      return;
    }
    if (this.isOutside(request.repoId)) {
      this.showMessage(STRINGS.conflicts.outside.resolver);
      return;
    }
    // Decisions to keep from the reading before (the file changed): used by this drawing only.
    const carried = this.carried;
    this.carried = null;

    let data: ConflictFileData;
    let versions: ConflictVersions = { mine: null, theirs: null };
    try {
      data = await conflicts.load(request.repoId, request.path);
      // A preview that cannot be read is no reason to refuse the choice: the buttons work without it.
      if (data.mode !== 'sections') versions = await conflicts.getVersions(request.repoId, request.path).catch(() => versions);
    } catch (error) {
      if (ticket !== this.loadCounter) return;
      if (error instanceof NotConflictedError) this.showDone();
      else this.showMessage(`${text.failed} ${firstLine(error)}`.trim());
      return;
    }
    if (ticket !== this.loadCounter) return;

    const labels = describeMerge(store.getMergeState(request.repoId), store.getState(request.repoId)?.status?.branch.head ?? null);
    this.show(request, data, versions, labels, carried);
  }

  private isOutside(repoId: string): boolean {
    return this.host.store.getMergeState(repoId)?.context === 'otherOperation';
  }

  // -- drawing ---------------------------------------------------------------------------------

  private clearBody(): void {
    this.busy = false;
    this.loadedText = null;
    this.sections = null;
    this.whole?.destroy();
    this.whole = null;
    this.progressEl = null;
    this.buttons = null;
    this.contentEl.empty();
  }

  private showMessage(message: string): void {
    this.clearBody();
    this.contentEl.createDiv({ cls: 'mgit-resolver__message', text: message, attr: { role: 'status' } });
  }

  private drawHeader(root: HTMLElement, request: ResolverRequest, labels: MergeLabels): HTMLElement {
    const { dir, name } = splitPath(request.path);
    const header = root.createDiv({ cls: 'mgit-resolver__header' });
    const heading = header.createDiv({ cls: 'mgit-resolver__heading', attr: { title: request.path } });
    heading.createSpan({ cls: 'mgit-resolver__name', text: name });
    if (dir !== '') heading.createSpan({ cls: 'mgit-resolver__dir', text: dir });
    header.createDiv({ cls: 'mgit-resolver__context', text: labels.title });
    header.createDiv({ cls: 'mgit-resolver__legend', text: labels.legend });
    return header;
  }

  private show(request: ResolverRequest, data: ConflictFileData, versions: ConflictVersions, labels: MergeLabels, carried: { decisions: readonly CarriedDecision[] } | null): void {
    this.clearBody();
    const root = this.contentEl.createDiv({ cls: 'mgit-resolver' });
    const header = this.drawHeader(root, request, labels);
    if (carried) root.createDiv({ cls: 'mgit-resolver__changed', text: text.notices.changed, attr: { role: 'status' } });
    const body = root.createDiv({ cls: 'mgit-resolver__body' });

    if (data.mode === 'sections') {
      this.loadedText = data.text;
      this.drawToolbar(header, data);
      this.sections = new ResolverSections(body, {
        segments: data.segments,
        labels,
        ...(carried ? { inherit: carried.decisions } : {}),
        onChange: () => {
          this.updateToolbar();
        },
      });
      if (this.sections.model.total === 0) body.createEl('p', { cls: 'mgit-resolver__explain', text: text.noSections });
      this.updateToolbar();
      return;
    }

    this.whole = new ResolverWhole(body, {
      data,
      labels,
      versions,
      onChoose: (side) => {
        void this.chooseWhole(side);
      },
    });
  }

  private drawToolbar(header: HTMLElement, data: Extract<ConflictFileData, { mode: 'sections' }>): void {
    const bar = header.createDiv({ cls: 'mgit-resolver__toolbar' });
    this.progressEl = bar.createSpan({ cls: 'mgit-resolver__progress', attr: { role: 'status' } });
    const button = (label: string, hint: string, cls = ''): HTMLButtonElement => bar.createEl('button', { cls, text: label, attr: { type: 'button', title: hint } });
    const mine = button(text.keepMineAll, text.keepMineAllHint);
    const theirs = button(text.useTheirsAll, text.useTheirsAllHint);
    const save = button(data.segments.some((segment) => segment.kind === 'conflict') ? text.save : text.saveNoSections, text.save, 'mod-cta');
    mine.addEventListener('click', () => {
      this.sections?.decideAll('mine');
    });
    theirs.addEventListener('click', () => {
      this.sections?.decideAll('theirs');
    });
    save.addEventListener('click', () => {
      void this.saveSections();
    });
    this.buttons = { mine, theirs, save };
  }

  /** The progress line and whether "Save and mark resolved" can be pressed. */
  private updateToolbar(): void {
    const { sections, buttons, progressEl } = this;
    if (!sections || !buttons || !progressEl) return;
    const { model } = sections;
    progressEl.setText(model.total === 0 ? '' : text.sectionsProgress(model.decided, model.total));
    const some = model.total > 0;
    for (const button of [buttons.mine, buttons.theirs]) {
      button.hidden = !some;
      button.setAttr('aria-disabled', this.busy ? 'true' : null);
    }
    const available = model.complete && !this.busy;
    buttons.save.setAttr('aria-disabled', available ? null : 'true');
    buttons.save.toggleClass('mgit-button--disabled', !available);
    buttons.save.setAttr('title', model.complete ? text.save : text.saveWaiting);
  }

  /** The file is settled: what is left to do, and the way to the next file. */
  private showDone(): void {
    const request = this.request;
    this.clearBody();
    this.done = true;
    if (!request) return;
    const { store } = this.host;
    const remaining = (store.getState(request.repoId)?.status?.conflicted ?? []).filter((file) => file.path !== request.path);

    const panel = this.contentEl.createDiv({ cls: 'mgit-resolver__done', attr: { role: 'status' } });
    panel.createEl('strong', { text: text.done.title });
    panel.createEl('p', { text: remaining.length > 0 ? text.done.remaining(remaining.length) : text.done.none });
    const next = remaining[0];
    if (next) {
      const button = panel.createEl('button', { cls: 'mod-cta', text: text.done.next, attr: { type: 'button' } });
      button.addEventListener('click', () => {
        this.host.openFile(request.repoId, next.path);
      });
    }
  }

  private checkStillConflicted(): void {
    const request = this.request;
    if (!request || this.done) return;
    const status = this.host.store.getState(request.repoId)?.status;
    if (status && !status.conflicted.some((file) => file.path === request.path) && (this.sections || this.whole)) this.showDone();
  }

  // -- saving ----------------------------------------------------------------------------------

  private setBusy(busy: boolean): void {
    this.busy = busy;
    this.whole?.setBusy(busy);
    this.updateToolbar();
  }

  private async saveSections(): Promise<void> {
    const { request, sections } = this;
    if (!request || !sections || !sections.model.complete || this.busy) return;
    this.setBusy(true);
    try {
      await this.host.conflicts.saveResolved(request.repoId, request.path, sections.model.build(), this.loadedText === null ? {} : { loadedText: this.loadedText });
      this.host.notify(text.notices.saved(splitPath(request.path).name));
      this.showDone();
    } catch (error) {
      if (error instanceof FileChangedError) {
        // The file is not the one the cards were made from: nothing was written. Read it again and keep what still applies.
        this.carried = { decisions: sections.model.snapshot() };
        await this.reload();
        this.host.notify(text.notices.changed);
        return;
      }
      this.host.notify(text.notices.failed(error instanceof OutsideOperationError ? STRINGS.conflicts.notices.outside : firstLine(error)));
      this.setBusy(false);
    }
  }

  private async chooseWhole(side: ConflictSide): Promise<void> {
    const request = this.request;
    if (!request || this.busy) return;
    this.setBusy(true);
    try {
      await this.host.conflicts.resolveWhole(request.repoId, request.path, side);
      this.host.notify(text.notices.saved(splitPath(request.path).name));
      this.showDone();
    } catch (error) {
      this.host.notify(text.notices.failed(error instanceof OutsideOperationError ? STRINGS.conflicts.notices.outside : firstLine(error)));
      this.setBusy(false);
    }
  }
}
