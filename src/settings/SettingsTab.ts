import { type App, type Plugin, PluginSettingTab, type Setting, type SettingDefinitionItem } from 'obsidian';

import type { GitCheck, GitEnvironment } from '../core/git/GitEnvironment';
import { STRINGS } from '../ui/strings';
import type { DataStore } from './DataStore';
import {
  formatDefaultBranchLines,
  MAX_HISTORY_PAGE_SIZE,
  MAX_SCAN_DEPTH,
  MIN_HISTORY_PAGE_SIZE,
  MIN_SCAN_DEPTH,
  parseDefaultBranchLines,
  type PluginSettings,
} from './types';

/** What the settings tab needs from the plugin. */
export interface SettingsTabHost {
  readonly data: DataStore;
  readonly environment: GitEnvironment;
}

/**
 * The settings tab, built from declarative definitions (decision #6). Values are read from and
 * written to the DataStore, so a change is saved after a short pause and the plugin reacts to it
 * (a rescan after the mode, the exclusions, the depth or the git path changed).
 */
export class SettingsTab extends PluginSettingTab {
  constructor(
    app: App,
    plugin: Plugin,
    private readonly host: SettingsTabHost,
  ) {
    super(app, plugin);
  }

  override getSettingDefinitions(): SettingDefinitionItem[] {
    const text = STRINGS.settings;
    const settings = (): Readonly<PluginSettings> => this.host.data.settings;

    return [
      {
        type: 'group',
        heading: text.groupRepositories,
        items: [
          {
            name: text.mode.name,
            desc: text.mode.desc,
            control: {
              type: 'dropdown',
              key: 'mode',
              defaultValue: 'multi',
              options: { multi: text.mode.multi, single: text.mode.single },
            },
          },
          {
            name: text.singlePath.name,
            desc: text.singlePath.desc,
            visible: () => settings().mode === 'single',
            control: { type: 'folder', key: 'singleRepoPath', placeholder: text.singlePath.placeholder, includeRoot: true },
          },
          {
            name: text.excluded.name,
            desc: text.excluded.desc,
            control: { type: 'textarea', key: 'excludedFolders', placeholder: text.excluded.placeholder, rows: 4 },
          },
          {
            name: text.depth.name,
            desc: text.depth.desc,
            control: {
              type: 'number',
              key: 'maxScanDepth',
              defaultValue: 4,
              min: MIN_SCAN_DEPTH,
              max: MAX_SCAN_DEPTH,
              step: 1,
              validate: (value: number) =>
                Number.isInteger(value) && value >= MIN_SCAN_DEPTH && value <= MAX_SCAN_DEPTH ? undefined : text.depth.invalid,
            },
          },
        ],
      },
      {
        type: 'group',
        heading: text.groupGit,
        items: [
          {
            name: text.gitPath.name,
            desc: text.gitPath.desc,
            render: (setting) => {
              this.renderGitPath(setting);
            },
          },
          {
            name: text.remote.name,
            desc: text.remote.desc,
            control: { type: 'text', key: 'remoteName', defaultValue: 'origin', placeholder: text.remote.placeholder },
          },
        ],
      },
      {
        type: 'group',
        heading: text.groupBranches,
        items: [
          {
            name: text.palette.name,
            desc: text.palette.desc,
            control: { type: 'textarea', key: 'palette', placeholder: text.palette.placeholder, rows: 5 },
          },
          {
            name: text.defaultBranches.name,
            desc: text.defaultBranches.desc,
            control: { type: 'textarea', key: 'defaultBranches', placeholder: text.defaultBranches.placeholder, rows: 3 },
          },
        ],
      },
      {
        type: 'group',
        heading: text.groupChanges,
        items: [
          {
            name: text.confirmDiscard.name,
            desc: text.confirmDiscard.desc,
            control: { type: 'toggle', key: 'confirmDiscard', defaultValue: true },
          },
          {
            name: text.askStageAll.name,
            desc: text.askStageAll.desc,
            control: { type: 'toggle', key: 'askStageAllOnCommit', defaultValue: true },
          },
        ],
      },
      {
        type: 'group',
        heading: text.groupHistory,
        items: [
          {
            name: text.historyPageSize.name,
            desc: text.historyPageSize.desc,
            control: {
              type: 'number',
              key: 'historyPageSize',
              defaultValue: 200,
              min: MIN_HISTORY_PAGE_SIZE,
              max: MAX_HISTORY_PAGE_SIZE,
              step: 10,
              validate: (value: number) =>
                Number.isInteger(value) && value >= MIN_HISTORY_PAGE_SIZE && value <= MAX_HISTORY_PAGE_SIZE ? undefined : text.historyPageSize.invalid,
            },
          },
        ],
      },
    ];
  }

