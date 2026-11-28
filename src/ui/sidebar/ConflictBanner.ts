import { setIcon } from 'obsidian';

import type { TabId } from '../../constants';
import { type ConflictFileInfo, type ConflictKind, keeperOf, kindOfCode } from '../../core/services/ConflictService';
import { describeMerge, type MergeLabels } from '../conflicts/mergeLabels';
import { STRINGS } from '../strings';
import { splitPath } from './changeTree';
import type { SidebarHost } from './SidebarHost';

/** The part of the sidebar host the banner uses. */
export type ConflictBannerHost = Pick<SidebarHost, 'store' | 'conflicts'>;

export interface ConflictBannerOptions {
  /** Called when the banner appears or goes away, so the sidebar can hide the Changes tab behind it. */
  onActiveChange: (active: boolean) => void;
}

const text = STRINGS.conflicts;

/** Kinds that can be decided section by section in the resolver. The other ones are chosen as a whole. */
const SECTION_KINDS: readonly ConflictKind[] = ['bothModified', 'bothAdded'];

/** What the banner knows about the merge that waits: the files with their state, and the words for it. */
interface Snapshot {
  repoId: string;
  labels: MergeLabels;
  /** Every file of the merge: unresolved ones first as git lists them, resolved ones in the order they were seen. */
  files: { path: string; resolved: boolean; kind: ConflictKind }[];
  remaining: number;
  mergeInProgress: boolean;
  /** An operation of the repository is running. */
  busy: boolean;
  bringsBackParked: boolean;
}

/** Looks at the store and describes the merge that waits for the selected repository, or null when nothing waits. */
function snapshotOf(host: ConflictBannerHost, kinds: ReadonlyMap<string, ConflictKind>): Snapshot | null {
  const { store } = host;
  const repoId = store.selectedRepoId;
  const state = repoId === null ? undefined : store.getState(repoId);
  const merge = state?.mergeState ?? null;
  if (repoId === null || !state || merge === null) return null;

  const status = state.status;
  const unresolved = new Map((status?.conflicted ?? []).map((file) => [file.path, file]));
  const paths = [...new Set([...merge.files, ...unresolved.keys()])];
  const files = paths.map((path) => {
    const entry = unresolved.get(path);
    return { path, resolved: entry === undefined, kind: kinds.get(path) ?? (entry ? kindOfCode(entry.code) : 'bothModified') };
  });
  return {
    repoId,
    labels: describeMerge(merge, status?.branch.head ?? null),
    files,
    remaining: unresolved.size,
    // A squash merge has no MERGE_HEAD but waits for its commit message just the same.
    mergeInProgress: status?.mergeInProgress === true || merge.squash !== undefined,
    busy: state.busyLabel !== null,
    bringsBackParked: merge.restoresParked ?? merge.onCancelled !== undefined,
  };
}

/** A button that stays focusable and keeps its tooltip while it is switched off. */
function setAvailable(button: HTMLElement, available: boolean, hint: string, reason?: string): void {
  button.setAttr('aria-disabled', available ? null : 'true');
  button.toggleClass('mgit-button--disabled', !available);
  button.setAttr('title', available ? hint : (reason ?? hint));
}

/**
 * The banner that takes the place of the Changes tab while a merge or a restore of parked changes waits for decisions
 * (functional plan 10.1): what is happening in words, the files with quick actions, the progress, and Finish and Cancel.
 */
export class ConflictBanner {
  readonly el: HTMLElement;
  private readonly titleEl: HTMLElement;
  private readonly summaryEl: HTMLElement;
  private readonly progressEl: HTMLElement;
  private readonly barEl: HTMLElement;
  private readonly fillEl: HTMLElement;
  private readonly listEl: HTMLElement;
  private readonly messageEl: HTMLElement;
  private readonly messageInput: HTMLTextAreaElement;
  private readonly actionsEl: HTMLElement;
  private readonly finishButton: HTMLButtonElement;
  private readonly cancelButton: HTMLButtonElement;
  private readonly unsubscribe: (() => void)[] = [];
  /** What the list of conflicted files said about each file (the kind needs a look at the file itself). */
  private kinds = new Map<string, ConflictKind>();
  private kindsFor = '';
  private listTicket = 0;
  private messageKey = '';
  private messageDirty = false;
  private pending = false;
  private active = false;
  private current: Snapshot | null = null;

