import { FileSystemAdapter, Notice, Plugin } from 'obsidian';

import { COMMAND_ID, ICON_SIDEBAR, VIEW_TYPE_DIFF, VIEW_TYPE_SIDEBAR } from './constants';
import { discoverRepos,type DiscoveryResult } from './core/discovery/RepoDiscovery';
import { GitEnvironment } from './core/git/GitEnvironment';
import { GitRunner } from './core/git/GitRunner';
import { RepoStore } from './core/repo/RepoStore';
import { ChangesService } from './core/services/ChangesService';
import { DiffService } from './core/services/DiffService';
import { openInFileManager } from './core/system/openFolder';
import { DataStore, type SettingKey } from './settings/DataStore';
import { SettingsTab } from './settings/SettingsTab';
import { Debouncer } from './shared/scheduler';
import { EditorFlush } from './ui/integration/EditorFlush';
import { openDiff, openRepoFile } from './ui/integration/openers';
import { registerRefreshTriggers } from './ui/integration/refreshTriggers';
import { ConfirmModal } from './ui/modals/ConfirmModal';
import { MultiGitView } from './ui/sidebar/MultiGitView';
import type { SidebarHost } from './ui/sidebar/SidebarHost';
import { STRINGS } from './ui/strings';
import { DiffView } from './ui/views/DiffView';

/** Settings that decide which repositories exist: changing one of them scans the vault again. */
const SCAN_SETTINGS: readonly SettingKey[] = ['mode', 'singleRepoPath', 'excludedFolders', 'maxScanDepth', 'gitBinaryPath'];

/** Typing in a settings field changes the value on every key: wait for a pause before scanning. */
const RESCAN_DELAY_MS = 500;

/** The part of Obsidian's settings window that this plugin uses to open its own tab. */
interface SettingModal {
  open(): void;
  openTabById(id: string): unknown;
}

/** Entry point. Wiring only: it connects the data store, the git environment, the repository store, the view and the commands. */
export default class MultiGitPlugin extends Plugin {
  private dataStore!: DataStore;
  private gitEnvironment!: GitEnvironment;
  private repoStore!: RepoStore;
  private changes!: ChangesService;
  private diffService!: DiffService;

  /** Resolves when the scan that starts with the workspace has finished. Handy for tests. */
  initialScan: Promise<void> = Promise.resolve();

  override async onload(): Promise<void> {
    this.dataStore = new DataStore(
      { load: () => this.loadData() as Promise<unknown>, save: (data) => this.saveData(data) },
      {
        onSaveError: () => {
          new Notice(STRINGS.notices.saveFailed);
        },
      },
    );
    await this.dataStore.load();
    this.register(() => {
      void this.dataStore.flush();
    });

    this.gitEnvironment = this.createEnvironment();
    this.gitEnvironment.configure({ binaryPath: this.dataStore.settings.gitBinaryPath });

    this.repoStore = new RepoStore({
      checkGit: () => this.gitEnvironment.check(),
      discover: () => this.discover(),
      createRunner: (repo) => new GitRunner(repo.absPath, () => this.gitEnvironment.runnerConfig()),
      getInitialSelectedId: () => this.dataStore.data.lastSelectedRepoId,
    });
    this.register(() => {
      this.repoStore.destroy();
    });
    this.repoStore.on('selectionChanged', (id) => {
      this.dataStore.setLastSelectedRepoId(id);
    });
    this.repoStore.on('repoDisappeared', ({ id, name, fallbackId }) => {
      const fallback = this.repoStore.getRepo(fallbackId)?.name ?? fallbackId;
      new Notice(STRINGS.notices.repoDisappeared(name || id, fallback));
    });

    // Open notes are saved before git changes the files, so git sees what the user sees.
    const editorFlush = new EditorFlush(this.app);
    this.changes = new ChangesService({
      store: this.repoStore,
      labels: STRINGS.changes.busy,
      beforeWorkingTreeChange: (repo) => editorFlush.saveOpenFilesIn(repo),
    });
    this.diffService = new DiffService(this.repoStore);

    this.watchSettings();

    this.registerView(VIEW_TYPE_SIDEBAR, (leaf) => new MultiGitView(leaf, this.createHost()));
    this.registerView(VIEW_TYPE_DIFF, (leaf) => new DiffView(leaf, { store: this.repoStore, diff: this.diffService }));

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
    this.addCommand({
      id: COMMAND_ID.rescan,
      name: STRINGS.commands.rescan,
      callback: () => {
        void this.rescan(true);
      },
    });

    this.addSettingTab(new SettingsTab(this.app, this, { data: this.dataStore, environment: this.gitEnvironment }));

    // The first scan waits until Obsidian has finished starting, so the plugin never slows down start-up.
    this.app.workspace.onLayoutReady(() => {
      this.initialScan = this.rescan(false);
      // Registered now, not earlier: while Obsidian starts it reports every existing file as "created".
      registerRefreshTriggers(this, this.repoStore);
    });
  }

