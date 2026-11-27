import { setIcon } from 'obsidian';

import { TAB_IDS, type TabId } from '../../constants';
import { Badge } from '../../shared/Badge';
import { navigateIndex } from '../../shared/listNavigation';
import { STRINGS } from '../strings';

const TAB_ICONS: Record<TabId, string> = {
  changes: 'git-commit-horizontal',
  branches: 'git-branch',
  history: 'history',
  reviews: 'git-pull-request',
};

let barSequence = 0;

/**
 * The tab strip (technical plan 4.2): icon, label and a count badge per tab. The label hides below
 * 300 px of container width (a container query in the stylesheet). Left and Right move between tabs,
 * Home and End jump to the first and last; the active tab is the only one in the tab order.
 */
export class TabBar {
  readonly el: HTMLElement;
  private readonly tabs = new Map<TabId, HTMLButtonElement>();
  private readonly badges = new Map<TabId, Badge>();
  private active: TabId;

  /** Element ids that connect each tab to its panel, for `aria-controls` and `aria-labelledby`. */
  readonly ids: Record<TabId, { tab: string; panel: string }>;

  constructor(
    parent: HTMLElement,
    initial: TabId,
    private readonly onSelect: (tab: TabId) => void,
  ) {
    const prefix = `mgit-tabs-${++barSequence}`;
    this.ids = Object.fromEntries(TAB_IDS.map((tab) => [tab, { tab: `${prefix}-tab-${tab}`, panel: `${prefix}-panel-${tab}` }])) as Record<
      TabId,
      { tab: string; panel: string }
    >;
    this.active = initial;
    this.el = parent.createDiv({ cls: 'mgit-tabs', attr: { role: 'tablist', 'aria-label': STRINGS.tabs.listLabel } });

    for (const id of TAB_IDS) {
      const tab = this.el.createEl('button', {
        cls: 'mgit-tab',
        attr: { type: 'button', role: 'tab', id: this.ids[id].tab, 'aria-controls': this.ids[id].panel, title: STRINGS.tabs[id] },
      });
      setIcon(tab.createSpan({ cls: 'mgit-tab__icon', attr: { 'aria-hidden': 'true' } }), TAB_ICONS[id]);
      tab.createSpan({ cls: 'mgit-tab__label', text: STRINGS.tabs[id] });
      this.badges.set(id, new Badge(tab));
      this.tabs.set(id, tab);
      tab.addEventListener('click', () => {
        this.select(id, false);
      });
      tab.addEventListener('keydown', (event) => {
        this.onKeyDown(event, id);
      });
    }
    this.applyActive();
  }

  get activeTab(): TabId {
    return this.active;
  }

  /** Activates a tab. `focus` moves the keyboard focus to it (used by the arrow keys). */
  select(tab: TabId, focus: boolean): void {
    if (tab !== this.active) {
      this.active = tab;
      this.applyActive();
      this.onSelect(tab);
    }
    if (focus) this.tabs.get(tab)?.focus();
  }

  /** Shows a count on a tab. Null or 0 hides it. */
  setBadge(tab: TabId, count: number | null): void {
    this.badges.get(tab)?.set(count);
  }

  destroy(): void {
    this.el.remove();
  }

  private applyActive(): void {
    for (const [id, tab] of this.tabs) {
      const selected = id === this.active;
      tab.setAttr('aria-selected', String(selected));
      tab.setAttr('tabindex', selected ? '0' : '-1');
      tab.toggleClass('mgit-tab--active', selected);
    }
  }

  private onKeyDown(event: KeyboardEvent, from: TabId): void {
    const next = navigateIndex(event.key, TAB_IDS.indexOf(from), TAB_IDS.length, 'horizontal');
    if (next === null) return;
    event.preventDefault();
    const target = TAB_IDS[next];
    if (target) this.select(target, true);
  }
}
