import { Menu } from 'obsidian';

import type { GraphCommit, GraphRow, GraphScope, GraphSession } from '../../core/services/GraphService';
import { IconButton } from '../../shared/IconButton';
import { STRINGS } from '../strings';
import { CommitDetailsPanel } from './CommitDetailsPanel';
import { MAX_GRAPH_LANES, ROW_HEIGHT } from './graphSvg';
import { renderHistoryRow } from './HistoryRow';
import type { SidebarHost } from './SidebarHost';

/** What the History tab needs from the host. */
export type HistoryPanelHost = Pick<SidebarHost, 'store' | 'colours' | 'history' | 'branchActions' | 'openDiff' | 'copyText' | 'notify' | 'getRemoteName'>;

const text = STRINGS.history;

/** The height that is assumed for the list before it has been laid out (and in a test, where nothing is). */
export const DEFAULT_VIEWPORT = 560;

/** Rows drawn above and below what is visible, so that scrolling never shows an empty gap. */
export const WINDOW_BUFFER = 8;

/** The next page is asked for when the end of the list is this close (pixels). */
const LOAD_AHEAD = 300;

/** What the panel shows instead of the list. */
interface Message {
  text: string;
  busy?: boolean;
  /** Offers a Try again button. */
  retry?: boolean;
  /** There is nothing to filter or refresh (no repository, no commits yet): the toolbar goes away too. */
  bare?: boolean;
}

/**
 * The History tab (functional plan 12): the graph of the commits of all branches, newest first, in pages that are read when the
 * list is scrolled to its end. The list is windowed: only the rows that can be seen (plus a few) are in the page, each with its own
 * small SVG, however long the history is. A click or Enter opens the details of a commit, Escape closes them; a right click offers
 * "Create branch from here" and "Copy commit hash". The list is read again when the branches change (a commit, a fetch, a switch),
 * not on every change of the status, and the selected commit stays selected when it is still there.
 */
export class HistoryPanel {
  readonly el: HTMLElement;
  private readonly filterEl: HTMLSelectElement;
  private readonly refreshButton: IconButton;
  private readonly toolbarEl: HTMLElement;
  private readonly messageEl: HTMLElement;
  private readonly scrollEl: HTMLElement;
  private readonly listEl: HTMLElement;
  private readonly sentinelEl: HTMLElement;
  private readonly footerEl: HTMLElement;
  private readonly details: CommitDetailsPanel;
  private readonly unsubscribe: (() => void)[] = [];
  private readonly rendered = new Map<number, HTMLElement>();
  private observer: IntersectionObserver | null = null;
  private resizer: ResizeObserver | null = null;

  private scope: GraphScope = 'all';
  private readonly hintEl: HTMLElement;
  private session: GraphSession | null = null;
  /** Which repository and which scope the rows on screen were read for. */
  private shownFor: { repoId: string; scope: GraphScope } | null = null;
  private selectedSha: string | null = null;
  private focusIndex = 0;
  private lanes = 1;
  private ticket = 0;
  private visible: boolean;
  /** Set when something changed while the tab was hidden or the user asked for a refresh. */
  private dirty = true;
  private stateKey = '';
  private coloursKey = '';
  private loadingMore = false;
  private moreFailed = false;
  private reloading = false;
  private savedScroll = 0;

