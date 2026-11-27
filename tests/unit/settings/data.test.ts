import type { App, Plugin } from 'obsidian';
import { describe, expect, it, vi } from 'vitest';

import { DataStore, type Persistence, SAVE_DELAY_MS } from '../../../src/settings/DataStore';
import { SettingsTab } from '../../../src/settings/SettingsTab';
import { createDefaultData, DEFAULT_PALETTE, formatDefaultBranchLines, migrate, parseDefaultBranchLines, type PluginData, sanitiseSettings } from '../../../src/settings/types';
import type { Scheduler } from '../../../src/shared/scheduler';
import { createFakeGitEnvironment } from '../../helpers/fakeGit';
import { createStubApp, Plugin as StubPluginClass, Setting, StubElement } from '../../stubs/obsidian';

describe('migrate', () => {
  it('gives the defaults for no data at all', () => {
    for (const raw of [null, undefined, 'text', 42, [], true]) {
      expect(migrate(raw)).toEqual(createDefaultData());
    }
    const defaults = createDefaultData();
    expect(defaults.version).toBe(1);
    expect(defaults.settings).toMatchObject({
      mode: 'multi',
      singleRepoPath: '',
      excludedFolders: [],
      maxScanDepth: 4,
      gitBinaryPath: '',
      remoteName: 'origin',
      confirmDiscard: true,
      askStageAllOnCommit: true,
      historyPageSize: 200,
    });
    expect(defaults.settings.palette).toEqual([...DEFAULT_PALETTE]);
    expect(defaults.lastSelectedRepoId).toBeNull();
    expect(defaults.lastActiveTab).toBe('changes');
    expect(defaults.repos).toEqual({});
  });

  it('keeps valid values and fills the missing ones with defaults (partial data)', () => {
    const data = migrate({
      version: 1,
      settings: { mode: 'single', singleRepoPath: 'clients\\acme', excludedFolders: ['archive/', 'a//b'], remoteName: 'upstream' },
      lastSelectedRepoId: 'clients/acme',
      lastActiveTab: 'history',
    });

    expect(data.settings).toMatchObject({
      mode: 'single',
      singleRepoPath: 'clients/acme',
      excludedFolders: ['archive', 'a/b'],
      remoteName: 'upstream',
      maxScanDepth: 4,
      confirmDiscard: true,
    });
    expect(data.lastSelectedRepoId).toBe('clients/acme');
    expect(data.lastActiveTab).toBe('history');
    expect(data.repos).toEqual({});
  });

  it('reads older or unversioned data leniently and stamps the current version', () => {
    const older = migrate({ version: 0, settings: { mode: 'multi', maxScanDepth: 99, gitBinaryPath: '  /usr/bin/git ' } });
    const unversioned = migrate({ settings: { maxScanDepth: 0 }, lastActiveTab: 'nonsense' });

    expect(older.version).toBe(1);
    expect(older.settings.maxScanDepth).toBe(10);
    expect(older.settings.gitBinaryPath).toBe('/usr/bin/git');
    expect(unversioned.version).toBe(1);
    expect(unversioned.settings.maxScanDepth).toBe(1);
    expect(unversioned.lastActiveTab).toBe('changes');
  });

  it('reads data from a newer version without throwing, dropping what it does not know', () => {
    const data = migrate({ version: 7, settings: { mode: 'single', futureSetting: true }, somethingNew: {} });

    expect(data.version).toBe(1);
    expect(data.settings.mode).toBe('single');
    expect(data.settings).not.toHaveProperty('futureSetting');
    expect(data).not.toHaveProperty('somethingNew');
  });

  it('repairs invalid values: wrong types, out-of-range numbers, folders outside the vault, empty palette and remote', () => {
    const { settings } = migrate({
      settings: {
        mode: 'both',
        singleRepoPath: '../elsewhere',
        excludedFolders: ['ok', 3, '', '../up', 'ok', '/lead'],
        maxScanDepth: 2.6,
        remoteName: '   ',
        palette: [],
        confirmDiscard: 'yes',
        historyPageSize: 5,
      },
    });

    expect(settings.mode).toBe('multi');
    expect(settings.singleRepoPath).toBe('');
    expect(settings.excludedFolders).toEqual(['ok', 'lead']);
    expect(settings.maxScanDepth).toBe(3);
    expect(settings.remoteName).toBe('origin');
    expect(settings.palette).toEqual([...DEFAULT_PALETTE]);
    expect(settings.confirmDiscard).toBe(true);
    expect(settings.historyPageSize).toBe(20);
  });

  it('keeps per-repository data (branch colours, default branch override) and drops broken entries', () => {
    const { repos } = migrate({
      repos: {
        'clients/acme': { branchColours: { main: '#888', 'feature/x': '#3b82f6', bad: 5 }, defaultBranchOverride: 'trunk' },
        broken: 'nope',
        empty: {},
      },
    });

    expect(repos).toEqual({
      'clients/acme': { branchColours: { main: '#888', 'feature/x': '#3b82f6' }, defaultBranchOverride: 'trunk' },
      empty: { branchColours: {} },
    });
  });
});

