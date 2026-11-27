import { Menu } from 'obsidian';

import { TAB_IDS, type TabId } from '../../constants';
import { PopoverGroup } from '../../shared/PopoverGroup';
import { STRINGS } from '../strings';
import { AheadBehind } from './AheadBehind';
import { BranchChip } from './BranchChip';
import { BranchesPanel } from './BranchesPanel';
import { type ChangesLayout, ChangesPanel } from './ChangesPanel';
import { ConflictBanner, ConflictStrip } from './ConflictBanner';
import { RepoSelector } from './RepoSelector';
import { ReviewsPanel } from './ReviewsPanel';
import type { SidebarHost } from './SidebarHost';
import { renderStateView } from './StateView';
import { SyncButtons } from './SyncButtons';
import { TabBar } from './TabBar';

interface Part {
  destroy(): void;
}

/**
 * The content of the Multi Git view: the header (repository dropdown, branch chip, sync buttons),
 * the tab strip with its four panels (the History tab is still a placeholder), or a full-panel message when there is no repository to show.
 * It rebuilds itself when the list of repositories changes.
 */
export class Sidebar {
  private readonly root: HTMLElement;
  private readonly popovers = new PopoverGroup();
  private readonly unsubscribe: (() => void)[] = [];
  private parts: Part[] = [];
  private panels = new Map<TabId, HTMLElement>();
  private tabs: TabBar | null = null;
  private changesPanel: ChangesPanel | null = null;
  private strip: ConflictStrip | null = null;
  /** How the Changes tab lists its files. Kept here so a rebuild of the sidebar does not reset it. */
  private changesLayout: ChangesLayout = 'flat';
  private visibility: IntersectionObserver | null = null;

  constructor(
    container: HTMLElement,
    private readonly host: SidebarHost,
  ) {
    this.root = container.createDiv({ cls: 'mgit-root' });
    this.unsubscribe.push(
      this.host.store.on('reposChanged', () => {
        this.render();
      }),
      this.host.store.on('selectionChanged', (id) => {
        if (id !== null) void this.host.store.refreshSelected();
      }),
    );
    this.render();
    this.watchVisibility();
  }

  destroy(): void {
    this.visibility?.disconnect();
    this.visibility = null;
    for (const stop of this.unsubscribe.splice(0)) stop();
    this.clear();
    this.popovers.destroy();
    this.root.remove();
  }

  /** The tab panel elements, for the milestones that fill them. */
  panel(tab: TabId): HTMLElement | undefined {
    return this.panels.get(tab);
  }

  /** Shows the Changes tab and puts the cursor in the commit message field (the "Commit" command and "Commit first"). */
  focusCommitBox(): void {
    this.tabs?.select('changes', false);
    this.changesPanel?.focusCommitBox();
  }

  private clear(): void {
    for (const part of this.parts.splice(0).reverse()) part.destroy();
    this.popovers.closeOpen(false);
    this.panels = new Map();
    this.tabs = null;
    this.changesPanel = null;
    this.strip = null;
    this.root.empty();
  }

