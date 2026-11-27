import { setIcon } from 'obsidian';

import { relativeTime } from '../../shared/relativeTime';
import { STRINGS } from '../strings';
import type { SidebarHost } from './SidebarHost';

/** What the counters need from the host. */
export type AheadBehindHost = Pick<SidebarHost, 'store'>;

/**
 * The counters next to the branch chip (functional plan 5): a down arrow with the number of commits that wait on the
 * shared copy, an up arrow with the number of commits that wait to be pushed. They refer to the upstream of the
 * current branch as of the last fetch, so they are hidden when the branch has none. The tooltip says so in words:
 * "2 incoming, 1 outgoing since last fetch (fetched 10 minutes ago)".
 */
export class AheadBehind {
  readonly el: HTMLElement;
  private readonly incomingEl: HTMLElement;
  private readonly incomingCount: HTMLElement;
  private readonly outgoingEl: HTMLElement;
  private readonly outgoingCount: HTMLElement;
  private readonly unsubscribe: (() => void)[] = [];
  private incoming = 0;
  private outgoing = 0;

  constructor(
    parent: HTMLElement,
    private readonly host: AheadBehindHost,
    private readonly now: () => number = () => Date.now(),
  ) {
    this.el = parent.createDiv({ cls: 'mgit-counters mgit-hidden', attr: { role: 'img' } });
    this.incomingEl = this.el.createSpan({ cls: 'mgit-counters__item mgit-counters__item--incoming' });
    setIcon(this.incomingEl.createSpan({ cls: 'mgit-counters__icon', attr: { 'aria-hidden': 'true' } }), 'arrow-down');
    this.incomingCount = this.incomingEl.createSpan({ cls: 'mgit-counters__count' });
    this.outgoingEl = this.el.createSpan({ cls: 'mgit-counters__item mgit-counters__item--outgoing' });
    setIcon(this.outgoingEl.createSpan({ cls: 'mgit-counters__icon', attr: { 'aria-hidden': 'true' } }), 'arrow-up');
    this.outgoingCount = this.outgoingEl.createSpan({ cls: 'mgit-counters__count' });

    // "fetched 10 minutes ago" ages while the pointer rests: it is worked out again when the tooltip is about to show.
    this.el.addEventListener('mouseenter', () => {
      this.applyTooltip();
    });

    const { store } = this.host;
    const update = (repoId: string): void => {
      if (repoId === store.selectedRepoId) this.update();
    };
    this.unsubscribe.push(store.on('statusChanged', update), store.on('selectionChanged', () => {
      this.update();
    }));
    this.update();
  }

  destroy(): void {
    for (const stop of this.unsubscribe.splice(0)) stop();
    this.el.remove();
  }

  /** The tooltip text for the numbers shown now. */
  get tooltip(): string {
    const id = this.host.store.selectedRepoId;
    const fetchedAt = id === null ? null : (this.host.store.getState(id)?.lastFetchedAt ?? null);
    const ago = fetchedAt === null ? null : relativeTime(fetchedAt / 1000, this.now());
    return STRINGS.sync.counters.tooltip(this.incoming, this.outgoing, ago);
  }

  update(): void {
    const id = this.host.store.selectedRepoId;
    const branch = id === null ? undefined : this.host.store.getState(id)?.status?.branch;
    // Without an upstream (or when it is gone) git has no numbers to give.
    const show = branch !== undefined && branch.upstream !== null && branch.ahead !== null && branch.behind !== null;
    this.el.toggleClass('mgit-hidden', !show);
    if (!show) return;

    this.incoming = branch.behind ?? 0;
    this.outgoing = branch.ahead ?? 0;
    this.incomingCount.setText(String(this.incoming));
    this.outgoingCount.setText(String(this.outgoing));
    this.incomingEl.toggleClass('mgit-counters__item--zero', this.incoming === 0);
    this.outgoingEl.toggleClass('mgit-counters__item--zero', this.outgoing === 0);
    this.applyTooltip();
  }

  private applyTooltip(): void {
    const tooltip = this.tooltip;
    this.el.setAttr('title', tooltip);
    this.el.setAttr('aria-label', tooltip);
  }
}