  constructor(
    parent: HTMLElement,
    private readonly host: ConflictBannerHost,
    private readonly options: ConflictBannerOptions,
  ) {
    this.el = parent.createDiv({ cls: 'mgit-conflict-banner', attr: { role: 'region', 'aria-label': text.banner.region } });
    this.el.hidden = true;

    const head = this.el.createDiv({ cls: 'mgit-conflict-banner__head' });
    setIcon(head.createSpan({ cls: 'mgit-conflict-banner__icon', attr: { 'aria-hidden': 'true' } }), 'git-merge');
    const heading = head.createDiv({ cls: 'mgit-conflict-banner__heading' });
    this.titleEl = heading.createEl('strong', { cls: 'mgit-conflict-banner__title' });
    this.summaryEl = heading.createSpan({ cls: 'mgit-conflict-banner__summary', attr: { role: 'status' } });

    const progress = this.el.createDiv({ cls: 'mgit-conflict-banner__progress' });
    this.progressEl = progress.createDiv({ cls: 'mgit-conflict-banner__progress-text' });
    this.barEl = progress.createDiv({ cls: 'mgit-conflict-banner__bar', attr: { 'aria-hidden': 'true' } });
    this.fillEl = this.barEl.createDiv({ cls: 'mgit-conflict-banner__bar-fill' });

    this.listEl = this.el.createDiv({ cls: 'mgit-conflict-banner__files', attr: { role: 'list', 'aria-label': text.banner.filesLabel } });

    this.messageEl = this.el.createDiv({ cls: 'mgit-conflict-banner__message' });
    const label = this.messageEl.createEl('label', { cls: 'mgit-conflict-banner__message-label', text: text.banner.messageLabel });
    this.messageInput = this.messageEl.createEl('textarea', {
      cls: 'mgit-conflict-banner__message-input',
      attr: { rows: '3', title: text.banner.messageHint, 'aria-label': text.banner.messageLabel },
    });
    label.setAttr('title', text.banner.messageHint);
    this.messageInput.addEventListener('input', () => {
      this.messageDirty = true;
    });

    const actions = this.el.createDiv({ cls: 'mgit-conflict-banner__actions' });
    this.actionsEl = actions;
    this.finishButton = actions.createEl('button', { cls: 'mod-cta', attr: { type: 'button' } });
    this.cancelButton = actions.createEl('button', { cls: 'mod-warning', attr: { type: 'button' } });
    this.finishButton.addEventListener('click', () => {
      void this.finish();
    });
    this.cancelButton.addEventListener('click', () => {
      void this.cancel();
    });

    const { store } = host;
    const redraw = (id?: string): void => {
      if (id === undefined || id === store.selectedRepoId) this.render();
    };
    this.unsubscribe.push(
      store.on('statusChanged', redraw),
      store.on('mergeStateChanged', redraw),
      store.on('busyChanged', redraw),
      store.on('selectionChanged', () => {
        redraw();
      }),
    );
    this.render();
  }

  /** True while a merge or restore waits and the banner is shown. */
  get isActive(): boolean {
    return this.active;
  }

  destroy(): void {
    for (const stop of this.unsubscribe.splice(0)) stop();
    this.listTicket += 1;
    this.el.remove();
  }

  // -- drawing ---------------------------------------------------------------------------------

  private render(): void {
    const snapshot = snapshotOf(this.host, this.kinds);
    this.current = snapshot;
    const active = snapshot !== null;
    this.el.hidden = !active;
    if (active !== this.active) {
      this.active = active;
      this.options.onActiveChange(active);
    }
    if (!snapshot) {
      this.messageKey = '';
      this.kindsFor = '';
      return;
    }

    const { labels, files, remaining } = snapshot;
    this.titleEl.setText(labels.title);
    this.summaryEl.setText(labels.summary(remaining));

    const total = files.length;
    // Something started outside Multi Git is only shown: it has no progress to make here and nothing to finish or cancel.
    const shown = total > 0 && !labels.outside;
    this.progressEl.setText(shown ? text.banner.progress(total - remaining, total) : '');
    this.progressEl.hidden = !shown;
    this.barEl.hidden = !shown;
    this.actionsEl.hidden = labels.outside;
    this.fillEl.setCssProps({ '--mgit-progress': total === 0 ? '0%' : `${Math.round(((total - remaining) / total) * 100)}%` });

    this.renderFiles(snapshot);
    this.renderMessage(snapshot);

    const locked = this.pending || snapshot.busy;
    this.finishButton.setText(labels.finishLabel);
    this.cancelButton.setText(labels.cancelLabel);
    setAvailable(this.finishButton, remaining === 0 && !locked, labels.finishHint, remaining > 0 ? text.finishWaiting : labels.finishHint);
    setAvailable(this.cancelButton, !locked, labels.cancelHint);
    this.finishButton.setAttr('aria-busy', locked ? 'true' : null);

    void this.loadKinds(snapshot);
  }