// ---------------------------------------------------------------------------------------------

/** A scheduler the test drives by hand: nothing runs until `runAll`. */
class ManualScheduler implements Scheduler {
  readonly pending = new Map<number, { callback: () => void; delayMs: number }>();
  private next = 1;

  schedule(callback: () => void, delayMs: number): () => void {
    const id = this.next++;
    this.pending.set(id, { callback, delayMs });
    return () => {
      this.pending.delete(id);
    };
  }

  runAll(): void {
    const jobs = [...this.pending.values()];
    this.pending.clear();
    for (const job of jobs) job.callback();
  }
}

function createStore(initial: unknown = null): { store: DataStore; scheduler: ManualScheduler; saved: PluginData[]; persistence: Persistence } {
  const scheduler = new ManualScheduler();
  const saved: PluginData[] = [];
  const persistence: Persistence = {
    load: () => Promise.resolve(initial),
    save: (data) => {
      saved.push(data);
      return Promise.resolve();
    },
  };
  return { store: new DataStore(persistence, { scheduler }), scheduler, saved, persistence };
}

describe('DataStore', () => {
  it('loads and migrates the stored data', async () => {
    const { store } = createStore({ settings: { mode: 'single' }, lastActiveTab: 'reviews' });

    await store.load();

    expect(store.settings.mode).toBe('single');
    expect(store.data.lastActiveTab).toBe('reviews');
  });

  it('saves 300 ms after the last change, once, however many changes came in', async () => {
    const { store, scheduler, saved } = createStore();
    await store.load();

    store.updateSettings({ remoteName: 'a' });
    store.updateSettings({ remoteName: 'ab' });
    store.setLastActiveTab('history');
    store.setLastSelectedRepoId('clients/acme');

    expect(SAVE_DELAY_MS).toBe(300);
    expect([...scheduler.pending.values()].map((job) => job.delayMs)).toEqual([300]);
    expect(saved).toEqual([]);

    scheduler.runAll();
    await store.flush();

    expect(saved).toHaveLength(1);
    expect(saved[0]).toMatchObject({ settings: { remoteName: 'ab' }, lastActiveTab: 'history', lastSelectedRepoId: 'clients/acme' });
  });

  it('flush writes a pending change at once and does nothing when nothing is pending', async () => {
    const { store, scheduler, saved } = createStore();
    await store.load();
    await store.flush();
    expect(saved).toEqual([]);

    store.setLastActiveTab('branches');
    await store.flush();

    expect(saved).toHaveLength(1);
    expect(scheduler.pending.size).toBe(0);
  });

  it('does not save before the data was loaded, and ignores changes that change nothing', async () => {
    const { store, scheduler } = createStore();

    store.setLastActiveTab('history');
    expect(scheduler.pending.size).toBe(0);

    await store.load();
    store.setLastActiveTab('changes');
    store.updateSettings({ remoteName: 'origin' });
    expect(scheduler.pending.size).toBe(0);
  });

  it('tells listeners which settings changed, corrects invalid values and ignores unchanged ones', async () => {
    const { store } = createStore();
    await store.load();
    const listener = vi.fn();
    store.on('settingsChanged', listener);

    store.updateSettings({ maxScanDepth: 99, mode: 'single' });
    store.updateSettings({ maxScanDepth: 10 });
    store.updateSettings({ excludedFolders: ['a', 'a/', ' b '] });

    expect(store.settings.maxScanDepth).toBe(10);
    expect(listener.mock.calls).toEqual([[['mode', 'maxScanDepth']], [['excludedFolders']]]);
    expect(store.settings.excludedFolders).toEqual(['a', 'b']);
  });

  it('reports a failed save and keeps going, with the data still in memory', async () => {
    const scheduler = new ManualScheduler();
    const onSaveError = vi.fn();
    let failing = true;
    const store = new DataStore(
      {
        load: () => Promise.resolve(null),
        save: () => (failing ? Promise.reject(new Error('disk full')) : Promise.resolve()),
      },
      { scheduler, onSaveError },
    );
    await store.load();

    store.setLastActiveTab('history');
    await store.flush();
    expect(onSaveError).toHaveBeenCalledTimes(1);
    expect(store.data.lastActiveTab).toBe('history');

    failing = false;
    store.setLastActiveTab('reviews');
    await store.flush();
    expect(onSaveError).toHaveBeenCalledTimes(1);
  });
});