  /** How git is found. Tests replace it with an environment that does not touch the machine. */
  protected createEnvironment(): GitEnvironment {
    return new GitEnvironment();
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

  /** Looks for repositories again. `manual` (menu and command) also tells the user what was found. */
  async rescan(manual: boolean): Promise<void> {
    await this.repoStore.rescan();
    if (!manual) return;
    if (this.repoStore.phase === 'ready') new Notice(STRINGS.notices.rescanFound(this.repoStore.repos.length));
    else if (this.repoStore.phase === 'noRepos') new Notice(STRINGS.notices.rescanNone);
  }

  // -- wiring ----------------------------------------------------------------------------------

  private watchSettings(): void {
    const rescanSoon = new Debouncer(() => {
      void this.rescan(false);
    }, RESCAN_DELAY_MS);
    this.register(() => {
      rescanSoon.cancelPending();
    });

    const stop = this.dataStore.on('settingsChanged', (keys) => {
      if (keys.includes('gitBinaryPath')) this.gitEnvironment.configure({ binaryPath: this.dataStore.settings.gitBinaryPath });
      if (keys.some((key) => SCAN_SETTINGS.includes(key))) rescanSoon.trigger();
    });
    this.register(stop);
  }

  private createHost(): SidebarHost {
    return {
      store: this.repoStore,
      getActiveTab: () => this.dataStore.data.lastActiveTab,
      setActiveTab: (tab) => {
        this.dataStore.setLastActiveTab(tab);
      },
      getScanSettings: () => ({ maxDepth: this.dataStore.settings.maxScanDepth }),
      rescan: () => {
        void this.rescan(true);
      },
      openSettings: () => {
        this.openSettings();
      },
      openRepoFolder: (repo) => {
        openInFileManager(repo.absPath).catch(() => {
          new Notice(STRINGS.notices.openFolderFailed);
        });
      },
      switchToSingleMode: () => {
        this.dataStore.updateSettings({ mode: 'single', singleRepoPath: '' });
      },
      changes: this.changes,
      getChangesSettings: () => {
        const { confirmDiscard, askStageAllOnCommit } = this.dataStore.settings;
        return { confirmDiscard, askStageAllOnCommit };
      },
      setAskStageAllOnCommit: (ask) => {
        this.dataStore.updateSettings({ askStageAllOnCommit: ask });
      },
      confirm: (options) => new ConfirmModal(this.app, options).prompt(),
      notify: (message) => {
        new Notice(message);
      },
      openDiff: (request) => {
        void openDiff(this.app, request);
      },
      openFile: (repo, repoPath) => {
        void openRepoFile(this.app, repo, repoPath);
      },
      // Creating a branch arrives with the branch features: until then the commit box switches its button off.
      createBranch: null,
    };
  }

  private openSettings(): void {
    const modal = (this.app as unknown as { setting?: SettingModal }).setting;
    modal?.open();
    modal?.openTabById(this.manifest.id);
  }

  private discover(): Promise<DiscoveryResult> {
    const adapter = this.app.vault.adapter;
    if (!(adapter instanceof FileSystemAdapter)) return Promise.reject(new Error('The vault is not stored in a folder on this computer.'));

    const settings = this.dataStore.settings;
    return discoverRepos({
      basePath: adapter.getBasePath(),
      mode: settings.mode,
      singleRepoPath: settings.singleRepoPath,
      excludedFolders: settings.excludedFolders,
      maxDepth: settings.maxScanDepth,
      configDir: this.app.vault.configDir,
      vaultName: this.app.vault.getName(),
      resolveToplevel: (absDir) => this.resolveToplevel(absDir),
    });
  }

  /** `git rev-parse --show-toplevel`: the top folder of the repository that contains `absDir`, or null. */
  private async resolveToplevel(absDir: string): Promise<string | null> {
    const runner = new GitRunner(absDir, () => this.gitEnvironment.runnerConfig());
    try {
      const output = (await runner.read(['rev-parse', '--show-toplevel'])).trim();
      return output === '' ? null : output;
    } catch {
      return null;
    }
  }
}
