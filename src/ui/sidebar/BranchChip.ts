import { setIcon } from 'obsidian';

import { isOnDefaultBranch } from '../../core/repo/status';
import { hasRemote, type LocalBranch, type RepoState } from '../../core/repo/types';
import { createColourDot } from '../../shared/ColourDot';
import { navigateIndex } from '../../shared/listNavigation';
import { Popover } from '../../shared/Popover';
import type { PopoverGroup } from '../../shared/PopoverGroup';
import { ToolbarChip } from '../../shared/ToolbarChip';
import { STRINGS } from '../strings';
import { orderBranches } from './branchList';
import type { SidebarHost } from './SidebarHost';

/** What the chip needs from the host. */
export type BranchChipHost = Pick<SidebarHost, 'store' | 'colours' | 'branchActions' | 'merge' | 'reviews' | 'getRemoteName'>;

/** How many recent branches the popover lists. */
const RECENT_LIMIT = 5;

let chipSequence = 0;

/**
 * The branch of the selected repository, as a chip with the branch colour. It opens a popover (functional plan
 * 5, technical plan 4.2) with a search field, the recent branches, all branches, and the actions "New branch...",
 * "Merge into main" and "Request review" (both for the branch you are on).
 * A click on a branch switches to it. Keyboard: Down from the chip or the search field goes into the list;
 * Up, Down, Home and End move; Enter picks; Escape closes; typing in the list goes to the search field.
 */
export class BranchChip {
  readonly el: HTMLElement;
  private readonly chip: ToolbarChip;
  private readonly popover: Popover;
  private readonly filterEl: HTMLInputElement;
  private readonly listEl: HTMLElement;
  private readonly actionsEl: HTMLElement;
  private readonly unsubscribe: (() => void)[] = [];
  private query = '';

  constructor(
    parent: HTMLElement,
    private readonly host: BranchChipHost,
    group: PopoverGroup,
  ) {
    const id = `mgit-branch-list-${++chipSequence}`;
    this.el = parent.createDiv({ cls: 'mgit-selector' });
    this.chip = new ToolbarChip(this.el, {
      ariaLabel: STRINGS.header.branchChipLabel,
      cls: 'mgit-chip--wide',
      popup: { kind: 'dialog', controls: id },
    });

    this.popover = new Popover({
      anchor: this.el,
      trigger: this.chip.el,
      label: STRINGS.branches.chip.listLabel,
      role: 'dialog',
      group,
      onOpen: () => {
        this.query = '';
        this.filterEl.value = '';
        this.renderOptions();
        // Switches made in a terminal show up when the user looks.
        void this.host.store.refreshIfHeadChanged();
      },
    });
    this.popover.el.setAttr('id', id);

    this.filterEl = this.popover.el.createEl('input', {
      cls: 'mgit-popover__filter',
      attr: {
        type: 'text',
        placeholder: STRINGS.branches.chip.searchPlaceholder,
        'aria-label': STRINGS.branches.chip.searchLabel,
        autocomplete: 'off',
      },
    });
    this.listEl = this.popover.el.createDiv({ cls: 'mgit-list', attr: { role: 'listbox', 'aria-label': STRINGS.branches.chip.listLabel } });
    this.actionsEl = this.popover.el.createDiv({ cls: 'mgit-popover__actions', attr: { role: 'group' } });

    this.chip.el.addEventListener('click', () => {
      this.popover.toggle();
      if (this.popover.isOpen) this.filterEl.focus();
    });
    this.chip.el.addEventListener('keydown', this.onChipKeyDown);
    this.popover.el.addEventListener('keydown', this.onPopoverKeyDown);
    this.filterEl.addEventListener('input', () => {
      this.query = this.filterEl.value;
      this.renderOptions();
    });

    const { store } = this.host;
    const refreshIfSelected = (repoId: string): void => {
      if (repoId !== store.selectedRepoId) return;
      this.refreshChip();
      if (this.popover.isOpen) this.renderOptions();
    };
    this.unsubscribe.push(
      store.on('statusChanged', refreshIfSelected),
      store.on('branchesChanged', refreshIfSelected),
      store.on('selectionChanged', () => {
        this.refreshChip();
        if (this.popover.isOpen) this.renderOptions();
      }),
    );
    this.refreshChip();
  }

