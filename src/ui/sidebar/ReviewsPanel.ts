import { hasRemote } from '../../core/repo/types';
import type { ReviewBranch, ReviewDetails, ReviewList } from '../../core/services/ReviewService';
import { Collapsible } from '../../shared/Collapsible';
import { IconButton } from '../../shared/IconButton';
import { absoluteTime, relativeTime } from '../../shared/relativeTime';
import { STRINGS } from '../strings';
import { ReviewCard, type ReviewCardHost, reviewKey } from './ReviewCard';
import type { SidebarHost } from './SidebarHost';

/** What the Reviews tab needs from the host. */
export type ReviewsPanelHost = Pick<SidebarHost, 'store' | 'colours' | 'sync' | 'getRemoteName' | 'every'> & ReviewCardHost;

export interface ReviewsPanelHandlers {
  /** The number of incoming branches that are not approved yet: the badge of the tab. */
  onCount: (count: number) => void;
}

const text = STRINGS.reviews;

/** "Last fetched 5 minutes ago" is worked out again this often while the tab can be seen. */
export const FETCHED_REFRESH_MS = 60_000;

/** What the panel shows in place of the lists. */
type View =
  | { kind: 'message'; text: string; hint?: string; busy?: boolean; failed?: boolean }
  | { kind: 'list'; repoId: string; list: Extract<ReviewList, { status: 'ok' }> };

type OkList = Extract<ReviewList, { status: 'ok' }>;

/** The branches that are waiting for the user's review and are not approved yet: what the tab badge counts. */
export function countIncoming(list: ReviewList | null): number {
  if (list?.status !== 'ok') return 0;
  return list.branches.filter((branch) => branch.direction === 'incoming' && branch.status !== 'approved').length;
}

/**
 * The Reviews tab (functional plan 11.2): "Last fetched 5 minutes ago" with a Fetch button (the list is only as fresh as the last
 * fetch), and the branches that wait for a review in three groups: Incoming (work of colleagues, open by default), Outgoing (your own
 * work, with the feedback you got) and a collapsed Approved group for work that was approved and is still on the shared copy. The
 * list is read again whenever the branches change (a fetch, a push, a note). A repository without a remote says so.
 */
export class ReviewsPanel {
  readonly el: HTMLElement;
  private readonly fetchedEl: HTMLElement;
  private readonly fetchButton: IconButton;
  private readonly listsEl: HTMLElement;
  private readonly unsubscribe: (() => void)[] = [];
  private readonly collapsedGroups = new Set<string>(['approved']);
  /** The cards that show their details, by repository, branch and end of branch. */
  private readonly expanded = new Set<string>();
  private readonly details = new Map<string, ReviewDetails>();
  private view: View = { kind: 'message', text: text.loading, busy: true };
  private ticket = 0;
  private preconditions = '';
  private lastSignature = '';

  constructor(
    parent: HTMLElement,
    private readonly host: ReviewsPanelHost,
    private readonly handlers: ReviewsPanelHandlers,
  ) {
    this.el = parent.createDiv({ cls: 'mgit-reviews' });

    const header = this.el.createDiv({ cls: 'mgit-reviews__header' });
    // Not a live region: the text ages every minute, and a screen reader should not read it out each time.
    this.fetchedEl = header.createDiv({ cls: 'mgit-reviews__fetched' });
    this.fetchButton = new IconButton(header, {
      icon: 'arrow-down-up',
      label: text.fetch,
      hint: text.fetchHint,
      showLabel: true,
      onClick: () => {
        const id = this.host.store.selectedRepoId;
        if (id !== null) void this.host.sync.fetch(id);
      },
    });
    this.listsEl = this.el.createDiv({ cls: 'mgit-reviews__lists' });

    const { store, sync } = host;
    this.unsubscribe.push(
      store.on('branchesChanged', (id) => {
        if (id === store.selectedRepoId) void this.reload();
      }),
      store.on('statusChanged', (id) => {
        if (id !== store.selectedRepoId) return;
        this.renderHeader();
        // A remote that appeared, a first commit: what the tab can show changed.
        if (this.preconditionsKey() !== this.preconditions) void this.reload();
      }),
      store.on('selectionChanged', () => {
        void this.reload();
      }),
      sync.onActivityChange(() => {
        this.renderHeader();
      }),
    );
    this.renderHeader();
    void this.reload();
    // The age of the last fetch changes while nothing else does: draw it again every minute, but only when it can be seen.
    const stopTicking = host.every?.(FETCHED_REFRESH_MS, () => {
      if (this.el.isConnected && this.el.closest('[hidden]') === null) this.renderHeader();
    });
    if (stopTicking) this.unsubscribe.push(stopTicking);
  }