  constructor(
    parent: HTMLElement,
    private readonly host: HistoryPanelHost,
    options: { visible?: boolean } = {},
  ) {
    this.visible = options.visible ?? true;
    this.el = parent.createDiv({ cls: 'mgit-history' });

    this.toolbarEl = this.el.createDiv({ cls: 'mgit-history__toolbar', attr: { role: 'group', 'aria-label': text.toolbarLabel } });
    this.filterEl = this.toolbarEl.createEl('select', { cls: 'dropdown mgit-history__filter', attr: { 'aria-label': text.filterLabel, title: text.filterLabel } });
    this.filterEl.createEl('option', { text: text.filterAll, attr: { value: 'all' } });
    this.filterEl.createEl('option', { text: text.filterCurrent, attr: { value: 'current' } });
    this.filterEl.createEl('option', { text: text.filterMap, attr: { value: 'map' } });
    this.filterEl.addEventListener('change', () => {
      this.scope = this.filterEl.value === 'current' ? 'current' : this.filterEl.value === 'map' ? 'map' : 'all';
      this.applyScope();
    });
    this.refreshButton = new IconButton(this.toolbarEl, {
      icon: 'refresh-cw',
      label: text.refresh,
      hint: text.refreshHint,
      onClick: () => {
        this.dirty = true;
        this.sync();
      },
    });

    this.hintEl = this.el.createDiv({ cls: 'mgit-history__hint', text: text.mapHint, attr: { role: 'note' } });
    this.hintEl.hidden = true;

    const body = this.el.createDiv({ cls: 'mgit-history__body' });
    this.messageEl = body.createDiv({ cls: 'mgit-history__message' });
    this.scrollEl = body.createDiv({ cls: 'mgit-history__scroll' });
    this.listEl = this.scrollEl.createDiv({ cls: 'mgit-history__list', attr: { role: 'listbox', 'aria-label': text.listLabel, title: text.listHint } });
    this.sentinelEl = this.scrollEl.createDiv({ cls: 'mgit-history__sentinel', attr: { 'aria-hidden': 'true' } });
    this.footerEl = this.scrollEl.createDiv({ cls: 'mgit-history__footer' });

    this.details = new CommitDetailsPanel(this.el, host, {
      onClose: () => {
        this.closeDetails();
      },
      onCopy: (sha) => {
        void this.copy(sha);
      },
      onCreateBranch: (commit) => {
        void this.createBranchFrom(commit);
      },
    });

    this.scrollEl.addEventListener('scroll', () => {
      this.renderWindow();
    });
    this.listEl.addEventListener('click', (event) => {
      const index = this.indexOf(event.target);
      if (index !== null) this.select(index);
    });
    this.listEl.addEventListener('keydown', (event) => {
      this.onKey(event);
    });
    this.listEl.addEventListener('contextmenu', (event) => {
      const index = this.indexOf(event.target);
      const row = index === null ? undefined : this.session?.rows[index];
      if (!row) return;
      event.preventDefault();
      this.focusIndex = index ?? 0;
      this.openMenu(row.commit, { x: event.clientX, y: event.clientY });
    });
    // Escape closes the details wherever the focus is: on a row or in the details themselves.
    this.el.addEventListener('keydown', (event) => {
      if (event.key !== 'Escape' || !this.details.visible) return;
      event.preventDefault();
      event.stopPropagation();
      this.closeDetails();
    });

    if (typeof IntersectionObserver !== 'undefined') {
      this.observer = new IntersectionObserver(
        (entries) => {
          if (entries.some((entry) => entry.isIntersecting)) void this.loadMore();
        },
        { root: this.scrollEl, rootMargin: `0px 0px ${LOAD_AHEAD}px 0px` },
      );
      this.observer.observe(this.sentinelEl);
    }
    if (typeof ResizeObserver !== 'undefined') {
      this.resizer = new ResizeObserver(() => {
        this.renderWindow();
      });
      this.resizer.observe(this.scrollEl);
    }

    const { store } = host;
    // The branches changed (a commit, a fetch, a switch, a new branch): the history may have too. A status change that does not
    // move HEAD does not, so `sync` compares what the list was read for.
    this.unsubscribe.push(
      store.on('branchesChanged', (id) => {
        if (id === store.selectedRepoId) this.sync();
      }),
      store.on('statusChanged', (id) => {
        if (id === store.selectedRepoId) this.sync();
      }),
      store.on('selectionChanged', () => {
        this.forgetList();
        this.sync();
      }),
    );
    this.showMessage({ text: text.loading, busy: true });
    this.sync();
  }

  /** Switches to the branch map (the Branches tab offers it) and reads it. */
  showBranchMap(): void {
    this.scope = 'map';
    this.filterEl.value = 'map';
    this.applyScope();
  }

  private applyScope(): void {
    this.hintEl.hidden = this.scope !== 'map';
    this.sync();
  }

  destroy(): void {
    this.ticket += 1;
    for (const stop of this.unsubscribe.splice(0)) stop();
    this.observer?.disconnect();
    this.resizer?.disconnect();
    this.details.destroy();
    this.el.remove();
  }

