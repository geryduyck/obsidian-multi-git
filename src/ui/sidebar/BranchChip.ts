import type { RepoStore } from '../../core/repo/RepoStore';
import { ToolbarChip } from '../../shared/ToolbarChip';
import { STRINGS } from '../strings';

/**
 * Shows the branch of the selected repository. For now it only displays it: the branch switcher
 * popover (search, recent branches, "New branch...") arrives with the Branches milestone.
 */
export class BranchChip {
  private readonly chip: ToolbarChip;
  private readonly unsubscribe: (() => void)[] = [];

  constructor(
    parent: HTMLElement,
    private readonly store: RepoStore,
  ) {
    this.chip = new ToolbarChip(parent, { ariaLabel: STRINGS.header.branchChipLabel, cls: 'mgit-chip--wide mgit-chip--static' });
    this.chip.el.setAttr('aria-disabled', 'true');
    this.chip.el.setAttr('title', STRINGS.header.branchChipHint);
    this.chip.el.addEventListener('click', (event) => {
      event.preventDefault();
    });

    this.unsubscribe.push(
      this.store.on('statusChanged', (id) => {
        if (id === this.store.selectedRepoId) this.refresh();
      }),
      this.store.on('selectionChanged', () => {
        this.refresh();
      }),
    );
    this.refresh();
  }

  get el(): HTMLElement {
    return this.chip.el;
  }

  destroy(): void {
    for (const stop of this.unsubscribe.splice(0)) stop();
    this.chip.el.remove();
  }

  private refresh(): void {
    const id = this.store.selectedRepoId;
    const summary = id === null ? null : (this.store.getState(id)?.summary ?? null);
    let label: string = STRINGS.header.noBranchInfo;
    if (summary?.noCommits) label = STRINGS.header.noCommits;
    else if (summary?.detached) label = summary.detachedAt ? STRINGS.header.detachedAt(summary.detachedAt) : STRINGS.header.detached;
    else if (summary?.branch) label = summary.branch;
    this.chip.setContent({ label });
  }
}
