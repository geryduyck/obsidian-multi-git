import { Menu, setIcon } from 'obsidian';

import { hasRemote, type LocalBranch, type RemoteBranch, type RepoState } from '../../core/repo/types';
import { Collapsible } from '../../shared/Collapsible';
import { createColourDot } from '../../shared/ColourDot';
import { IconButton } from '../../shared/IconButton';
import { absoluteTime, relativeTime } from '../../shared/relativeTime';
import { setMenuItemTooltip } from '../menuTooltip';
import { STRINGS } from '../strings';
import { describeUpstream, describeVersusMain, orderBranches } from './branchList';
import type { SidebarHost } from './SidebarHost';

/** What the Branches tab needs from the host. */
export type BranchesPanelHost = Pick<SidebarHost, 'store' | 'colours' | 'branchActions' | 'merge' | 'reviews' | 'getRemoteName'>;

const text = STRINGS.branches;

export interface BranchesPanelHandlers {
  /** Shows the branch map in the History tab. Without it the toolbar has no map button. */
  onShowMap?: () => void;
}

/**
 * The Branches tab (functional plan 7.1): the local branches with colour, ahead and behind compared with main
 * and with the shared copy, parked changes and the date of the last commit; main pinned on top. A click on a
 * row switches to the branch; the row menu has Switch, Merge into main, Request review, Rename, Change colour
 * and Delete. The remote branches sit in a collapsed group with "Check out".
 */
export class BranchesPanel {
  readonly el: HTMLElement;
  private readonly listsEl: HTMLElement;
  private readonly newButton: IconButton;
  private readonly unsubscribe: (() => void)[] = [];
  private readonly collapsedGroups = new Set<string>(['remote']);
  private lastSignature = '';

  constructor(
    parent: HTMLElement,
    private readonly host: BranchesPanelHost,
    private readonly handlers: BranchesPanelHandlers = {},
  ) {
    this.el = parent.createDiv({ cls: 'mgit-branches' });

    const toolbar = this.el.createDiv({ cls: 'mgit-branches__toolbar' });
    if (this.handlers.onShowMap) {
      const showMap = this.handlers.onShowMap;
      new IconButton(toolbar, { icon: 'git-graph', label: text.branchMap, hint: text.branchMapHint, showLabel: true, onClick: showMap });
    }
    this.newButton = new IconButton(toolbar, {
      icon: 'plus',
      label: text.newBranch,
      hint: text.newBranchHint,
      showLabel: true,
      onClick: () => {
        const id = this.host.store.selectedRepoId;
        if (id !== null) void this.host.branchActions.createBranch(id);
      },
    });
    this.listsEl = this.el.createDiv({ cls: 'mgit-branches__lists' });

    const { store } = host;
    const redraw = (id: string): void => {
      if (id === store.selectedRepoId) this.render();
    };
    this.unsubscribe.push(
      store.on('branchesChanged', redraw),
      store.on('statusChanged', redraw),
      store.on('selectionChanged', () => {
        this.render();
      }),
    );
    this.render();
  }

  destroy(): void {
    for (const stop of this.unsubscribe.splice(0)) stop();
    this.el.remove();
  }

  // -- drawing ---------------------------------------------------------------------------------

  private render(): void {
    const { store } = this.host;
    const id = store.selectedRepoId;
    const state = id === null ? undefined : store.getState(id);

    const noCommits = state?.summary?.noCommits === true || state?.status?.branch.noCommits === true;
    this.newButton.setDisabled(id === null || noCommits, noCommits ? text.newBranchNoCommits : undefined);

    // Redrawing loses the hover and the focus: skip it when nothing visible changed.
    const colours = state?.branches ? state.branches.local.map((branch) => this.host.colours.colourOf(id ?? '', branch.name)) : [];
    const signature = JSON.stringify([id, state?.branches, state?.defaultBranch, state?.parked, state?.summary?.noCommits, state?.remotes, state?.summaryError, colours, [...this.collapsedGroups]]);
    if (signature === this.lastSignature) return;
    this.lastSignature = signature;

    const focused = this.captureFocus();
    this.listsEl.empty();
    this.listsEl.setAttr('aria-busy', null);

    if (id === null || !state) {
      this.renderMessage(text.loading);
    } else if (noCommits) {
      this.renderMessage(STRINGS.panels.noCommits);
    } else if (!state.branches) {
      this.renderMessage(state.summaryError ? text.readFailed : text.loading, Boolean(state.summaryError));
      this.listsEl.setAttr('aria-busy', state.summaryError ? null : 'true');
    } else {
      this.renderLocal(id, state, state.branches.local);
      this.renderRemote(id, state, state.branches.remote, state.branches.local);
    }
    this.restoreFocus(focused);
  }