  private render(): void {
    this.clear();
    if (this.host.store.phase !== 'ready') {
      renderStateView(this.root, this.host);
      return;
    }

    const header = this.root.createDiv({ cls: 'mgit-header' });
    const selector = new RepoSelector(header, this.host.store, this.popovers, (repoId, branch) => this.host.colours.colourOf(repoId, branch));
    // The branch chip and the counters of commits that wait to be fetched or pushed share one row.
    const branchRow = header.createDiv({ cls: 'mgit-header__branch' });
    const branch = new BranchChip(branchRow, this.host, this.popovers);
    const counters = new AheadBehind(branchRow, this.host);
    const sync = new SyncButtons(header, this.host, {
      onRefresh: () => {
        void this.host.store.refreshSelected();
      },
      onMenu: (anchor) => {
        this.openMenu(anchor);
      },
    });

    const tabs = new TabBar(this.root, this.host.getActiveTab(), (tab) => {
      this.showPanel(tab);
      this.strip?.setTab(tab);
      this.host.setActiveTab(tab);
    });
    // While a merge waits, the other tabs carry a slim reminder; the banner itself lives in the Changes tab.
    const strip = new ConflictStrip(this.root, this.host, tabs.activeTab, () => {
      tabs.select('changes', true);
    });
    this.strip = strip;
    const panelArea = this.root.createDiv({ cls: 'mgit-panels' });
    for (const id of TAB_IDS) {
      const panel = panelArea.createDiv({
        cls: 'mgit-panel',
        attr: { role: 'tabpanel', id: tabs.ids[id].panel, 'aria-labelledby': tabs.ids[id].tab, tabindex: '0' },
      });
      this.panels.set(id, panel);
    }
    this.tabs = tabs;
    this.showPanel(tabs.activeTab);

    const changesPanel = this.panels.get('changes');
    const changes = changesPanel
      ? new ChangesPanel(changesPanel, this.host, {
          layout: this.changesLayout,
          onLayoutChange: (layout) => {
            this.changesLayout = layout;
          },
          onCount: (count) => {
            tabs.setBadge('changes', count);
          },
        })
      : null;
    changesPanel?.addClass('mgit-panel--fill');
    this.changesPanel = changes;

    // The banner takes the place of the Changes tab while a merge or a restore of parked changes waits for decisions.
    const banner = changesPanel
      ? new ConflictBanner(changesPanel, this.host, {
          onActiveChange: (active) => {
            if (changes) changes.el.hidden = active;
            // A merge that just stopped: bring it to the user's eyes.
            if (active) tabs.select('changes', false);
          },
        })
      : null;

    const branchesElement = this.panels.get('branches');
    const branches = branchesElement ? new BranchesPanel(branchesElement, this.host) : null;
    branchesElement?.addClass('mgit-panel--fill');

    // The Reviews tab keeps its badge up to date, also while another tab is in front.
    const reviewsElement = this.panels.get('reviews');
    const reviews = reviewsElement
      ? new ReviewsPanel(reviewsElement, this.host, {
          onCount: (count) => {
            tabs.setBadge('reviews', count);
          },
        })
      : null;
    reviewsElement?.addClass('mgit-panel--fill');

    this.parts.push(selector, branch, counters, sync, tabs, strip);
    if (banner) this.parts.push(banner);
    if (changes) this.parts.push(changes);
    if (branches) this.parts.push(branches);
    if (reviews) this.parts.push(reviews);
    this.parts.push(this.fillPlaceholders());
    void this.host.store.refreshSelected();
  }

  /**
   * The History tab has no content yet. It says what it will hold, or, in a repository
   * without commits, that the first commit comes first (functional plan 4.3).
   */
  private fillPlaceholders(): Part {
    const { store } = this.host;
    const targets = (['history'] as const).flatMap((id) => {
      const panel = this.panels.get(id);
      return panel ? [{ id, el: panel.createDiv({ cls: 'mgit-panel__empty' }) }] : [];
    });
    const update = (): void => {
      const id = store.selectedRepoId;
      const state = id === null ? undefined : store.getState(id);
      const noCommits = state?.summary?.noCommits === true;
      for (const target of targets) target.el.setText(noCommits ? STRINGS.panels.noCommits : STRINGS.panels[target.id]);
    };
    const stops = [store.on('statusChanged', update), store.on('selectionChanged', update)];
    update();
    return {
      destroy: () => {
        for (const stop of stops) stop();
      },
    };
  }

  /**
   * When the sidebar becomes visible again (it was collapsed, or another tab of the sidebar was in front),
   * check whether HEAD moved while it was away: a commit or branch switch in a terminal (technical plan 3.9).
   */
  private watchVisibility(): void {
    if (typeof IntersectionObserver === 'undefined') return;
    let wasVisible = false;
    this.visibility = new IntersectionObserver((entries) => {
      const visible = entries.some((entry) => entry.isIntersecting);
      if (visible && !wasVisible) void this.host.store.refreshAfterAbsence();
      wasVisible = visible;
    });
    this.visibility.observe(this.root);
  }

  private showPanel(tab: TabId): void {
    for (const [id, panel] of this.panels) panel.hidden = id !== tab;
  }

  private openMenu(anchor: HTMLElement): void {
    const repo = this.host.store.selectedRepo;
    const menu = new Menu();
    menu.addItem((item) =>
      item
        .setTitle(STRINGS.menu.rescan)
        .setIcon('refresh-cw')
        .onClick(() => {
          this.host.rescan();
        }),
    );
    menu.addItem((item) =>
      item
        .setTitle(STRINGS.menu.openFolder)
        .setIcon('folder-open')
        .setDisabled(repo === null)
        .onClick(() => {
          if (repo) this.host.openRepoFolder(repo);
        }),
    );
    menu.addSeparator();
    menu.addItem((item) =>
      item
        .setTitle(STRINGS.menu.settings)
        .setIcon('settings')
        .onClick(() => {
          this.host.openSettings();
        }),
    );
    const rect = anchor.getBoundingClientRect();
    menu.showAtPosition({ x: rect.left, y: rect.bottom });
  }
}
