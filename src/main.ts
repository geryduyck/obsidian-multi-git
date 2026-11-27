import { Plugin } from 'obsidian';

import { COMMAND_ID, ICON_SIDEBAR, VIEW_TYPE_SIDEBAR } from './constants';
import { SettingsTab } from './settings/SettingsTab';
import { MultiGitView } from './ui/sidebar/MultiGitView';
import { STRINGS } from './ui/strings';

/** Entry point. Wiring only: register the view, the ribbon icon, the command and the settings tab. */
export default class MultiGitPlugin extends Plugin {
  override onload(): void {
    this.registerView(VIEW_TYPE_SIDEBAR, (leaf) => new MultiGitView(leaf));

    this.addRibbonIcon(ICON_SIDEBAR, STRINGS.commands.open, () => {
      void this.activateView();
    });

    this.addCommand({
      id: COMMAND_ID.open,
      name: STRINGS.commands.open,
      callback: () => {
        void this.activateView();
      },
    });

    this.addSettingTab(new SettingsTab(this.app, this));
  }

  /** Shows the sidebar: reuses an existing leaf when there is one, otherwise opens a new one on the right. */
  async activateView(): Promise<void> {
    const { workspace } = this.app;

    let leaf = workspace.getLeavesOfType(VIEW_TYPE_SIDEBAR)[0] ?? null;
    if (!leaf) {
      leaf = workspace.getRightLeaf(false);
      if (!leaf) return;
      await leaf.setViewState({ type: VIEW_TYPE_SIDEBAR, active: true });
    }

    await workspace.revealLeaf(leaf);
  }
}
