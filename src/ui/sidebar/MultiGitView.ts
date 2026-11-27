import { ItemView, type WorkspaceLeaf } from 'obsidian';

import { ICON_SIDEBAR, VIEW_TYPE_SIDEBAR } from '../../constants';
import { STRINGS } from '../strings';
import { Sidebar } from './Sidebar';
import type { SidebarHost } from './SidebarHost';

/** The Multi Git sidebar view. All of its content is built by `Sidebar`. */
export class MultiGitView extends ItemView {
  private sidebar: Sidebar | null = null;

  constructor(
    leaf: WorkspaceLeaf,
    private readonly host: SidebarHost,
  ) {
    super(leaf);
  }

  getViewType(): string {
    return VIEW_TYPE_SIDEBAR;
  }

  getDisplayText(): string {
    return STRINGS.view.title;
  }

  override getIcon(): string {
    return ICON_SIDEBAR;
  }

  override onOpen(): Promise<void> {
    this.contentEl.empty();
    this.contentEl.addClass('mgit-view');
    this.sidebar = new Sidebar(this.contentEl, this.host);
    return Promise.resolve();
  }

  /** Shows the Changes tab and puts the cursor in the commit message field. */
  focusCommitBox(): void {
    this.sidebar?.focusCommitBox();
  }

  override onClose(): Promise<void> {
    this.sidebar?.destroy();
    this.sidebar = null;
    return Promise.resolve();
  }
}