  destroy(): void {
    this.ticket += 1;
    for (const stop of this.unsubscribe.splice(0)) stop();
    this.el.remove();
  }

  // -- loading ---------------------------------------------------------------------------------

  private preconditionsKey(): string {
    const { store } = this.host;
    const id = store.selectedRepoId;
    const state = id === null ? undefined : store.getState(id);
    return JSON.stringify([id, state?.summary?.noCommits ?? null, state?.status?.branch.noCommits ?? null, state ? hasRemote(state, this.host.getRemoteName()) : null, state?.branches !== null && state?.branches !== undefined, state?.summaryError ?? null]);
  }

  /** Reads the list for the selected repository and draws it. Answers that arrive late (the user moved on) are dropped. */
  private async reload(): Promise<void> {
    const { store } = this.host;
    this.preconditions = this.preconditionsKey();
    const id = store.selectedRepoId;
    const state = id === null ? undefined : store.getState(id);
    const ticket = ++this.ticket;

    if (id === null || !state) {
      this.show({ kind: 'message', text: text.loading, busy: true });
      return;
    }
    if (state.summary?.noCommits === true || state.status?.branch.noCommits === true) {
      this.show({ kind: 'message', text: STRINGS.panels.noCommits });
      return;
    }
    if (hasRemote(state, this.host.getRemoteName()) === false) {
      this.show({ kind: 'message', text: text.noRemote, hint: text.noRemoteHint });
      return;
    }
    if (!state.branches) {
      this.show(state.summaryError ? { kind: 'message', text: text.readFailed, failed: true } : { kind: 'message', text: text.loading, busy: true });
      return;
    }

    let list: ReviewList;
    try {
      list = await this.host.reviews.list(id);
    } catch {
      if (ticket === this.ticket) this.show({ kind: 'message', text: text.readFailed, failed: true });
      return;
    }
    if (ticket !== this.ticket) return;

    if (list.status === 'noRemote') this.show({ kind: 'message', text: text.noRemote, hint: text.noRemoteHint });
    else if (list.status === 'noMain') this.show({ kind: 'message', text: text.noMain });
    else this.show({ kind: 'list', repoId: id, list });
  }

  private show(view: View): void {
    this.view = view;
    this.handlers.onCount(view.kind === 'list' ? countIncoming(view.list) : 0);
    this.renderHeader();
    this.render();
  }

  // -- drawing ---------------------------------------------------------------------------------

  /** "Last fetched 5 minutes ago" and the Fetch button: switched off without a remote and while a network action runs. */
  private renderHeader(): void {
    const { store, sync } = this.host;
    const id = store.selectedRepoId;
    const state = id === null ? undefined : store.getState(id);
    const fetched = state?.lastFetchedAt ?? null;
    this.fetchedEl.setText(fetched === null ? text.neverFetched : text.lastFetched(relativeTime(fetched / 1000)));
    this.fetchedEl.setAttr('title', fetched === null ? '' : absoluteTime(fetched / 1000));

    const noRemote = state !== undefined && hasRemote(state, this.host.getRemoteName()) === false;
    const running = id !== null && sync.activity(id) !== null;
    const disabled = id === null || noRemote || running;
    this.fetchButton.setDisabled(disabled, noRemote ? STRINGS.sync.noRemote : running ? STRINGS.sync.checking : undefined);
    this.fetchButton.setSpinning(running);
    this.el.toggleClass('mgit-reviews--no-remote', noRemote);
  }

