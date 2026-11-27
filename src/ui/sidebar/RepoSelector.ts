import { setIcon } from 'obsidian';

import type { RepoStore } from '../../core/repo/RepoStore';
import type { RepoInfo, RepoSummary } from '../../core/repo/types';
import { createColourDot } from '../../shared/ColourDot';
import { navigateIndex } from '../../shared/listNavigation';
import { Popover } from '../../shared/Popover';
import type { PopoverGroup } from '../../shared/PopoverGroup';
import { ToolbarChip } from '../../shared/ToolbarChip';
import { STRINGS } from '../strings';

/** The filter field appears above this many repositories (functional plan 4.4). */
export const FILTER_THRESHOLD = 7;

let selectorSequence = 0;

/**
 * The repository dropdown at the top of the sidebar: a full-width chip that opens a popover with
 * one entry per repository (functional plan 4.4, technical plan 4.2). Each entry shows the colour
 * dot, the name, the path, the current branch and a dot when there are uncommitted changes.
 *
 * Keyboard: Arrow Up/Down, Home and End move through the entries, Enter or Space picks one,
 * Escape closes. With more than seven repositories a filter field comes first; typing filters.
 */
export class RepoSelector {
  readonly el: HTMLElement;
  private readonly chip: ToolbarChip;
  private readonly popover: Popover;
  private readonly listEl: HTMLElement;
  private readonly filterEl: HTMLInputElement | null;
  private readonly unsubscribe: (() => void)[] = [];
  private query = '';