  get isOpen(): boolean {
    return this.popover.isOpen;
  }

  destroy(): void {
    for (const stop of this.unsubscribe.splice(0)) stop();
    this.popover.destroy();
    this.el.remove();
  }

  // -- content ---------------------------------------------------------------------------------

  private state(): RepoState | undefined {
    const id = this.host.store.selectedRepoId;
    return id === null ? undefined : this.host.store.getState(id);
  }

  private refreshChip(): void {
    const id = this.host.store.selectedRepoId;
    const summary = this.state()?.summary ?? null;
    let label: string = STRINGS.header.noBranchInfo;
    if (summary?.noCommits) label = STRINGS.header.noCommits;
    else if (summary?.detached) label = summary.detachedAt ? STRINGS.header.detachedAt(summary.detachedAt) : STRINGS.header.detached;
    else if (summary?.branch) label = summary.branch;
    const colour = id !== null && summary?.branch ? this.host.colours.colourOf(id, summary.branch) : null;
    this.chip.setContent({ label, colour });
    // Without a commit there is nothing to choose from.
    this.chip.setDisabled(id === null || summary?.noCommits === true);
  }

  /** Rebuilds the list and the actions. Keeps the focus on the same entry when it is inside the popover. */
  private renderOptions(): void {
    const repoId = this.host.store.selectedRepoId;
    const state = this.state();
    const focusedKey = this.navElements().find((el) => el === el.ownerDocument.activeElement)?.dataset.nav ?? null;
    this.listEl.empty();
    this.actionsEl.empty();
    if (repoId === null || !state) return;

    const summary = state.summary;
    const branches = state.branches?.local ?? [];
    const main = state.defaultBranch;
    const query = this.query.trim().toLowerCase();

    if (summary?.detached && summary.detachedAt) {
      this.listEl.createDiv({ cls: 'mgit-list__note', text: STRINGS.branches.chip.detachedNote(summary.detachedAt) });
    }

    if (query !== '') {
      const matches = orderBranches(branches, main).filter((branch) => branch.name.toLowerCase().includes(query));
      if (matches.length === 0) this.listEl.createDiv({ cls: 'mgit-list__empty', text: STRINGS.branches.chip.noMatches });
      for (const branch of matches) this.renderOption(repoId, state, branch);
    } else {
      const names = new Set(branches.map((branch) => branch.name));
      const recent = (state.branches?.recent ?? [])
        .filter((name) => names.has(name) && name !== summary?.branch)
        .slice(0, RECENT_LIMIT)
        .map((name) => branches.find((branch) => branch.name === name))
        .filter((branch): branch is LocalBranch => branch !== undefined);
      if (recent.length > 0) {
        this.listEl.createDiv({ cls: 'mgit-list__heading', text: STRINGS.branches.chip.recent });
        for (const branch of recent) this.renderOption(repoId, state, branch, 'recent');
        this.listEl.createDiv({ cls: 'mgit-list__heading', text: STRINGS.branches.chip.all });
      }
      for (const branch of orderBranches(branches, main)) this.renderOption(repoId, state, branch);
    }

    this.renderActions(repoId, state);
    if (focusedKey !== null) this.navElements().find((el) => el.dataset.nav === focusedKey)?.focus();
  }

  private renderOption(repoId: string, state: RepoState, branch: LocalBranch, group = 'all'): void {
    const option = this.listEl.createEl('button', {
      cls: ['mgit-option', branch.current ? 'mgit-option--selected' : ''].filter(Boolean),
      attr: {
        type: 'button',
        role: 'option',
        'aria-selected': String(branch.current),
        tabindex: '-1',
        'data-nav': `branch:${group}:${branch.name}`,
        'data-branch': branch.name,
      },
    });
    createColourDot(option, this.host.colours.colourOf(repoId, branch.name));
    option.createSpan({ cls: 'mgit-option__name', text: branch.name });
    if (isOnDefaultBranch(state, branch.name)) option.createSpan({ cls: 'mgit-option__path', text: STRINGS.branches.mainHint });
    if (state.parked.some((entry) => entry.branch === branch.name)) {
      const parked = option.createSpan({ cls: 'mgit-option__icon', attr: { role: 'img', 'aria-label': STRINGS.branches.parked, title: STRINGS.branches.parkedHint } });
      setIcon(parked, 'archive');
    }
    if (branch.current) setIcon(option.createSpan({ cls: 'mgit-option__check', attr: { 'aria-label': STRINGS.branches.current } }), 'check');
    option.addEventListener('click', () => {
      this.popover.close(true);
      if (!branch.current) void this.host.branchActions.switchTo(repoId, branch.name);
    });
  }