  private renderFiles(snapshot: Snapshot): void {
    const focused = this.captureFocus();
    this.listEl.empty();
    const locked = this.pending || snapshot.busy;
    // Files that still need a decision come first.
    const ordered = [...snapshot.files].sort((a, b) => Number(a.resolved) - Number(b.resolved));
    for (const file of ordered) {
      const { dir, name } = splitPath(file.path);
      const row = this.listEl.createDiv({ cls: ['mgit-conflict-file', file.resolved ? 'mgit-conflict-file--resolved' : ''].filter(Boolean).join(' '), attr: { role: 'listitem' } });
      const top = row.createDiv({ cls: 'mgit-conflict-file__top' });
      const icon = top.createSpan({ cls: 'mgit-conflict-file__icon', attr: { 'aria-hidden': 'true' } });
      setIcon(icon, file.resolved ? 'check' : 'alert-triangle');

      if (file.resolved) {
        top.createSpan({ cls: 'mgit-conflict-file__name', text: name, attr: { title: file.path } });
        top.createSpan({ cls: 'mgit-conflict-file__state', text: text.banner.resolved });
        continue;
      }

      // Not ours to settle: the name and what is wrong, and no way to choose a version.
      if (snapshot.labels.outside) {
        top.createSpan({ cls: 'mgit-conflict-file__name', text: name, attr: { title: file.path } });
        if (dir !== '') top.createSpan({ cls: 'mgit-conflict-file__dir', text: dir });
        row.createDiv({ cls: 'mgit-conflict-file__note', text: snapshot.labels.caseText(file.kind) });
        continue;
      }

      const open = top.createEl('button', {
        cls: 'mgit-conflict-file__name mgit-conflict-file__open',
        attr: { type: 'button', title: file.path, 'aria-label': text.banner.open(file.path), 'data-mgit-focus': `${file.path}|open` },
      });
      open.createSpan({ text: name });
      if (dir !== '') open.createSpan({ cls: 'mgit-conflict-file__dir', text: dir });
      open.addEventListener('click', () => {
        this.host.conflicts.open(snapshot.repoId, file.path);
      });

      row.createDiv({ cls: 'mgit-conflict-file__note', text: snapshot.labels.caseText(file.kind) });
      const actions = row.createDiv({ cls: 'mgit-conflict-file__actions' });
      const keeper = keeperOf(file.kind);
      const mineMissing = file.kind === 'bothDeleted' || keeper === 'theirs';
      const theirsMissing = file.kind === 'bothDeleted' || keeper === 'mine';

      const choose = (label: string, hint: string, id: string, run: () => Promise<boolean>): void => {
        const button = actions.createEl('button', { text: label, attr: { type: 'button', 'data-mgit-focus': `${file.path}|${id}` } });
        setAvailable(button, !locked, hint);
        button.addEventListener('click', () => {
          if (this.pending || this.current?.busy === true) return;
          void this.runFile(run);
        });
      };
      choose(text.banner.keepMine, mineMissing ? `${snapshot.labels.keepMineHint}. ${text.sideHasNoFile}` : snapshot.labels.keepMineHint, 'mine', () =>
        this.host.conflicts.keepMine(snapshot.repoId, file.path),
      );
      choose(text.banner.useTheirs, theirsMissing ? `${snapshot.labels.useTheirsHint}. ${text.sideHasNoFile}` : snapshot.labels.useTheirsHint, 'theirs', () =>
        this.host.conflicts.useTheirs(snapshot.repoId, file.path),
      );

      const sections = SECTION_KINDS.includes(file.kind);
      const decide = actions.createEl('button', {
        cls: 'mgit-conflict-file__decide',
        text: sections ? text.banner.decide : text.banner.compare,
        attr: { type: 'button', title: sections ? text.banner.decideHint : text.banner.compareHint, 'data-mgit-focus': `${file.path}|decide` },
      });
      decide.addEventListener('click', () => {
        this.host.conflicts.open(snapshot.repoId, file.path);
      });
    }
    this.restoreFocus(focused);
  }

  /** The commit message is only for a merge. Typing is never overwritten: the prefill only fills an untouched field. */
  private renderMessage(snapshot: Snapshot): void {
    const visible = !snapshot.labels.restore && !snapshot.labels.outside && snapshot.mergeInProgress;
    this.messageEl.hidden = !visible;
    if (!visible) return;

    // One prefill per merge: what the user typed stays when the names of the sides become known a moment later.
    const key = snapshot.repoId;
    if (key === this.messageKey) return;
    this.messageKey = key;
    this.messageDirty = false;
    this.messageInput.value = '';
    void this.host.conflicts.defaultMessage(snapshot.repoId).then(
      (message) => {
        if (this.messageKey === key && !this.messageDirty) this.messageInput.value = message;
      },
      () => undefined,
    );
  }