  constructor(
    parent: HTMLElement,
    private readonly store: RepoStore,
    group: PopoverGroup,
    /** The colour of a branch of a repository. Without it every dot shows main's neutral colour. */
    private readonly colourOf: (repoId: string, branch: string | null) => string | null = () => null,
  ) {
    const id = `mgit-repo-list-${++selectorSequence}`;
    this.el = parent.createDiv({ cls: 'mgit-selector' });
    this.chip = new ToolbarChip(this.el, {
      ariaLabel: STRINGS.header.repoSelectorLabel,
      cls: 'mgit-chip--wide',
      popup: { kind: 'listbox', controls: id },
    });

    this.popover = new Popover({
      anchor: this.el,
      trigger: this.chip.el,
      label: STRINGS.header.listLabel,
      group,
      onOpen: () => {
        this.query = '';
        if (this.filterEl) this.filterEl.value = '';
        this.renderOptions();
        // The dropdown shows a light summary per repository: read them now, show them when they arrive.
        void this.store.loadSummaries();
      },
    });

    this.filterEl =
      this.store.repos.length > FILTER_THRESHOLD
        ? this.popover.el.createEl('input', {
            cls: 'mgit-popover__filter',
            attr: { type: 'text', placeholder: STRINGS.header.filterPlaceholder, 'aria-label': STRINGS.header.filterLabel, autocomplete: 'off' },
          })
        : null;
    this.listEl = this.popover.el.createDiv({ cls: 'mgit-list', attr: { id, role: 'listbox', 'aria-label': STRINGS.header.listLabel } });

    this.chip.el.addEventListener('click', () => {
      this.popover.toggle();
      if (this.popover.isOpen) this.focusInitial();
    });
    this.chip.el.addEventListener('keydown', this.onChipKeyDown);
    this.popover.el.addEventListener('keydown', this.onPopoverKeyDown);
    this.filterEl?.addEventListener('input', () => {
      this.query = this.filterEl?.value ?? '';
      this.renderOptions();
    });

    this.unsubscribe.push(
      this.store.on('selectionChanged', () => {
        this.refreshChip();
        if (this.popover.isOpen) this.renderOptions();
      }),
      this.store.on('statusChanged', () => {
        if (this.popover.isOpen) this.renderOptions();
      }),
      this.store.on('branchesChanged', () => {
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

  private refreshChip(): void {
    const repo = this.store.selectedRepo;
    this.chip.setContent({
      label: repo?.name ?? STRINGS.header.repoPlaceholder,
      detail: repo ? this.pathText(repo) : undefined,
    });
    this.chip.setDisabled(this.store.repos.length === 0);
  }

  private pathText(repo: RepoInfo): string {
    return repo.vaultPath === '' ? STRINGS.header.vaultRoot : repo.vaultPath;
  }

  private visibleRepos(): RepoInfo[] {
    const query = this.query.trim().toLowerCase();
    if (query === '') return [...this.store.repos];
    return this.store.repos.filter((repo) => repo.name.toLowerCase().includes(query) || repo.vaultPath.toLowerCase().includes(query));
  }

  /** Rebuilds the entries. Keeps focus on the same repository when the focus is inside the list. */
  private renderOptions(): void {
    const focusedId = this.optionElements().find((option) => option === option.ownerDocument.activeElement)?.dataset.repoId ?? null;
    const selectedId = this.store.selectedRepoId;
    this.listEl.empty();

    const repos = this.visibleRepos();
    if (repos.length === 0) {
      this.listEl.createDiv({ cls: 'mgit-list__empty', text: STRINGS.header.noMatches });
      return;
    }

    for (const repo of repos) {
      const summary = this.store.getState(repo.id)?.summary ?? null;
      const selected = repo.id === selectedId;
      const option = this.listEl.createEl('button', {
        cls: ['mgit-option', selected ? 'mgit-option--selected' : ''].filter(Boolean),
        attr: { type: 'button', role: 'option', 'aria-selected': String(selected), tabindex: '-1', 'data-repo-id': repo.id },
      });
      createColourDot(option, this.colourOf(repo.id, summary?.branch ?? null));

      const main = option.createDiv({ cls: 'mgit-option__main' });
      const top = main.createDiv({ cls: 'mgit-option__top' });
      top.createSpan({ cls: 'mgit-option__name', text: repo.name });
      top.createSpan({ cls: 'mgit-option__path', text: this.pathText(repo) });

      const meta = main.createDiv({ cls: 'mgit-option__meta' });
      setIcon(meta.createSpan({ cls: 'mgit-option__meta-icon', attr: { 'aria-hidden': 'true' } }), 'git-branch');
      meta.createSpan({ cls: 'mgit-option__branch', text: this.branchText(summary) });
      if (summary?.dirty) {
        meta.createSpan({
          cls: 'mgit-dirty',
          attr: { role: 'img', 'aria-label': STRINGS.header.hasChanges, title: STRINGS.header.hasChanges },
        });
      }

      if (selected) {
        setIcon(option.createSpan({ cls: 'mgit-option__check', attr: { 'aria-label': STRINGS.header.selected } }), 'check');
      }
      option.addEventListener('click', () => {
        this.choose(repo.id);
      });
    }

    if (focusedId !== null) this.optionElements().find((option) => option.dataset.repoId === focusedId)?.focus();
  }

  private branchText(summary: RepoSummary | null): string {
    if (!summary) return '';
    if (summary.noCommits) return STRINGS.header.noCommits;
    if (summary.detached) return summary.detachedAt ? STRINGS.header.detachedAt(summary.detachedAt) : STRINGS.header.detached;
    return summary.branch ?? '';
  }

  private optionElements(): HTMLElement[] {
    return Array.from(this.listEl.querySelectorAll<HTMLElement>('[role="option"]'));
  }

  // -- actions ---------------------------------------------------------------------------------

  private choose(id: string): void {
    this.store.select(id);
    this.popover.close(true);
  }

  /** Puts the focus where typing or arrow keys are expected when the popover opens. */
  private focusInitial(): void {
    if (this.filterEl) {
      this.filterEl.focus();
      return;
    }
    this.focusOption(this.selectedIndex());
  }

  /** The selected entry when it is visible, otherwise the first one. */
  private selectedIndex(): number {
    const options = this.optionElements();
    const selected = options.findIndex((option) => option.getAttribute('aria-selected') === 'true');
    return selected >= 0 ? selected : 0;
  }

  private focusOption(index: number): void {
    const options = this.optionElements();
    (options[index] ?? this.popover.el).focus();
  }

  // -- keyboard --------------------------------------------------------------------------------

  private readonly onChipKeyDown = (event: KeyboardEvent): void => {
    if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
    event.preventDefault();
    if (!this.popover.isOpen) this.popover.show();
    if (this.filterEl) this.filterEl.focus();
    else this.focusOption(event.key === 'ArrowUp' ? this.optionElements().length - 1 : this.selectedIndex());
  };

  private readonly onPopoverKeyDown = (event: KeyboardEvent): void => {
    const options = this.optionElements();
    const target = event.target as HTMLElement | null;

    if (target === this.filterEl) {
      if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
        event.preventDefault();
        this.focusOption(event.key === 'ArrowUp' ? options.length - 1 : this.selectedIndex());
      } else if (event.key === 'Enter') {
        event.preventDefault();
        const first = options[0]?.dataset.repoId;
        if (first) this.choose(first);
      }
      return;
    }

    const current = target ? options.indexOf(target) : -1;
    if (current < 0) return;

    const next = navigateIndex(event.key, current, options.length);
    if (next !== null) {
      event.preventDefault();
      options[next]?.focus();
      return;
    }

    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      const id = options[current]?.dataset.repoId;
      if (id) this.choose(id);
    } else if (event.key === 'Tab') {
      // Let focus move on to the next control; the popover has no reason to stay open.
      this.popover.close(true);
    } else if (this.filterEl && event.key.length === 1 && !event.ctrlKey && !event.metaKey && !event.altKey) {
      // Typing from the list goes to the filter.
      this.filterEl.focus();
    }
  };
}