  private render(): void {
    const { view } = this;
    // Redrawing loses the hover and the focus: skip it when nothing visible changed.
    const colours = view.kind === 'list' ? view.list.branches.map((branch) => this.host.colours.colourOfRemote(view.repoId, branch.ref)) : [];
    const signature = JSON.stringify([view, colours, [...this.collapsedGroups]]);
    if (signature === this.lastSignature) return;
    this.lastSignature = signature;

    const focused = this.captureFocus();
    this.listsEl.empty();
    this.listsEl.setAttr('aria-busy', view.kind === 'message' && view.busy === true ? 'true' : null);

    if (view.kind === 'message') {
      this.listsEl.createDiv({ cls: 'mgit-panel__empty', text: view.text, attr: { role: view.failed ? 'alert' : 'status' } });
      if (view.hint) this.listsEl.createDiv({ cls: 'mgit-panel__hint', text: view.hint });
    } else {
      this.renderLists(view.repoId, view.list);
    }
    this.restoreFocus(focused);
  }

  private renderLists(repoId: string, list: OkList): void {
    if (list.me.email === '') this.listsEl.createDiv({ cls: 'mgit-reviews__notice', text: text.identityMissing, attr: { role: 'note' } });

    const waiting = list.branches.filter((branch) => branch.status !== 'approved');
    const approved = list.branches.filter((branch) => branch.status === 'approved');
    this.renderGroup(repoId, list, {
      key: 'incoming',
      title: text.incoming,
      hint: text.incomingHint,
      empty: text.incomingEmpty,
      branches: waiting.filter((branch) => branch.direction === 'incoming'),
    });
    this.renderGroup(repoId, list, {
      key: 'outgoing',
      title: text.outgoing,
      hint: text.outgoingHint,
      empty: text.outgoingEmpty,
      branches: waiting.filter((branch) => branch.direction === 'outgoing'),
    });
    if (approved.length > 0) {
      this.renderGroup(repoId, list, { key: 'approved', title: text.approved, hint: text.approvedHint, empty: '', branches: approved });
    }
  }

  private renderGroup(repoId: string, list: OkList, group: { key: string; title: string; hint: string; empty: string; branches: ReviewBranch[] }): void {
    const section = new Collapsible(this.listsEl, {
      title: group.title,
      hint: group.hint,
      count: group.branches.length,
      expanded: !this.collapsedGroups.has(group.key),
      onToggle: (expanded) => {
        // The group already shows its new state: only remember it, for the next time the lists are drawn.
        if (expanded) this.collapsedGroups.delete(group.key);
        else this.collapsedGroups.add(group.key);
      },
    });
    section.toggleEl.setAttr('data-mgit-focus', `group:${group.key}`);
    if (group.branches.length === 0) {
      section.bodyEl.createDiv({ cls: 'mgit-collapsible__empty', text: group.empty });
      return;
    }

    const cards = section.bodyEl.createDiv({ cls: 'mgit-review-list', attr: { role: 'list', 'aria-label': group.title } });
    for (const branch of group.branches) {
      const key = reviewKey(repoId, branch);
      new ReviewCard(cards, this.host, {
        repoId,
        branch,
        main: list.main,
        remote: list.remote,
        colour: this.host.colours.colourOfRemote(repoId, branch.ref),
        expanded: this.expanded.has(key),
        cache: this.details,
        onToggle: (open) => {
          if (open) this.expanded.add(key);
          else this.expanded.delete(key);
        },
      });
    }
  }

  // -- keyboard focus --------------------------------------------------------------------------

  private captureFocus(): string | null {
    const active = this.listsEl.ownerDocument.activeElement;
    if (!active || !this.listsEl.contains(active)) return null;
    return active.getAttribute('data-mgit-focus');
  }

  private restoreFocus(key: string | null): void {
    if (key === null) return;
    Array.from(this.listsEl.querySelectorAll<HTMLElement>('[data-mgit-focus]'))
      .find((el) => el.getAttribute('data-mgit-focus') === key)
      ?.focus();
  }
}
