import { ItemView } from 'obsidian';

import { ICON_SIDEBAR, VIEW_TYPE_SIDEBAR } from '../../constants';
import { STRINGS } from '../strings';

/** The Multi Git sidebar. Empty shell for now: later milestones add the repository selector, tabs and panels. */
export class MultiGitView extends ItemView {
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
    const root = this.contentEl.createDiv({ cls: 'mgit-root' });
    root.createDiv({ cls: 'mgit-placeholder', text: STRINGS.view.placeholder });
    return Promise.resolve();
  }
}