function createStubPlugin(app: ReturnType<typeof createStubApp>): StubPluginClass {
  return new (class extends StubPluginClass {})(app, { id: 'multi-git', name: 'Multi Git', version: '0.1.0', minAppVersion: '1.14.4', description: '' });
}

describe('SettingsTab', () => {
  async function createTab(): Promise<{ tab: SettingsTab; store: DataStore }> {
    const { store } = createStore();
    await store.load();
    const app = createStubApp();
    const plugin = createStubPlugin(app);
    const tab = new SettingsTab(app as unknown as App, plugin as unknown as Plugin, { data: store, environment: createFakeGitEnvironment() });
    return { tab, store };
  }

  function flatten(items: ReturnType<SettingsTab['getSettingDefinitions']>): { name?: string; control?: { key: string; type: string }; render?: unknown; visible?: unknown }[] {
    return items.flatMap((item) => ('items' in item && item.items ? flatten(item.items as never) : [item as never]));
  }

  it('offers exactly these settings: mode, single path, exclusions, depth, git program with a test button, remote name, the branch colours, the main branch per repository, the two Changes toggles and the History page size', async () => {
    const { tab } = await createTab();

    const rows = flatten(tab.getSettingDefinitions());

    expect(rows.map((row) => row.control?.key ?? 'render')).toEqual([
      'mode',
      'singleRepoPath',
      'excludedFolders',
      'maxScanDepth',
      'render',
      'remoteName',
      'palette',
      'defaultBranches',
      'confirmDiscard',
      'askStageAllOnCommit',
      'historyPageSize',
    ]);
    expect(rows.map((row) => row.control?.type)).toEqual(['dropdown', 'folder', 'textarea', 'number', undefined, 'text', 'textarea', 'textarea', 'toggle', 'toggle', 'number']);
    expect(typeof rows[4]?.render).toBe('function');
  });

  it('reads and writes the branch colours (one per line) and the main branch of each repository', async () => {
    const { tab, store } = await createTab();

    tab.setControlValue('palette', '#112233\nnot a colour\n#445566');
    tab.setControlValue('defaultBranches', 'clients/acme: develop\n.: trunk');

    expect(store.settings.palette).toEqual(['#112233', '#445566']);
    expect(tab.getControlValue('palette')).toBe('#112233\n#445566');
    expect(store.defaultBranchOverride('clients/acme')).toBe('develop');
    expect(store.defaultBranchOverride('')).toBe('trunk');
    expect(tab.getControlValue('defaultBranches')).toBe('.: trunk\nclients/acme: develop');

    tab.setControlValue('defaultBranches', '');
    expect(store.defaultBranchOverride('clients/acme')).toBeUndefined();
  });

  it('reads and writes the History page size and keeps it in its range', async () => {
    const { tab, store } = await createTab();

    expect(tab.getControlValue('historyPageSize')).toBe(200);
    tab.setControlValue('historyPageSize', 50);
    expect(store.settings.historyPageSize).toBe(50);
    tab.setControlValue('historyPageSize', 5);
    expect(store.settings.historyPageSize).toBe(20);
    tab.setControlValue('historyPageSize', 'many');
    expect(store.settings.historyPageSize).toBe(20);
  });

  it('shows the folder row only in single mode', async () => {
    const { tab, store } = await createTab();
    const folderRow = flatten(tab.getSettingDefinitions())[1];
    const visible = folderRow?.visible as () => boolean;

    expect(visible()).toBe(false);
    store.updateSettings({ mode: 'single' });
    expect(visible()).toBe(true);
  });

  describe('git program row', () => {
    const settle = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));

    async function renderRow(options: Parameters<typeof createFakeGitEnvironment>[0] = {}): Promise<{ setting: Setting; status: () => string; store: DataStore; tab: SettingsTab }> {
      const { store } = createStore();
      await store.load();
      const app = createStubApp();
      const plugin = createStubPlugin(app);
      const environment = createFakeGitEnvironment(options);
      const tab = new SettingsTab(app as unknown as App, plugin as unknown as Plugin, { data: store, environment });
      const row = flatten(tab.getSettingDefinitions())[4];
      const setting = new Setting();
      (row?.render as (setting: Setting) => void)(setting);
      const status = (): string => ((setting.descEl as unknown as StubElement).find('mgit-setting-status')?.text ?? '');
      return { setting, status, store, tab };
    }

    it('shows where git was found and its version, with a text field and a Test button', async () => {
      const { setting, status } = await renderRow();
      await settle();

      expect(status()).toBe('Found at /usr/bin/git, version 2.50.0.');
      expect(setting.texts).toHaveLength(1);
      expect(setting.texts[0]?.placeholder).toBe('Find automatically');
      expect(setting.buttons.map((button) => button.text)).toEqual(['Test']);
    });

    it('saves the typed path, and Test checks that path and reports the result', async () => {
      const { setting, status, store } = await renderRow({
        exec: (file) =>
          file === '/custom/git' ? Promise.resolve({ stdout: 'git version 2.41.0\n' }) : file === '/broken/git' ? Promise.reject(new Error('spawn /broken/git ENOENT')) : Promise.resolve({ stdout: file === '/bin/zsh' ? '__MGIT__/usr/bin__MGIT__' : 'git version 2.50.0\n' }),
      });
      await settle();
      const field = setting.texts[0];
      const test = setting.buttons[0];

      field?.type('/custom/git');
      expect(store.settings.gitBinaryPath).toBe('/custom/git');
      test?.click();
      expect(test?.disabled).toBe(true);
      expect(status()).toBe('Looking for git...');
      await settle();
      await settle();
      expect(test?.disabled).toBe(false);
      expect(status()).toBe('Found at /custom/git, version 2.41.0.');

      field?.type('/broken/git');
      test?.click();
      await settle();
      await settle();
      expect(status()).toBe('Git could not be used: spawn /broken/git ENOENT');
    });

    it('says so when git cannot be found at all', async () => {
      const { status } = await renderRow({ isExecutable: () => Promise.resolve(false) });
      await settle();

      expect(status()).toBe('Git was not found on this computer.');
    });
  });

  it('reads and writes values through the data store, with exclusions as one line per folder', async () => {
    const { tab, store } = await createTab();

    tab.setControlValue('mode', 'single');
    tab.setControlValue('singleRepoPath', 'clients/acme');
    tab.setControlValue('excludedFolders', 'archive\r\nclients/old\n\n');
    tab.setControlValue('maxScanDepth', 6);
    tab.setControlValue('remoteName', 'upstream');
    tab.setControlValue('maxScanDepth', 'not a number');

    expect(store.settings).toMatchObject({
      mode: 'single',
      singleRepoPath: 'clients/acme',
      excludedFolders: ['archive', 'clients/old'],
      maxScanDepth: 6,
      remoteName: 'upstream',
    });
    expect(tab.getControlValue('excludedFolders')).toBe('archive\nclients/old');
    expect(tab.getControlValue('mode')).toBe('single');
    expect(tab.getControlValue('maxScanDepth')).toBe(6);
    expect(tab.getControlValue('unknown')).toBeUndefined();
  });

  it('reads and writes the two Changes toggles, which are on by default, and ignores values that are not on or off', async () => {
    const { tab, store } = await createTab();
    expect([tab.getControlValue('confirmDiscard'), tab.getControlValue('askStageAllOnCommit')]).toEqual([true, true]);

    tab.setControlValue('confirmDiscard', false);
    tab.setControlValue('askStageAllOnCommit', false);
    tab.setControlValue('askStageAllOnCommit', 'yes');

    expect(store.settings).toMatchObject({ confirmDiscard: false, askStageAllOnCommit: false });
    expect([tab.getControlValue('confirmDiscard'), tab.getControlValue('askStageAllOnCommit')]).toEqual([false, false]);
  });
});

