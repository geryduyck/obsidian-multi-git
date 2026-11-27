import { hasRemote, type RepoState } from '../../core/repo/types';
import type { SyncAction,SyncActivity } from '../../core/services/SyncService';
import { IconButton } from '../../shared/IconButton';
import { STRINGS } from '../strings';
import type { SidebarHost } from './SidebarHost';

/** What the sync row needs from the host. */
export type SyncButtonsHost = Pick<SidebarHost, 'store' | 'sync' | 'getRemoteName'>;

export interface SyncButtonsHandlers {
  onRefresh: () => void;
  onMenu: (anchor: HTMLElement) => void;
}

const text = STRINGS.sync;

const ACTIONS: readonly SyncAction[] = ['fetch', 'pull', 'push'];

/** The look of each button when nothing runs. */
const LOOK: Record<SyncAction, { icon: string; label: string; hint: string }> = {
  fetch: { icon: 'arrow-down-up', label: text.fetch, hint: text.fetchHint },
  pull: { icon: 'download', label: text.pull, hint: text.pullHint },
  push: { icon: 'upload', label: text.push, hint: text.pushHint },
};

/**
 * The row under the branch chip (functional plan 5 and 8): Fetch, Pull and Push on the left, refresh and the overflow
 * menu on the right. A button is switched off, with the reason as its tooltip, when the repository has no remote, when
 * another operation runs, or when the action cannot work (a detached HEAD, a merge waiting). The button of the action
 * that runs shows a spinner. When git has shown no progress for 60 seconds the same button turns into "Cancel".
 */
export class SyncButtons {
  readonly el: HTMLElement;
  readonly fetch: IconButton;
  readonly pull: IconButton;
  readonly push: IconButton;
  readonly refresh: IconButton;
  readonly more: IconButton;
  private readonly unsubscribe: (() => void)[] = [];

  constructor(
    parent: HTMLElement,
    private readonly host: SyncButtonsHost,
    handlers: SyncButtonsHandlers,
  ) {
    this.el = parent.createDiv({ cls: 'mgit-sync' });

    const group = this.el.createDiv({ cls: 'mgit-sync__group', attr: { role: 'group', 'aria-label': text.groupLabel } });
    const create = (action: SyncAction): IconButton =>
      new IconButton(group, {
        ...LOOK[action],
        showLabel: true,
        onClick: () => {
          this.press(action);
        },
      });
    this.fetch = create('fetch');
    this.pull = create('pull');
    this.push = create('push');

    this.el.createDiv({ cls: 'mgit-sync__spacer' });
    this.refresh = new IconButton(this.el, {
      icon: 'refresh-cw',
      label: text.refresh,
      onClick: handlers.onRefresh,
    });
    this.more = new IconButton(this.el, {
      icon: 'more-horizontal',
      label: text.more,
      onClick: () => {
        handlers.onMenu(this.more.el);
      },
    });

    const { store, sync } = this.host;
    const update = (): void => {
      this.update();
    };
    this.unsubscribe.push(
      store.on('statusChanged', update),
      store.on('branchesChanged', update),
      store.on('busyChanged', update),
      store.on('mergeStateChanged', update),
      store.on('selectionChanged', update),
      sync.onActivityChange(update),
    );
    this.update();
  }

  destroy(): void {
    for (const stop of this.unsubscribe.splice(0)) stop();
    this.el.remove();
  }

  /** Draws the three buttons for the selected repository. */
  update(): void {
    const { store, sync } = this.host;
    const id = store.selectedRepoId;
    const state = id === null ? undefined : store.getState(id);
    const activity = id === null ? null : sync.activity(id);
    for (const action of ACTIONS) this.draw(action, state, activity);
  }

  private button(action: SyncAction): IconButton {
    return action === 'fetch' ? this.fetch : action === 'pull' ? this.pull : this.push;
  }

  private draw(action: SyncAction, state: RepoState | undefined, activity: SyncActivity | null): void {
    const button = this.button(action);
    if (activity?.action === action) {
      if (activity.stalled) {
        // No progress for a while: the same button offers to stop waiting.
        button.setContent({ icon: 'x', label: text.cancel, hint: text.cancelHint });
        button.setSpinning(false);
        button.setDisabled(false);
      } else {
        button.setContent({ icon: 'loader', label: LOOK[action].label, hint: text.running[action] });
        button.setSpinning(true);
        button.setDisabled(true, text.running[action]);
      }
      return;
    }

    button.setContent(LOOK[action]);
    button.setSpinning(false);
    const reason = this.unavailableReason(action, state);
    button.setDisabled(reason !== null, reason ?? undefined);
  }

  /** Why the button cannot be used right now, in words for the tooltip. Null when it can. */
  private unavailableReason(action: SyncAction, state: RepoState | undefined): string | null {
    if (!state) return text.checking;
    const remote = hasRemote(state, this.host.getRemoteName());
    if (remote === null) return text.checking;
    if (!remote) return text.noRemote;
    if (state.busyLabel !== null) return text.busyWith(state.busyLabel);

    const status = state.status;
    if (action !== 'fetch' && status?.branch.detached) return text.detached;
    if (action === 'push' && status?.branch.noCommits) return text.noCommits;
    if (action === 'pull' && (state.parkedRestore !== null || state.mergeState?.squash !== undefined || (status && (status.mergeInProgress || status.conflicted.length > 0)))) return text.mergePending;
    return null;
  }

  private press(action: SyncAction): void {
    const { store, sync } = this.host;
    const id = store.selectedRepoId;
    if (id === null) return;
    const activity = sync.activity(id);
    if (activity?.action === action) {
      // The button only accepts a click while stalled, and then the click means "stop waiting".
      if (activity.stalled) sync.cancel(id);
      return;
    }
    void sync[action](id);
  }
}