  /** Called by the tab strip. A hidden tab does not read the log; when it comes back it catches up with what changed meanwhile. */
  setVisible(visible: boolean): void {
    if (visible === this.visible) return;
    this.visible = visible;
    if (!visible) {
      this.savedScroll = this.scrollEl.scrollTop;
      return;
    }
    this.scrollEl.scrollTop = this.savedScroll;
    this.sync();
    this.renderWindow();
  }

  // -- what to show ----------------------------------------------------------------------------

  /**
   * The repository the list is about, and the facts that make a different list: the tips of the branches, the main branch and where
   * HEAD is. A commit moves the tip of its branch, so the tips are enough; the commit that HEAD is on only counts for a detached HEAD.
   * That way a commit (a status change first, then a branch change) reads the list once.
   */
  private currentKey(): string {
    const { store } = this.host;
    const id = store.selectedRepoId;
    const state = id === null ? undefined : store.getState(id);
    const branches = state?.branches;
    const head = state?.status?.branch;
    return JSON.stringify([
      id,
      this.scope,
      state?.summary?.noCommits === true || head?.noCommits === true,
      branches ? [branches.local.map((branch) => [branch.name, branch.sha]), branches.remote.map((branch) => [branch.remote, branch.name, branch.sha])] : null,
      state?.defaultBranch ?? null,
      head?.head ?? null,
      head?.detached === true ? head.oid : null,
      state?.summaryError ?? null,
    ]);
  }

  private coloursNow(): string {
    const { store, colours } = this.host;
    const id = store.selectedRepoId;
    const branches = id === null ? undefined : store.getState(id)?.branches;
    if (id === null || !branches) return '';
    return JSON.stringify([
      branches.local.map((branch) => colours.colourOf(id, branch.name)),
      branches.remote.map((branch) => colours.colourOfRemote(id, `${branch.remote}/${branch.name}`)),
    ]);
  }

  /** Looks at what the store says and does what that needs: nothing, a redraw (colours), or reading the list again. */
  private sync(): void {
    const key = this.currentKey();
    if (key !== this.stateKey || this.dirty) {
      this.stateKey = key;
      this.coloursKey = this.coloursNow();
      this.dirty = false;
      void this.reload();
      return;
    }
    const colours = this.coloursNow();
    if (colours !== this.coloursKey) {
      this.coloursKey = colours;
      this.redraw();
    }
  }

  /** Drops what is on screen: another repository was selected. */
  private forgetList(): void {
    this.ticket += 1;
    this.session = null;
    this.shownFor = null;
    this.selectedSha = null;
    this.focusIndex = 0;
    this.lanes = 1;
    this.moreFailed = false;
    this.loadingMore = false;
    this.rendered.clear();
    this.listEl.empty();
    this.details.hide();
    this.details.forget();
    this.dirty = true;
  }

  /**
   * Reads the first page again. When the list on screen is for the same repository and filter, it stays until the new page is
   * there (no flicker); otherwise the panel shows that it is reading.
   */
  private async reload(): Promise<void> {
    const { store, history } = this.host;
    const ticket = ++this.ticket;
    const id = store.selectedRepoId;
    const state = id === null ? undefined : store.getState(id);

    if (id === null || !state) {
      this.dropSession();
      this.showMessage({ text: text.noRepository, bare: true });
      return;
    }
    if (state.summary?.noCommits === true || state.status?.branch.noCommits === true) {
      this.dropSession();
      this.showMessage({ text: STRINGS.panels.noCommits, bare: true });
      return;
    }
    // The branches and the status are read together when a repository is selected: wait for both, so the log is read once.
    if (!state.branches || !state.status) {
      this.dropSession();
      this.showMessage(state.summaryError ? { text: text.readFailed, retry: true } : { text: text.loading, busy: true });
      return;
    }

    // A hidden tab says what it can without git (no repository, no commits yet) but does not read the log: it does so when it is shown.
    if (!this.visible) {
      this.dirty = true;
      if (this.session === null) this.showMessage({ text: text.loading, busy: true });
      return;
    }

    const keep = this.session !== null && this.shownFor?.repoId === id && this.shownFor.scope === this.scope && this.session.rows.length > 0;
    if (!keep) {
      this.dropSession();
      this.showMessage({ text: text.loading, busy: true });
    }
    this.reloading = true;
    this.refreshButton.setSpinning(true);

    const session = history.open(id, { scope: this.scope });
    try {
      await session.loadNext();
    } catch {
      if (ticket !== this.ticket) return;
      this.reloading = false;
      this.refreshButton.setSpinning(false);
      // The list that is on screen is better than an error: the refresh button is still there.
      if (!keep) this.showMessage({ text: text.readFailed, retry: true });
      return;
    }
    if (ticket !== this.ticket) return;
    this.reloading = false;
    this.refreshButton.setSpinning(false);
    try {
      this.adopt(id, session);
    } catch (error) {
      // Say what went wrong on screen instead of leaving a list without rows.
      if (ticket === this.ticket) this.showMessage({ text: text.drawFailed(error instanceof Error ? error.message : String(error)), retry: true });
    }
  }