describe('branch settings (functional plan 7.5 and 14)', () => {
  it('keeps only valid hex colours in the palette, lower-cased and without doubles, and falls back to the default when none is left', () => {
    expect(sanitiseSettings({ palette: ['#3B82F6', ' #10b981 ', 'red', '#12', 'url(x)', '#3b82f6', '#abcdef12'] }).palette).toEqual([
      '#3b82f6',
      '#10b981',
      '#abcdef12',
    ]);
    expect(sanitiseSettings({ palette: ['red', 'blue'] }).palette).toEqual([...DEFAULT_PALETTE]);
  });

  it('drops stored branch colours that are not hex colours', () => {
    const { repos } = migrate({ repos: { a: { branchColours: { x: '#3b82f6', y: 'red', z: 'url(javascript:1)' } } } });

    expect(repos.a?.branchColours).toEqual({ x: '#3b82f6' });
  });

  it('reads and writes the "main branch per repository" lines, with the vault folder written as a dot', () => {
    const overrides = parseDefaultBranchLines('clients/acme: develop\n.: trunk\n  bad line \nclients/empty:\n../outside: x\nname with spaces: has space');

    expect(overrides).toEqual({ 'clients/acme': 'develop', '': 'trunk' });
    expect(
      formatDefaultBranchLines({
        'clients/acme': { branchColours: {}, defaultBranchOverride: 'develop' },
        '': { branchColours: {}, defaultBranchOverride: 'trunk' },
        other: { branchColours: {} },
      }),
    ).toBe('.: trunk\nclients/acme: develop');
  });
});

