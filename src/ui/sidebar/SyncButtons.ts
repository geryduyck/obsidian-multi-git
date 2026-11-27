import { IconButton } from '../../shared/IconButton';
import { STRINGS } from '../strings';

export interface SyncButtonsHandlers {
  onRefresh: () => void;
  onMenu: (anchor: HTMLElement) => void;
}

/**
 * The row under the branch chip: Fetch, Pull and Push on the left (switched off until the sync
 * milestone), refresh and the overflow menu on the right (functional plan 5).
 */
export class SyncButtons {
  readonly el: HTMLElement;
  readonly fetch: IconButton;
  readonly pull: IconButton;
  readonly push: IconButton;
  readonly refresh: IconButton;
  readonly more: IconButton;

  constructor(parent: HTMLElement, handlers: SyncButtonsHandlers) {
    this.el = parent.createDiv({ cls: 'mgit-sync' });

    const group = this.el.createDiv({ cls: 'mgit-sync__group', attr: { role: 'group', 'aria-label': STRINGS.sync.groupLabel } });
    this.fetch = new IconButton(group, { icon: 'arrow-down-up', label: STRINGS.sync.fetch, hint: STRINGS.sync.fetchHint, showLabel: true });
    this.pull = new IconButton(group, { icon: 'download', label: STRINGS.sync.pull, hint: STRINGS.sync.pullHint, showLabel: true });
    this.push = new IconButton(group, { icon: 'upload', label: STRINGS.sync.push, hint: STRINGS.sync.pushHint, showLabel: true });
    for (const button of [this.fetch, this.pull, this.push]) button.setDisabled(true, STRINGS.sync.unavailable);

    this.el.createDiv({ cls: 'mgit-sync__spacer' });
    this.refresh = new IconButton(this.el, {
      icon: 'refresh-cw',
      label: STRINGS.sync.refresh,
      onClick: handlers.onRefresh,
    });
    this.more = new IconButton(this.el, {
      icon: 'more-horizontal',
      label: STRINGS.sync.more,
      onClick: () => {
        handlers.onMenu(this.more.el);
      },
    });
  }

  destroy(): void {
    this.el.remove();
  }
}