  private dropSession(): void {
    this.session = null;
    this.shownFor = null;
    this.rendered.clear();
    this.listEl.empty();
    this.reloading = false;
    this.refreshButton.setSpinning(false);
  }

  /** A freshly read first page replaces what was on screen. */
  private adopt(repoId: string, session: GraphSession): void {
    const hadFocus = this.listEl.contains(this.listEl.ownerDocument.activeElement);
    this.session = session;
    this.shownFor = { repoId, scope: this.scope };
    this.moreFailed = false;
    this.loadingMore = false;
    this.rendered.clear();
    this.listEl.empty();
    this.showList();
    this.afterRows();
    const selected = this.selectedSha === null ? -1 : this.indexOfSha(this.selectedSha);
    if (selected >= 0) this.focusIndex = selected;
    this.focusIndex = Math.min(this.focusIndex, Math.max(0, session.rows.length - 1));
    this.renderWindow();
    if (hadFocus) this.rendered.get(this.focusIndex)?.focus();
  }

  private showMessage(message: Message): void {
    this.messageEl.empty();
    this.messageEl.hidden = false;
    this.scrollEl.hidden = true;
    this.toolbarEl.hidden = message.bare === true;
    this.messageEl.setAttr('aria-busy', message.busy === true ? 'true' : null);
    this.messageEl.createDiv({ cls: 'mgit-panel__empty', text: message.text, attr: { role: message.retry ? 'alert' : 'status' } });
    if (message.retry) {
      const retry = this.messageEl.createEl('button', { cls: 'mgit-history__retry', text: text.retry, attr: { type: 'button' } });
      retry.addEventListener('click', () => {
        this.dirty = true;
        this.sync();
      });
    }
    this.selectedSha = null;
    this.details.hide();
  }

  private showList(): void {
    this.messageEl.hidden = true;
    this.scrollEl.hidden = false;
    this.toolbarEl.hidden = false;
  }

  // -- the rows --------------------------------------------------------------------------------

  /** Called after rows were added: the size of the list, the width of the graph, the selection, the footer, the next page. */
  private afterRows(): void {
    const session = this.session;
    if (!session) return;
    const rows = session.rows;
    let widest = 1;
    for (const row of rows) widest = Math.max(widest, row.width);
    this.lanes = Math.min(MAX_GRAPH_LANES, widest);
    this.listEl.setCssProps({ '--mgit-history-rows': String(rows.length), '--mgit-graph-lanes': String(this.lanes) });
    this.listEl.setAttr('aria-busy', this.loadingMore || this.reloading ? 'true' : null);
    // The rows on screen were drawn before this page came: tell them how long the list is now.
    for (const el of this.rendered.values()) el.setAttr('aria-setsize', this.setSize());
    // A commit that is not in the list (any more) cannot stay selected once everything is read; until then it may still turn up.
    if (this.selectedSha !== null && session.ended && this.indexOfSha(this.selectedSha) < 0) this.clearSelection();
    this.renderFooter();
    // The sentinel only reports a change: look again, in case the next page is already in view.
    if (this.observer) {
      this.observer.unobserve(this.sentinelEl);
      this.observer.observe(this.sentinelEl);
    }
  }

