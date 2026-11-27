import { type App, FuzzySuggestModal } from 'obsidian';

import { STRINGS } from '../strings';

export interface BranchChoice {
  name: string;
  current: boolean;
}

/** The "Switch branch" command: type a few letters of a branch name and press Enter. */
export class BranchSwitcherModal extends FuzzySuggestModal<BranchChoice> {
  constructor(
    app: App,
    private readonly choices: readonly BranchChoice[],
    private readonly onChoose: (name: string) => void,
  ) {
    super(app);
    this.setPlaceholder(STRINGS.branchSwitcher.placeholder);
  }

  getItems(): BranchChoice[] {
    return [...this.choices];
  }

  getItemText(item: BranchChoice): string {
    return item.current ? `${item.name} (${STRINGS.branchSwitcher.current})` : item.name;
  }

  onChooseItem(item: BranchChoice): void {
    if (!item.current) this.onChoose(item.name);
  }
}