  override getControlValue(key: string): unknown {
    const settings = this.host.data.settings;
    switch (key) {
      case 'mode':
        return settings.mode;
      case 'singleRepoPath':
        return settings.singleRepoPath;
      case 'excludedFolders':
        return settings.excludedFolders.join('\n');
      case 'maxScanDepth':
        return settings.maxScanDepth;
      case 'gitBinaryPath':
        return settings.gitBinaryPath;
      case 'remoteName':
        return settings.remoteName;
      case 'palette':
        return settings.palette.join('\n');
      case 'defaultBranches':
        return formatDefaultBranchLines(this.host.data.data.repos);
      case 'confirmDiscard':
        return settings.confirmDiscard;
      case 'askStageAllOnCommit':
        return settings.askStageAllOnCommit;
      case 'historyPageSize':
        return settings.historyPageSize;
      default:
        return undefined;
    }
  }

  override setControlValue(key: string, value: unknown): void {
    const data = this.host.data;
    switch (key) {
      case 'mode':
        if (value === 'single' || value === 'multi') data.updateSettings({ mode: value });
        // The folder row only shows in single mode.
        this.refreshDomState();
        break;
      case 'singleRepoPath':
        if (typeof value === 'string') data.updateSettings({ singleRepoPath: value });
        break;
      case 'excludedFolders':
        if (typeof value === 'string') data.updateSettings({ excludedFolders: value.split(/\r?\n/) });
        break;
      case 'maxScanDepth':
        if (typeof value === 'number' && Number.isFinite(value)) data.updateSettings({ maxScanDepth: value });
        break;
      case 'remoteName':
        if (typeof value === 'string') data.updateSettings({ remoteName: value });
        break;
      case 'palette':
        if (typeof value === 'string') data.updateSettings({ palette: value.split(/\r?\n/) });
        break;
      case 'defaultBranches':
        if (typeof value === 'string') data.setDefaultBranchOverrides(parseDefaultBranchLines(value));
        break;
      case 'confirmDiscard':
        if (typeof value === 'boolean') data.updateSettings({ confirmDiscard: value });
        break;
      case 'askStageAllOnCommit':
        if (typeof value === 'boolean') data.updateSettings({ askStageAllOnCommit: value });
        break;
      case 'historyPageSize':
        if (typeof value === 'number' && Number.isFinite(value)) data.updateSettings({ historyPageSize: value });
        break;
      default:
        break;
    }
  }

  /** The git row: a path field, a "Test" button and a line that says what was found. */
  private renderGitPath(setting: Setting): void {
    const text = STRINGS.settings.gitPath;
    const status = setting.descEl.createDiv({ cls: 'mgit-setting-status' });
    const show = (check: GitCheck): void => {
      status.toggleClass('mgit-setting-status--error', !check.ok);
      if (check.ok && check.path && check.version) status.setText(text.detected(check.path, check.version));
      else status.setText(check.path === null ? text.notFound : text.failed(check.error ?? ''));
    };

    let current = this.host.data.settings.gitBinaryPath;
    setting.addText((field) => {
      field
        .setPlaceholder(text.placeholder)
        .setValue(current)
        .onChange((value) => {
          current = value;
          this.host.data.updateSettings({ gitBinaryPath: value });
        });
    });
    setting.addButton((button) => {
      button.setButtonText(text.test).onClick(() => {
        button.setDisabled(true);
        status.setText(text.checking);
        void this.host.environment.check(current).then((check) => {
          show(check);
          button.setDisabled(false);
        });
      });
    });

    const known = this.host.environment.current;
    if (known) {
      show(known);
    } else {
      status.setText(text.checking);
      void this.host.environment.check().then(show);
    }
  }
}