  private async loadMore(): Promise<void> {
    const session = this.session;
    if (!session || session.ended || this.loadingMore || this.moreFailed || this.reloading) return;
    this.loadingMore = true;
    this.renderFooter();
    let failed = false;
    try {
      await session.loadNext();
    } catch {
      failed = true;
    }
    // A reload that finished meanwhile put another session in place (and reset the flags): this page belongs to the old one.
    if (session !== this.session) return;
    this.loadingMore = false;
    this.moreFailed = failed;
    this.afterRows();
    this.renderWindow();
  }

  private renderFooter(): void {
    const session = this.session;
    this.footerEl.empty();
    if (!session || session.rows.length === 0) return;
    if (this.moreFailed) {
      this.footerEl.createSpan({ cls: 'mgit-history__footer-text', text: text.moreFailed, attr: { role: 'alert' } });
      const retry = this.footerEl.createEl('button', { cls: 'mgit-history__retry', text: text.retry, attr: { type: 'button' } });
      retry.addEventListener('click', () => {
        this.moreFailed = false;
        void this.loadMore();
      });
    } else if (this.loadingMore) {
      this.footerEl.createSpan({ cls: 'mgit-history__footer-text', text: text.loadingMore, attr: { role: 'status' } });
    } else if (session.ended) {
      this.footerEl.createSpan({ cls: 'mgit-history__footer-text', text: text.endOfHistory, attr: { role: 'status' } });
    }
  }

  /** Draws the rows that can be seen, plus a few above and below, and takes the others out of the page. */
  private renderWindow(): void {
    const session = this.session;
    if (!this.visible || !session || this.scrollEl.hidden) return;
    const rows = session.rows;
    const height = this.scrollEl.clientHeight > 0 ? this.scrollEl.clientHeight : DEFAULT_VIEWPORT;
    const top = this.scrollEl.scrollTop;
    const first = Math.max(0, Math.floor(top / ROW_HEIGHT) - WINDOW_BUFFER);
    const last = Math.min(rows.length - 1, Math.ceil((top + height) / ROW_HEIGHT) + WINDOW_BUFFER);

    const active = this.listEl.ownerDocument.activeElement;
    for (const [index, el] of [...this.rendered]) {
      // A row that has the focus stays, so scrolling with the mouse wheel does not throw the keyboard away.
      if ((index >= first && index <= last) || el.contains(active)) continue;
      el.remove();
      this.rendered.delete(index);
    }
    for (let index = first; index <= last; index++) {
      const row = rows[index];
      if (!row || this.rendered.has(index)) continue;
      const el = this.createRow(index, row);
      const after = [...this.rendered.keys()].filter((other) => other > index).sort((a, b) => a - b)[0];
      this.listEl.insertBefore(el, after === undefined ? null : (this.rendered.get(after) ?? null));
      this.rendered.set(index, el);
    }
  }

  private createRow(index: number, row: GraphRow): HTMLElement {
    const { colours } = this.host;
    const repoId = this.shownFor?.repoId ?? '';
    const remote = this.host.getRemoteName();
    return renderHistoryRow(this.listEl, {
      index,
      setSize: this.setSize(),
      row,
      selected: row.commit.sha === this.selectedSha,
      tabbable: index === this.focusIndex,
      // Branch names are looked up like the names of remote branches: that gives the colour of the local branch of that name.
      colourOf: (key) => (key === null ? null : colours.colourOfRemote(repoId, `${remote}/${key}`)),
      chipColour: (name) => colours.colourOf(repoId, name),
    });
  }

  /** The number of rows for `aria-setsize`: -1 while the end of the history has not been read. */
  private setSize(): number {
    const session = this.session;
    return session?.ended ? session.rows.length : -1;
  }

  /** Draws everything again (a colour changed). */
  private redraw(): void {
    this.rendered.clear();
    this.listEl.empty();
    this.renderWindow();
  }

  private indexOf(target: EventTarget | null): number | null {
    if (!(target instanceof Element)) return null;
    const row = target.closest('.mgit-history-row');
    const index = row === null ? Number.NaN : Number(row.getAttribute('data-index'));
    return Number.isInteger(index) ? index : null;
  }

  private indexOfSha(sha: string): number {
    return this.session?.rows.findIndex((row) => row.commit.sha === sha) ?? -1;
  }