  /** Reads what kind of conflict each file has (a file that is not text needs a look at the file itself) and draws the rows again once. */
  private async loadKinds(snapshot: Snapshot): Promise<void> {
    const signature = `${snapshot.repoId}|${snapshot.files.map((file) => `${file.path}:${file.resolved ? 1 : 0}`).join(',')}`;
    if (signature === this.kindsFor) return;
    this.kindsFor = signature;
    const ticket = ++this.listTicket;
    try {
      const list = await this.host.conflicts.list(snapshot.repoId);
      if (ticket !== this.listTicket) return;
      const kinds = new Map(list.map((file: ConflictFileInfo) => [file.path, file.kind]));
      const changed = [...kinds].some(([path, kind]) => this.kinds.get(path) !== kind);
      this.kinds = new Map([...this.kinds, ...kinds]);
      if (changed) this.render();
    } catch {
      // The rows keep the kinds that the status codes give.
    }
  }

  // -- actions ---------------------------------------------------------------------------------

  private async runFile(run: () => Promise<boolean>): Promise<void> {
    this.pending = true;
    this.render();
    try {
      await run();
    } finally {
      this.pending = false;
      this.render();
    }
  }

  private async finish(): Promise<void> {
    const snapshot = this.current;
    if (!snapshot || snapshot.remaining > 0 || this.pending || snapshot.busy) return;
    this.pending = true;
    this.render();
    try {
      await this.host.conflicts.finish(snapshot.repoId, this.messageInput.value);
    } finally {
      this.pending = false;
      this.render();
    }
  }

  private async cancel(): Promise<void> {
    const snapshot = this.current;
    if (!snapshot || this.pending || snapshot.busy) return;
    this.pending = true;
    this.render();
    try {
      await this.host.conflicts.cancel(snapshot.repoId);
    } finally {
      this.pending = false;
      this.render();
    }
  }

  // -- keyboard focus --------------------------------------------------------------------------

  private captureFocus(): string | null {
    const active = this.listEl.ownerDocument.activeElement;
    return active && this.listEl.contains(active) ? active.getAttribute('data-mgit-focus') : null;
  }

  private restoreFocus(key: string | null): void {
    if (key === null) return;
    const controls = Array.from(this.listEl.querySelectorAll<HTMLElement>('[data-mgit-focus]'));
    const path = key.slice(0, key.lastIndexOf('|'));
    (controls.find((el) => el.getAttribute('data-mgit-focus') === key) ?? controls.find((el) => el.getAttribute('data-mgit-focus')?.startsWith(`${path}|`)))?.focus();
  }
}

/**
 * A slim reminder above the other tabs while a merge waits: the banner itself lives in the Changes tab, and this strip
 * says so and takes the user there.
 */
export class ConflictStrip {
  readonly el: HTMLElement;
  private readonly textEl: HTMLElement;
  private readonly unsubscribe: (() => void)[] = [];
  private tab: TabId;

  constructor(
    parent: HTMLElement,
    private readonly host: ConflictBannerHost,
    tab: TabId,
    onShow: () => void,
  ) {
    this.tab = tab;
    this.el = parent.createDiv({ cls: 'mgit-conflict-strip', attr: { role: 'status' } });
    this.el.hidden = true;
    setIcon(this.el.createSpan({ cls: 'mgit-conflict-strip__icon', attr: { 'aria-hidden': 'true' } }), 'alert-triangle');
    this.textEl = this.el.createSpan({ cls: 'mgit-conflict-strip__text' });
    const show = this.el.createEl('button', { cls: 'mgit-conflict-strip__button', text: text.banner.stripShow, attr: { type: 'button' } });
    show.addEventListener('click', onShow);

    const { store } = host;
    const redraw = (id?: string): void => {
      if (id === undefined || id === store.selectedRepoId) this.render();
    };
    this.unsubscribe.push(
      store.on('statusChanged', redraw),
      store.on('mergeStateChanged', redraw),
      store.on('selectionChanged', () => {
        redraw();
      }),
    );
    this.render();
  }

  /** The tab that is in front. The strip hides on the Changes tab, where the banner is. */
  setTab(tab: TabId): void {
    this.tab = tab;
    this.render();
  }

  destroy(): void {
    for (const stop of this.unsubscribe.splice(0)) stop();
    this.el.remove();
  }

  private render(): void {
    const snapshot = snapshotOf(this.host, new Map());
    const visible = snapshot !== null && this.tab !== 'changes';
    this.el.hidden = !visible;
    if (snapshot) this.textEl.setText(`${snapshot.labels.title} ${snapshot.labels.summary(snapshot.remaining)}`);
  }
}