  /** A message in place of the lists. A failure is an alert, so a screen reader says it at once. */
  private renderMessage(message: string, failed = false): void {
    this.listsEl.createDiv({ cls: 'mgit-panel__empty', text: message, attr: { role: failed ? 'alert' : 'status' } });
  }

  private renderLocal(repoId: string, state: RepoState, branches: readonly LocalBranch[]): void {
    const group = new Collapsible(this.listsEl, {
      title: text.localHeading,
      hint: text.localHint,
      count: branches.length,
      expanded: !this.collapsedGroups.has('local'),
      onToggle: (expanded) => {
        this.rememberGroup('local', expanded);
      },
    });
    group.toggleEl.setAttr('data-mgit-focus', 'group:local');
    const list = group.bodyEl.createDiv({ cls: 'mgit-branch-list', attr: { role: 'list', 'aria-label': text.localHeading } });
    for (const branch of orderBranches(branches, state.defaultBranch)) this.renderRow(list, repoId, state, branch);
  }

  private renderRow(list: HTMLElement, repoId: string, state: RepoState, branch: LocalBranch): void {
    const isMain = branch.name === state.defaultBranch;
    const row = list.createDiv({
      cls: ['mgit-branch', branch.current ? 'mgit-branch--current' : ''].filter(Boolean),
      attr: { role: 'listitem', 'data-branch': branch.name },
    });

    const main = row.createEl('button', {
      cls: 'mgit-branch__main',
      attr: {
        type: 'button',
        'aria-label': branch.current ? `${branch.name} (${text.currentHint.toLowerCase()})` : text.switchHint(branch.name),
        title: isMain ? `${branch.name}: ${text.mainHint}` : branch.current ? text.currentHint : text.switchHint(branch.name),
        'data-mgit-focus': `branch:${branch.name}|switch`,
      },
    });
    createColourDot(main, this.host.colours.colourOf(repoId, branch.name));
    const body = main.createDiv({ cls: 'mgit-branch__body' });

    const top = body.createDiv({ cls: 'mgit-branch__top' });
    top.createSpan({ cls: 'mgit-branch__name', text: branch.name });
    if (branch.current) top.createSpan({ cls: 'mgit-branch__tag', text: text.current });
    if (state.parked.some((entry) => entry.branch === branch.name)) {
      const parked = top.createSpan({ cls: 'mgit-branch__parked', attr: { role: 'img', 'aria-label': text.parked, title: text.parkedHint } });
      setIcon(parked, 'archive');
    }

    const meta = body.createDiv({ cls: 'mgit-branch__meta' });
    const lines = [describeVersusMain(branch, state.defaultBranch), describeUpstream(branch)].filter((line): line is string => line !== null);
    for (const line of lines) meta.createDiv({ cls: 'mgit-branch__line', text: line });
    if (branch.date > 0) {
      meta.createDiv({ cls: 'mgit-branch__line mgit-branch__date', text: text.lastCommit(relativeTime(branch.date)), attr: { title: absoluteTime(branch.date) } });
    }

    main.addEventListener('click', () => {
      if (!branch.current) void this.host.branchActions.switchTo(repoId, branch.name);
    });

    const more = row.createEl('button', {
      cls: 'mgit-branch__more',
      attr: { type: 'button', 'aria-label': text.rowActions(branch.name), 'aria-haspopup': 'menu', title: text.rowActions(branch.name), 'data-mgit-focus': `branch:${branch.name}|more` },
    });
    setIcon(more.createSpan({ cls: 'mgit-icon-button__icon', attr: { 'aria-hidden': 'true' } }), 'more-horizontal');
    more.addEventListener('click', (event) => {
      event.stopPropagation();
      this.openMenu(repoId, state, branch, more);
    });
    row.addEventListener('contextmenu', (event) => {
      event.preventDefault();
      this.openMenu(repoId, state, branch, { x: event.clientX, y: event.clientY });
    });
    if (isMain) row.addClass('mgit-branch--main');
  }