describe('DataStore branch data', () => {
  it('stores branch colours per repository and saves them', async () => {
    const { store, saved } = createStore();
    await store.load();

    store.setBranchColours('clients/acme', { 'feature/x': '#3b82f6' });
    await store.flush();

    expect(store.branchColours('clients/acme')).toEqual({ 'feature/x': '#3b82f6' });
    expect(store.branchColours('other')).toEqual({});
    expect(saved.at(-1)?.repos['clients/acme']?.branchColours).toEqual({ 'feature/x': '#3b82f6' });
  });

  it('sets, changes and removes the main branch of repositories, and tells which repositories changed', async () => {
    const { store } = createStore();
    await store.load();
    const seen: (readonly string[])[] = [];
    store.on('defaultBranchOverridesChanged', (ids) => seen.push(ids));

    store.setDefaultBranchOverrides({ a: 'develop', b: 'trunk' });
    store.setDefaultBranchOverrides({ a: 'develop', b: 'master' });
    store.setDefaultBranchOverrides({ a: 'develop' });
    store.setDefaultBranchOverrides({ a: 'develop' });

    expect(seen).toEqual([['a', 'b'], ['b'], ['b']]);
    expect(store.defaultBranchOverride('a')).toBe('develop');
    expect(store.defaultBranchOverride('b')).toBeUndefined();
  });
});