  /** Marks the selected row and the row that takes the Tab key, in the rows that are on screen. */
  private applyRowState(): void {
    for (const [index, el] of this.rendered) {
      const selected = el.getAttribute('data-sha') === this.selectedSha;
      el.toggleClass('mgit-history-row--selected', selected);
      el.setAttr('aria-selected', String(selected));
      el.setAttr('tabindex', index === this.focusIndex ? '0' : '-1');
    }
  }

  // -- selection and details -------------------------------------------------------------------

  private select(index: number): void {
    const { store } = this.host;
    const row = this.session?.rows[index];
    const repoId = this.shownFor?.repoId ?? store.selectedRepoId;
    if (!row || repoId === null) return;
    this.selectedSha = row.commit.sha;
    this.focusIndex = index;
    this.applyRowState();
    this.details.show(repoId, row.commit);
    // The details take room from the list: the rows that can be seen are not the same any more.
    this.renderWindow();
    this.scrollRowIntoView(index);
  }

  private clearSelection(): void {
    this.selectedSha = null;
    this.details.hide();
    this.applyRowState();
    this.renderWindow();
  }

  private closeDetails(): void {
    this.clearSelection();
    this.rendered.get(this.focusIndex)?.focus();
  }

  private scrollRowIntoView(index: number): void {
    const top = index * ROW_HEIGHT;
    const height = this.scrollEl.clientHeight > 0 ? this.scrollEl.clientHeight : DEFAULT_VIEWPORT;
    if (top < this.scrollEl.scrollTop) this.scrollEl.scrollTop = top;
    else if (top + ROW_HEIGHT > this.scrollEl.scrollTop + height) this.scrollEl.scrollTop = top + ROW_HEIGHT - height;
    this.renderWindow();
  }

  // -- keyboard --------------------------------------------------------------------------------

  private onKey(event: KeyboardEvent): void {
    const rows = this.session?.rows ?? [];
    const here = this.indexOf(event.target) ?? this.focusIndex;
    const page = Math.max(1, Math.floor((this.scrollEl.clientHeight > 0 ? this.scrollEl.clientHeight : DEFAULT_VIEWPORT) / ROW_HEIGHT) - 1);
    let target: number;
    switch (event.key) {
      case 'ArrowDown':
        target = here + 1;
        break;
      case 'ArrowUp':
        target = here - 1;
        break;
      case 'PageDown':
        target = here + page;
        break;
      case 'PageUp':
        target = here - page;
        break;
      case 'Home':
        target = 0;
        break;
      case 'End':
        target = rows.length - 1;
        break;
      case 'Enter':
      case ' ':
        event.preventDefault();
        this.select(here);
        return;
      default:
        return;
    }
    event.preventDefault();
    this.focusRow(Math.max(0, Math.min(rows.length - 1, target)));
  }

  private focusRow(index: number): void {
    if (this.session === null || this.session.rows.length === 0) return;
    this.focusIndex = index;
    this.scrollRowIntoView(index);
    this.applyRowState();
    this.rendered.get(index)?.focus();
  }

  // -- what a row can do -----------------------------------------------------------------------

  private openMenu(commit: GraphCommit, at: { x: number; y: number }): void {
    const menu = new Menu();
    menu.addItem((item) =>
      item
        .setTitle(text.menu.createBranch)
        .setIcon('git-branch')
        .onClick(() => {
          void this.createBranchFrom(commit);
        }),
    );
    menu.addItem((item) =>
      item
        .setTitle(text.menu.copyHash)
        .setIcon('copy')
        .onClick(() => {
          void this.copy(commit.sha);
        }),
    );
    menu.showAtPosition(at);
  }

  private async createBranchFrom(commit: GraphCommit): Promise<void> {
    const id = this.shownFor?.repoId ?? this.host.store.selectedRepoId;
    if (id === null) return;
    await this.host.branchActions.createBranch(id, { from: { sha: commit.sha, subject: commit.subject } });
  }

  private async copy(sha: string): Promise<void> {
    try {
      await this.host.copyText(sha);
      this.host.notify(text.copied);
    } catch {
      this.host.notify(text.copyFailed);
    }
  }
}