  private renderActions(repoId: string, state: RepoState): void {
    const text = STRINGS.branches;
    const main = state.defaultBranch ?? 'main';
    const noCommits = state.summary?.noCommits === true;

    const add = (key: string, icon: string, label: string, options: { disabled?: string; onClick?: () => void }): void => {
      const button = this.actionsEl.createEl('button', {
        cls: 'mgit-option mgit-option--action',
        attr: { type: 'button', tabindex: '-1', 'data-nav': `action:${key}` },
      });
      setIcon(button.createSpan({ cls: 'mgit-option__icon', attr: { 'aria-hidden': 'true' } }), icon);
      button.createSpan({ cls: 'mgit-option__name', text: label });
      if (options.disabled !== undefined) {
        button.setAttr('aria-disabled', 'true');
        button.addClass('mgit-option--disabled');
        button.setAttr('title', options.disabled);
      } else {
        button.setAttr('title', label);
      }
      button.addEventListener('click', () => {
        if (options.disabled !== undefined) return;
        this.popover.close(true);
        options.onClick?.();
      });
    };

    add('new', 'plus', text.chip.newBranch, {
      disabled: noCommits ? text.newBranchNoCommits : undefined,
      onClick: () => {
        void this.host.branchActions.createBranch(repoId);
      },
    });
    // The chip stands for the branch you are on: that is the branch this entry merges.
    const current = state.summary?.branch ?? null;
    const mergeDisabled = current === null ? text.menu.mergeDetached : current === state.defaultBranch ? text.menu.mergeMain(main) : undefined;
    add('merge', 'git-merge', text.menu.merge(main), {
      disabled: mergeDisabled,
      onClick: () => {
        if (current !== null) void this.host.merge.mergeIntoMain(repoId, current);
      },
    });
    const reviewDisabled =
      current === null
        ? text.menu.reviewDetached
        : current === state.defaultBranch
          ? text.menu.reviewMain(main)
          : hasRemote(state, this.host.getRemoteName()) === false
            ? text.menu.reviewNoRemote
            : undefined;
    add('review', 'git-pull-request', text.menu.review, {
      disabled: reviewDisabled,
      onClick: () => {
        if (current !== null) void this.host.reviews.requestReview(repoId, current);
      },
    });
  }

  // -- keyboard --------------------------------------------------------------------------------

  /** Everything the arrow keys visit: the branches, then the actions. */
  private navElements(): HTMLElement[] {
    return Array.from(this.popover.el.querySelectorAll<HTMLElement>('[data-nav]'));
  }

  private readonly onChipKeyDown = (event: KeyboardEvent): void => {
    if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
    if (this.chip.el.disabled) return;
    event.preventDefault();
    if (!this.popover.isOpen) this.popover.show();
    this.filterEl.focus();
  };

  private readonly onPopoverKeyDown = (event: KeyboardEvent): void => {
    const items = this.navElements();
    const target = event.target as HTMLElement | null;

    if (target === this.filterEl) {
      if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
        event.preventDefault();
        (event.key === 'ArrowUp' ? items.at(-1) : items[0])?.focus();
      } else if (event.key === 'Enter') {
        event.preventDefault();
        this.listEl.querySelector<HTMLElement>('[role="option"]')?.click();
      }
      return;
    }

    const current = target ? items.indexOf(target) : -1;
    if (current < 0) return;

    const next = navigateIndex(event.key, current, items.length);
    if (next !== null) {
      event.preventDefault();
      items[next]?.focus();
    } else if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      items[current]?.click();
    } else if (event.key === 'Tab') {
      this.popover.close(true);
    } else if (event.key.length === 1 && !event.ctrlKey && !event.metaKey && !event.altKey) {
      this.filterEl.focus();
    }
  };
}
