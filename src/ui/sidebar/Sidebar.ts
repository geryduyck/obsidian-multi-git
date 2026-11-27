import { Menu } from 'obsidian';

import { TAB_IDS, type TabId } from '../../constants';
import { PopoverGroup } from '../../shared/PopoverGroup';
import { STRINGS } from '../strings';
import { BranchChip } from './BranchChip';
import { type ChangesLayout, ChangesPanel } from './ChangesPanel';
import { RepoSelector } from './RepoSelector';
import type { SidebarHost } from './SidebarHost';
import { renderStateView } from './StateView';
import { SyncButtons } from './SyncButtons';
import { TabBar } from './TabBar';

interface Part {
  destroy(): void;
}

/**
 * The content of the Multi Git view: the header (repository dropdown, branch chip, sync buttons),
 * the tab strip with its four panels, or a full-panel message when there is no repository to show.
 * It rebuilds itself when the list of repositories changes.
 */
export class Sidebar {
  private readonly root: HTMLElement;
  private readonly popovers = new PopoverGroup();
  private readonly unsubscribe: (() => void)[] = [];
  private parts: Part[] = [];
  private panels = new Map<TabId, HTMLElement>();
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

  private clear(): void {
    for (const part of this.parts.splice(0).reverse()) part.destroy();
    this.popovers.closeOpen(false);
    this.panels = new Map();
    this.root.empty();
  }

  private render(): void {
    this.clear();
    if (this.host.store.phase !== 'ready') {
      renderStateView(this.root, this.host);
      return;
    }

    const header = this.root.createDiv({ cls: 'mgit-header' });
    const selector = new RepoSelector(header, this.host.store, this.popovers);
    const branch = new BranchChip(header, this.host.store);
    const sync = new SyncButtons(header, {
      onRefresh: () => {
        void this.host.store.refreshSelected();
      },
      onMenu: (anchor) => {
        this.openMenu(anchor);
      },
    });

    const tabs = new TabBar(this.root, this.host.getActiveTab(), (tab) => {
      this.showPanel(tab);
      this.host.setActiveTab(tab);
    });
    const panelArea = this.root.createDiv({ cls: 'mgit-panels' });
    for (const id of TAB_IDS) {
      const panel = panelArea.createDiv({
        cls: 'mgit-panel',
        attr: { role: 'tabpanel', id: tabs.ids[id].panel, 'aria-labelledby': tabs.ids[id].tab, tabindex: '0' },
      });
      if (id !== 'changes') panel.createDiv({ cls: 'mgit-panel__empty', text: STRINGS.panels[id] });
      this.panels.set(id, panel);
    }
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

    this.parts.push(selector, branch, sync, tabs);
    if (changes) this.parts.push(changes);
    void this.host.store.refreshSelected();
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
      if (visible && !wasVisible) void this.host.store.refreshIfHeadChanged();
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
