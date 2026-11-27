import { FileSystemAdapter, Notice, Plugin } from 'obsidian';

import { COMMAND_ID, ICON_SIDEBAR, VIEW_TYPE_DIFF, VIEW_TYPE_RESOLVER, VIEW_TYPE_SIDEBAR } from './constants';
import { discoverRepos,type DiscoveryResult } from './core/discovery/RepoDiscovery';
import { GitEnvironment } from './core/git/GitEnvironment';
import { GitRunner } from './core/git/GitRunner';
import { toVaultPath } from './core/paths';
import { RepoStore } from './core/repo/RepoStore';
import type { RepoInfo } from './core/repo/types';
import { BranchColourService } from './core/services/BranchColourService';
import { BranchService } from './core/services/BranchService';
import { ChangesService } from './core/services/ChangesService';
import { ConflictService } from './core/services/ConflictService';
import { DiffService } from './core/services/DiffService';
import { GraphService } from './core/services/GraphService';
import { MergeFlow } from './core/services/MergeFlow';
import { MergeService } from './core/services/MergeService';
import { ParkedChangesService } from './core/services/ParkedChangesService';
import { PullFlow } from './core/services/PullFlow';
import { ReviewFlow } from './core/services/ReviewFlow';
import { ReviewService } from './core/services/ReviewService';
import { SwitchFlow } from './core/services/SwitchFlow';
import { SyncService } from './core/services/SyncService';
import { openInFileManager } from './core/system/openFolder';
import { DataStore, type SettingKey } from './settings/DataStore';
import { SettingsTab } from './settings/SettingsTab';
import { Announcer } from './shared/Announcer';
import { Debouncer } from './shared/scheduler';
import { showNoticeWithActions } from './ui/integration/actionNotice';
import { BranchActions, PendingSwitch } from './ui/integration/BranchActions';
import { ConflictActions } from './ui/integration/ConflictActions';
import { registerConflictNotice } from './ui/integration/conflictNotice';
import { EditorFlush } from './ui/integration/EditorFlush';
import { registerFolderMenu } from './ui/integration/folderMenu';
import { MergeActions } from './ui/integration/MergeActions';
import { openDiff, openRepoFile, openResolver } from './ui/integration/openers';
import { registerRefreshTriggers } from './ui/integration/refreshTriggers';
import { ReviewActions } from './ui/integration/ReviewActions';
import { StatusBarItem } from './ui/integration/StatusBarItem';
import { type NoticeAction, SyncActions } from './ui/integration/SyncActions';
import { BranchSwitcherModal } from './ui/modals/BranchSwitcherModal';
import { ConfirmModal } from './ui/modals/ConfirmModal';
import { orderBranches } from './ui/sidebar/branchList';
import { MultiGitView } from './ui/sidebar/MultiGitView';
import type { SidebarHost } from './ui/sidebar/SidebarHost';
import { STRINGS } from './ui/strings';
import { ConflictResolverView } from './ui/views/ConflictResolverView';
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
  private graphService!: GraphService;
  private colours!: BranchColourService;
  private branchService!: BranchService;
  private pendingSwitch!: PendingSwitch;
  private branchActions!: BranchActions;
  private syncService!: SyncService;
  private syncActions!: SyncActions;
  private mergeActions!: MergeActions;
  private reviewActions!: ReviewActions;
  private conflictService!: ConflictService;
  private conflictActions!: ConflictActions;
  private statusBar!: StatusBarItem;
  private readonly announcer = new Announcer();

  /** Resolves when the scan that starts with the workspace has finished. Handy for tests. */
  initialScan: Promise<void> = Promise.resolve();

  override async onload(): Promise<void> {
    this.register(() => {
      this.announcer.destroy();
    });
    this.dataStore = new DataStore(
      { load: () => this.loadData() as Promise<unknown>, save: (data) => this.saveData(data) },
      {
        onSaveError: () => {
          this.notify(STRINGS.notices.saveFailed);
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
      loadBranches: (repoId, options) => this.branchService.snapshot(repoId, { recomputeDefault: options.recomputeDefault }),
      detectMergeContext: (repoId, status) => this.conflictService.detect(repoId, status),
    });
    this.register(() => {
      this.repoStore.destroy();
    });
    this.repoStore.on('selectionChanged', (id) => {
      this.dataStore.setLastSelectedRepoId(id);
    });
    this.repoStore.on('repoDisappeared', ({ id, name, fallbackId }) => {
      const fallback = this.repoStore.getRepo(fallbackId)?.name ?? fallbackId;
      this.notify(STRINGS.notices.repoDisappeared(name || id, fallback));
    });

    // Open notes are saved before git changes the files, so git sees what the user sees.
    const editorFlush = new EditorFlush(this.app);
    this.changes = new ChangesService({
      store: this.repoStore,
      labels: STRINGS.changes.busy,
      beforeWorkingTreeChange: (repo) => editorFlush.saveOpenFilesIn(repo),
    });
    this.diffService = new DiffService(this.repoStore);
    this.graphService = new GraphService(this.repoStore);

    this.colours = new BranchColourService({
      storage: {
        read: (repoId) => this.dataStore.branchColours(repoId),
        write: (repoId, colours) => {
          this.dataStore.setBranchColours(repoId, colours);
        },
      },
      getPalette: () => this.dataStore.settings.palette,
      getDefaultBranch: (repoId) => this.repoStore.getState(repoId)?.defaultBranch ?? null,
      onChange: (repoId) => {
        this.repoStore.notifyBranchesChanged(repoId);
      },
    });
    const beforeWorkingTreeChange = (repo: RepoInfo): Promise<void> => editorFlush.saveOpenFilesIn(repo);
    const parked = new ParkedChangesService({
      store: this.repoStore,
      labels: { park: STRINGS.branches.busy.park, restore: STRINGS.branches.busy.restore },
      beforeWorkingTreeChange,
    });
    this.branchService = new BranchService({
      store: this.repoStore,
      labels: STRINGS.branches.busy,
      getRemoteName: () => this.dataStore.settings.remoteName,
      getDefaultOverride: (repoId) => this.dataStore.defaultBranchOverride(repoId),
      beforeWorkingTreeChange,
      parked,
      colours: this.colours,
    });
    this.conflictService = new ConflictService({
      store: this.repoStore,
      labels: STRINGS.conflicts.busy,
      parked,
      // The resolved text is written through the vault, so Obsidian knows about the change and updates open notes.
      writeText: (repo, repoPath, text) => this.app.vault.adapter.write(toVaultPath(repo, repoPath), text),
      beforeWorkingTreeChange,
    });
    this.conflictActions = new ConflictActions({
      store: this.repoStore,
      conflicts: this.conflictService,
      notify: (message) => {
        this.notify(message);
      },
      confirm: (options) => new ConfirmModal(this.app, options).prompt(),
      openResolver: (repoId, path) => {
        void openResolver(this.app, repoId, path);
      },
      // The merge into main goes on by itself once its conflicts are settled: its own notices say how it ended.
      reportMerge: (repoId, outcome) => {
        this.mergeActions.report(repoId, outcome);
      },
    });
    this.pendingSwitch = new PendingSwitch(this.repoStore);
    this.register(() => {
      this.pendingSwitch.destroy();
    });
    const switchFlow = new SwitchFlow({ store: this.repoStore, branches: this.branchService, parked, beforeWorkingTreeChange });
    this.branchActions = new BranchActions({
      app: this.app,
      store: this.repoStore,
      branches: this.branchService,
      switchFlow,
      colours: this.colours,
      pending: this.pendingSwitch,
      changes: this.changes,
      getPalette: () => this.dataStore.settings.palette,
      getRemoteName: () => this.dataStore.settings.remoteName,
      notify: (message) => {
        this.notify(message);
      },
      confirm: (options) => new ConfirmModal(this.app, options).prompt(),
      focusCommitBox: () => this.focusCommitBox(),
    });

    this.syncService = new SyncService({
      store: this.repoStore,
      labels: STRINGS.sync.busy,
      getRemoteName: () => this.dataStore.settings.remoteName,
      beforeWorkingTreeChange,
    });
    this.register(() => {
      this.syncService.destroy();
    });
    this.syncActions = new SyncActions({
      app: this.app,
      store: this.repoStore,
      sync: this.syncService,
      pullFlow: new PullFlow({
        store: this.repoStore,
        sync: this.syncService,
        parked,
        getRemoteName: () => this.dataStore.settings.remoteName,
      }),
      pending: this.pendingSwitch,
      changes: this.changes,
      getRemoteName: () => this.dataStore.settings.remoteName,
      notify: (message) => {
        this.notify(message);
      },
      notifyWithActions: (message, actions) => {
        this.notifyWithActions(message, actions);
      },
      focusCommitBox: () => this.focusCommitBox(),
    });

    const mergeFlow = new MergeFlow({
      store: this.repoStore,
      merge: new MergeService({ store: this.repoStore, labels: STRINGS.merge.busy, beforeWorkingTreeChange }),
      switchFlow,
      sync: this.syncService,
      branches: this.branchService,
      parked,
      getRemoteName: () => this.dataStore.settings.remoteName,
      beforeWorkingTreeChange,
    });
    this.mergeActions = new MergeActions({
      app: this.app,
      store: this.repoStore,
      flow: mergeFlow,
      pending: this.pendingSwitch,
      changes: this.changes,
      getRemoteName: () => this.dataStore.settings.remoteName,
      notify: (message) => {
        this.notify(message);
      },
      confirm: (options) => new ConfirmModal(this.app, options).prompt(),
      reportSyncError: (repoId, error) => {
        this.syncActions.reportError(repoId, error);
      },
      focusCommitBox: () => this.focusCommitBox(),
    });

    const reviewService = new ReviewService({
      store: this.repoStore,
      sync: this.syncService,
      labels: { note: STRINGS.reviews.busy.note, subjects: STRINGS.reviews.noteSubjects },
      getRemoteName: () => this.dataStore.settings.remoteName,
    });
    this.reviewActions = new ReviewActions({
      app: this.app,
      store: this.repoStore,
      reviews: reviewService,
      flow: new ReviewFlow({
        store: this.repoStore,
        reviews: reviewService,
        sync: this.syncService,
        merge: mergeFlow,
        getRemoteName: () => this.dataStore.settings.remoteName,
      }),
      merge: this.mergeActions,
      getRemoteName: () => this.dataStore.settings.remoteName,
      notify: (message) => {
        this.notify(message);
      },
      reportSyncError: (repoId, error, options) => {
        this.syncActions.reportError(repoId, error, options);
      },
    });

    this.watchSettings();

    this.registerView(VIEW_TYPE_SIDEBAR, (leaf) => new MultiGitView(leaf, this.createHost()));
    this.registerView(VIEW_TYPE_DIFF, (leaf) => new DiffView(leaf, { store: this.repoStore, diff: this.diffService }));
    this.registerView(
      VIEW_TYPE_RESOLVER,
      (leaf) =>
        new ConflictResolverView(leaf, {
          store: this.repoStore,
          conflicts: this.conflictService,
          notify: (message) => {
            this.notify(message);
          },
          openFile: (repoId, path) => {
            void openResolver(this.app, repoId, path);
          },
        }),
    );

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

    this.addCommand({
      id: COMMAND_ID.commit,
      name: STRINGS.commands.commit,
      callback: () => {
        void this.focusCommitBox();
      },
    });
    this.addCommand({
      id: COMMAND_ID.newBranch,
      name: STRINGS.commands.newBranch,
      callback: () => {
        void this.branchActions.createBranch();
      },
    });
    this.addCommand({
      id: COMMAND_ID.switchBranch,
      name: STRINGS.commands.switchBranch,
      callback: () => {
        void this.openBranchSwitcher();
      },
    });

    this.addCommand({
      id: COMMAND_ID.fetch,
      name: STRINGS.commands.fetch,
      callback: () => {
        void this.syncActions.fetch();
      },
    });
    this.addCommand({
      id: COMMAND_ID.pull,
      name: STRINGS.commands.pull,
      callback: () => {
        void this.syncActions.pull();
      },
    });
    this.addCommand({
      id: COMMAND_ID.push,
      name: STRINGS.commands.push,
      callback: () => {
        void this.syncActions.push();
      },
    });

    this.addCommand({
      id: COMMAND_ID.mergeIntoMain,
      name: STRINGS.commands.mergeIntoMain,
      callback: () => {
        void this.mergeActions.mergeCurrentIntoMain();
      },
    });
    this.addCommand({
      id: COMMAND_ID.requestReview,
      name: STRINGS.commands.requestReview,
      callback: () => {
        void this.reviewActions.requestCurrentBranchReview();
      },
    });

    this.statusBar = new StatusBarItem(this.addStatusBarItem(), {
      store: this.repoStore,
      colourOf: (repoId, branch) => this.colours.colourOf(repoId, branch),
      getActivePath: () => this.app.workspace.getActiveFile()?.path ?? null,
      onOpen: () => {
        void this.activateView();
      },
    });
    this.register(() => {
      this.statusBar.destroy();
    });
    this.registerEvent(
      this.app.workspace.on('active-leaf-change', () => {
        this.statusBar.update();
      }),
    );
    registerFolderMenu(this, this.repoStore, {
      newBranch: (repoId) => {
        this.repoStore.select(repoId);
        void this.branchActions.createBranch(repoId);
      },
      show: (repoId) => {
        this.repoStore.select(repoId);
        void this.activateView();
      },
    });

    this.addSettingTab(new SettingsTab(this.app, this, { data: this.dataStore, environment: this.gitEnvironment }));

    // The first scan waits until Obsidian has finished starting, so the plugin never slows down start-up.
    this.app.workspace.onLayoutReady(() => {
      this.initialScan = this.rescan(false);
      // Registered now, not earlier: while Obsidian starts it reports every existing file as "created".
      registerRefreshTriggers(this, this.repoStore);
      registerConflictNotice(this, {
        store: this.repoStore,
        conflicts: this.conflictService,
        notifyWithActions: (message, actions) => {
          this.notifyWithActions(message, actions);
        },
        open: (repoId, repoPath) => {
          void openResolver(this.app, repoId, repoPath);
        },
      });
    });
  }

  /** Shows a notice and says the same to screen readers. */
  private notify(message: string): void {
    new Notice(message);
    this.announcer.announce(message);
  }

  /** Shows a notice with buttons and says its message to screen readers. */
  private notifyWithActions(message: string, actions: NoticeAction[]): void {
    showNoticeWithActions(message, actions);
    this.announcer.announce(message);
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

  /** Shows the sidebar on the Changes tab with the cursor in the commit message field. */
  async focusCommitBox(): Promise<void> {
    await this.activateView();
    const view = this.app.workspace.getLeavesOfType(VIEW_TYPE_SIDEBAR)[0]?.view;
    if (view instanceof MultiGitView) view.focusCommitBox();
  }

  /** The "Switch branch" command: a search box over the branches of the selected repository. */
  private async openBranchSwitcher(): Promise<void> {
    const id = this.repoStore.selectedRepoId;
    if (id === null) {
      this.notify(STRINGS.branches.notices.noRepository);
      return;
    }
    await Promise.all([this.repoStore.refreshStatus(id), this.repoStore.refreshBranches(id)]);
    const state = this.repoStore.getState(id);
    const local = state?.branches?.local ?? [];
    if (local.length === 0) {
      this.notify(STRINGS.branches.notices.noBranches);
      return;
    }
    const choices = orderBranches(local, state?.defaultBranch ?? null).map((branch) => ({ name: branch.name, current: branch.current }));
    new BranchSwitcherModal(this.app, choices, (name) => {
      void this.branchActions.switchTo(id, name);
    }).open();
  }

  /** Looks for repositories again. `manual` (menu and command) also tells the user what was found. */
  async rescan(manual: boolean): Promise<void> {
    await this.repoStore.rescan();
    if (!manual) return;
    if (this.repoStore.phase === 'ready') this.notify(STRINGS.notices.rescanFound(this.repoStore.repos.length));
    else if (this.repoStore.phase === 'noRepos') this.notify(STRINGS.notices.rescanNone);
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
      // The remote decides which branch is the main one: look again.
      if (keys.includes('remoteName') && this.repoStore.selectedRepoId !== null) {
        const id = this.repoStore.selectedRepoId;
        void this.repoStore.refreshBranches(id, { recomputeDefault: true });
        // The Fetch, Pull and Push buttons depend on whether this remote exists.
        this.repoStore.notifyBranchesChanged(id);
      }
    });
    this.register(stop);
    this.register(
      this.dataStore.on('defaultBranchOverridesChanged', (ids) => {
        for (const id of ids) void this.repoStore.refreshBranches(id, { recomputeDefault: true });
      }),
    );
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
          this.notify(STRINGS.notices.openFolderFailed);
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
        this.notify(message);
      },
      openDiff: (request) => {
        void openDiff(this.app, request);
      },
      openFile: (repo, repoPath) => {
        void openRepoFile(this.app, repo, repoPath);
      },
      createBranch: () => {
        void this.branchActions.createBranch();
      },
      copyText: (text) => navigator.clipboard.writeText(text),
      branchActions: this.branchActions,
      merge: this.mergeActions,
      reviews: this.reviewActions,
      colours: this.colours,
      pendingSwitch: this.pendingSwitch,
      sync: this.syncActions,
      conflicts: this.conflictActions,
      history: {
        open: (repoId, options) =>
          this.graphService.open(repoId, {
            scope: options.scope,
            pageSize: this.dataStore.settings.historyPageSize,
            main: this.repoStore.getState(repoId)?.defaultBranch ?? null,
          }),
        details: (repoId, sha) => this.graphService.details(repoId, sha),
        files: (repoId, commit) => this.graphService.files(repoId, commit),
      },
      getRemoteName: () => this.dataStore.settings.remoteName,
      every: (ms, callback) => {
        const id = window.setInterval(callback, ms);
        // Obsidian clears the timer when the plugin unloads; the returned function clears it sooner, when its panel goes away.
        this.registerInterval(id);
        return () => {
          window.clearInterval(id);
        };
      },
      announce: (message) => {
        this.announcer.announce(message);
      },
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