  private openMenu(repoId: string, state: RepoState, branch: LocalBranch, at: HTMLElement | { x: number; y: number }): void {
    const actions = this.host.branchActions;
    const menu = new Menu();
    const isMain = branch.name === state.defaultBranch;
    const main = state.defaultBranch ?? 'main';
    const item = (title: string, icon: string, options: { disabled?: string; warning?: boolean; onClick?: () => void }): void => {
      menu.addItem((entry) => {
        entry.setTitle(title).setIcon(icon);
        if (options.warning) entry.setWarning(true);
        if (options.disabled !== undefined) {
          entry.setDisabled(true);
          setMenuItemTooltip(entry, options.disabled);
        } else {
          entry.onClick(() => {
            options.onClick?.();
          });
        }
      });
    };

    item(text.menu.switch, 'git-branch', {
      disabled: branch.current ? text.currentHint : undefined,
      onClick: () => {
        void actions.switchTo(repoId, branch.name);
      },
    });
    item(text.menu.merge(main), 'git-merge', {
      disabled: isMain ? text.menu.mergeMain(main) : undefined,
      onClick: () => {
        void this.host.merge.mergeIntoMain(repoId, branch.name);
      },
    });
    const noRemote = hasRemote(state, this.host.getRemoteName()) === false;
    item(text.menu.review, 'git-pull-request', {
      disabled: isMain ? text.menu.reviewMain(main) : noRemote ? text.menu.reviewNoRemote : undefined,
      onClick: () => {
        void this.host.reviews.requestReview(repoId, branch.name);
      },
    });
    menu.addSeparator();
    item(text.menu.rename, 'pencil', {
      disabled: isMain ? text.menu.renameMain : undefined,
      onClick: () => {
        void actions.renameBranch(repoId, branch.name);
      },
    });
    item(text.menu.colour, 'palette', {
      disabled: isMain ? text.menu.colourMain : undefined,
      onClick: () => {
        void actions.changeColour(repoId, branch.name);
      },
    });
    item(text.menu.delete, 'trash', {
      disabled: isMain ? text.menu.deleteMain : branch.current ? text.menu.deleteCurrent : undefined,
      warning: true,
      onClick: () => {
        void actions.deleteBranch(repoId, branch.name);
      },
    });

    if (at instanceof HTMLElement) {
      const rect = at.getBoundingClientRect();
      menu.showAtPosition({ x: rect.left, y: rect.bottom });
    } else {
      menu.showAtPosition(at);
    }
  }

  private renderRemote(repoId: string, state: RepoState, remote: readonly RemoteBranch[], local: readonly LocalBranch[]): void {
    const remoteName = this.host.getRemoteName();
    const known = hasRemote(state, remoteName);
    const visible = remote.filter((branch) => branch.remote === remoteName && branch.name !== state.defaultBranch);
    const group = new Collapsible(this.listsEl, {
      title: text.remoteHeading,
      hint: text.remoteHint,
      count: known === false ? null : visible.length,
      expanded: !this.collapsedGroups.has('remote'),
      onToggle: (expanded) => {
        this.rememberGroup('remote', expanded);
      },
    });
    group.toggleEl.setAttr('data-mgit-focus', 'group:remote');

    if (known === false) {
      group.bodyEl.createDiv({ cls: 'mgit-collapsible__empty', text: text.noRemote });
      return;
    }
    if (visible.length === 0) {
      group.bodyEl.createDiv({ cls: 'mgit-collapsible__empty', text: text.remoteEmpty });
      return;
    }

    const names = new Set(local.map((branch) => branch.name));
    const list = group.bodyEl.createDiv({ cls: 'mgit-branch-list', attr: { role: 'list', 'aria-label': text.remoteHeading } });
    for (const branch of [...visible].sort((a, b) => b.date - a.date || a.name.localeCompare(b.name))) {
      const row = list.createDiv({ cls: 'mgit-branch mgit-branch--remote', attr: { role: 'listitem', 'data-remote-branch': `${branch.remote}/${branch.name}` } });
      const body = row.createDiv({ cls: 'mgit-branch__main mgit-branch__main--static' });
      createColourDot(body, this.host.colours.colourOfRemote(repoId, `${branch.remote}/${branch.name}`));
      const inner = body.createDiv({ cls: 'mgit-branch__body' });
      const top = inner.createDiv({ cls: 'mgit-branch__top' });
      top.createSpan({ cls: 'mgit-branch__name', text: branch.name });
      if (branch.date > 0) {
        inner.createDiv({ cls: 'mgit-branch__meta' }).createDiv({
          cls: 'mgit-branch__line mgit-branch__date',
          text: text.lastCommit(relativeTime(branch.date)),
          attr: { title: absoluteTime(branch.date) },
        });
      }
      const button = row.createEl('button', {
        cls: 'mgit-branch__check-out',
        text: text.checkOut,
        attr: { type: 'button', title: names.has(branch.name) ? text.switchHint(branch.name) : text.checkOutHint(branch.name), 'data-mgit-focus': `remote:${branch.name}|checkout` },
      });
      button.addEventListener('click', () => {
        void this.host.branchActions.checkoutRemote(repoId, branch);
      });
    }
  }

  private rememberGroup(key: string, expanded: boolean): void {
    // The group already shows its new state: only remember it, for the next time the lists are drawn.
    if (expanded) this.collapsedGroups.delete(key);
    else this.collapsedGroups.add(key);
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
