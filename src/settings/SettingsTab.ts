import { PluginSettingTab, type SettingDefinitionItem } from 'obsidian';

import { STRINGS } from '../ui/strings';

/** Settings tab of the plugin. Only a placeholder row for now: the real settings arrive with repository discovery. */
export class SettingsTab extends PluginSettingTab {
  override getSettingDefinitions(): SettingDefinitionItem[] {
    return [
      {
        name: STRINGS.settings.placeholderName,
        desc: STRINGS.settings.placeholderDesc,
      },
    ];
  }
}
