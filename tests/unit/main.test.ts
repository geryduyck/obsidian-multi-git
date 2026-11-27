// @vitest-environment jsdom
import { mkdirSync, rmSync } from 'node:fs';

import type { App } from 'obsidian';
import { beforeEach, describe, expect, it } from 'vitest';

import { FULL_COMMAND_ID, ICON_SIDEBAR, VIEW_TYPE_DIFF, VIEW_TYPE_SIDEBAR } from '../../src/constants';
import type { GitEnvironment } from '../../src/core/git/GitEnvironment';
import MultiGitPlugin from '../../src/main';
import { MultiGitView } from '../../src/ui/sidebar/MultiGitView';
import { createFakeGitEnvironment } from '../helpers/fakeGit';
import { createSandbox, type Sandbox } from '../helpers/gitFixtures';
import { readManifest } from '../helpers/pluginManifest';
import { type App as StubApp, createStubApp, type ItemView as StubItemView, Notice, type Plugin as StubPlugin } from '../stubs/obsidian';

const manifest = readManifest();

/** The plugin as Obsidian would build it, except that git is a fake and the vault is a throw-away folder. */
class TestPlugin extends MultiGitPlugin {
  protected override createEnvironment(): GitEnvironment {
    return createFakeGitEnvironment();
  }
}

async function createLoadedPlugin(vault: string): Promise<{ app: StubApp; plugin: MultiGitPlugin; registered: StubPlugin['registered'] }> {
  const app = createStubApp(vault);
  const plugin = new TestPlugin(app as unknown as App, manifest);
  plugin.load();
  await (plugin as unknown as StubPlugin).loadResult;
  await plugin.initialScan;
  return { app, plugin, registered: (plugin as unknown as StubPlugin).registered };
}

describe('MultiGitPlugin smoke test', () => {
  let sandbox: Sandbox;
  let vault: string;
  let app: StubApp;
  let plugin: MultiGitPlugin;
  let registered: StubPlugin['registered'];

  /** Creates an empty git repository at a vault-relative folder. */
  function makeRepo(relativePath: string): void {
    const dir = sandbox.path('vault', relativePath);
    mkdirSync(dir, { recursive: true });
    sandbox.git(dir, 'init');
  }

  beforeEach(async () => {
    Notice.reset();
    sandbox = createSandbox();
    vault = sandbox.path('vault');
    mkdirSync(vault);
    ({ app, plugin, registered } = await createLoadedPlugin(vault));
  });

  it('registers the sidebar view type and the diff view type', () => {
    expect([...app.viewRegistry.viewByType.keys()]).toEqual(['multi-git-sidebar', 'multi-git-diff']);
    expect(VIEW_TYPE_SIDEBAR).toBe('multi-git-sidebar');
    expect(VIEW_TYPE_DIFF).toBe('multi-git-diff');
  });

  it('registers the "Open Multi Git" and "Rescan repositories" commands', () => {
    expect(FULL_COMMAND_ID.open).toBe('multi-git:open');
    expect(FULL_COMMAND_ID.rescan).toBe('multi-git:rescan');
    expect(app.commands.commands.get('multi-git:open')?.name).toBe('Open Multi Git');
    expect(app.commands.commands.get('multi-git:rescan')?.name).toBe('Rescan repositories');
    expect([...app.commands.commands.keys()].sort()).toEqual(['multi-git:open', 'multi-git:rescan']);
  });

  it('adds a git-branch ribbon icon that opens the view', async () => {
    const [ribbon, ...others] = registered.ribbonIcons;

    expect(others).toEqual([]);
    expect(ribbon?.icon).toBe('git-branch');
    expect(ICON_SIDEBAR).toBe('git-branch');
    expect(ribbon?.title).toBe('Open Multi Git');

    ribbon?.callback(new Event('click') as MouseEvent);
    await settle();
    expect(app.workspace.getLeavesOfType(VIEW_TYPE_SIDEBAR)).toHaveLength(1);
  });

  it('adds the settings tab', () => {
    expect(registered.settingTabs).toHaveLength(1);
  });

  it('opens the view in a new right-sidebar leaf and reveals it', async () => {
    expect(app.commands.executeCommandById('multi-git:open')).toBe(true);
    await settle();

    const [leaf, ...others] = app.workspace.getLeavesOfType(VIEW_TYPE_SIDEBAR);
    expect(others).toEqual([]);
    expect(leaf?.side).toBe('right');
    expect(leaf?.view).toBeInstanceOf(MultiGitView);
    expect(app.workspace.revealed).toEqual([leaf]);
  });

  it('reuses the existing leaf when the command runs again', async () => {
    await plugin.activateView();
    await plugin.activateView();

    expect(app.workspace.getLeavesOfType(VIEW_TYPE_SIDEBAR)).toHaveLength(1);
    expect(app.workspace.leaves).toHaveLength(1);
    expect(app.workspace.revealed).toHaveLength(2);
    expect(app.workspace.revealed[0]).toBe(app.workspace.revealed[1]);
  });

  it('shows "no repositories found" when the vault has none, with the display name, icon and type of the view', async () => {
    await plugin.activateView();
    const view = app.workspace.getLeavesOfType(VIEW_TYPE_SIDEBAR)[0]?.view;

    expect(view?.getViewType()).toBe('multi-git-sidebar');
    expect(view?.getDisplayText()).toBe('Multi Git');
    expect(view?.getIcon()).toBe('git-branch');
    const content = (view as unknown as StubItemView).contentEl;
    expect(content.querySelector('.mgit-root')).not.toBeNull();
    expect(content.textContent).toContain('No repositories found in this vault');
  });

  it('scans when the workspace is ready and shows the repositories in the view', async () => {
    makeRepo('client-a/project-one');
    makeRepo('project-two');
    const second = await createLoadedPlugin(vault);

    await second.plugin.activateView();
    const content = (second.app.workspace.getLeavesOfType(VIEW_TYPE_SIDEBAR)[0]?.view as unknown as StubItemView).contentEl;

    expect(content.querySelector('.mgit-selector')).not.toBeNull();
    expect(content.querySelector('.mgit-chip__label')?.textContent).toBe('project-one');
    expect(content.querySelectorAll('[role="tab"]')).toHaveLength(4);
  });

  it('rescans from the command and tells the user what it found', async () => {
    makeRepo('one');
    const second = await createLoadedPlugin(vault);
    Notice.reset();

    second.app.commands.executeCommandById('multi-git:rescan');
    await settle();

    expect(Notice.shown).toEqual(['Found 1 repository.']);
  });

  it('tells the user when the selected repository disappears, and shows the first one instead', async () => {
    makeRepo('a');
    makeRepo('b');
    const second = await createLoadedPlugin(vault);
    await second.plugin.activateView();
    const content = (second.app.workspace.getLeavesOfType(VIEW_TYPE_SIDEBAR)[0]?.view as unknown as StubItemView).contentEl;
    content.querySelector<HTMLButtonElement>('.mgit-chip')?.click();
    content.querySelector<HTMLElement>('[data-repo-id="b"]')?.click();
    expect(content.querySelector('.mgit-chip__label')?.textContent).toBe('b');
    rmSync(sandbox.path('vault', 'b'), { recursive: true, force: true });
    Notice.reset();

    second.app.commands.executeCommandById('multi-git:rescan');
    await settle();

    expect(Notice.shown).toContain('The repository "b" was not found any more. Showing "a" instead.');
    expect(content.querySelector('.mgit-chip__label')?.textContent).toBe('a');
  });

  it('"Switch to single mode" turns the vault into the single repository', async () => {
    sandbox.git(vault, 'init');
    const second = await createLoadedPlugin(vault);
    await second.plugin.activateView();
    const content = (second.app.workspace.getLeavesOfType(VIEW_TYPE_SIDEBAR)[0]?.view as unknown as StubItemView).contentEl;
    expect(content.textContent).toContain('Your vault itself is a git repository');

    Array.from(content.querySelectorAll('button')).find((el) => el.textContent === 'Switch to single mode')?.click();
    // Settings changes rescan after a short pause.
    await new Promise((resolve) => setTimeout(resolve, 900));

    expect(content.querySelector('.mgit-state')).toBeNull();
    expect(content.querySelector('.mgit-chip__label')?.textContent).toBe('stub-vault');
    expect(content.querySelector('.mgit-chip__detail')?.textContent).toBe('Vault root');
  });

  it('does not close the view when the plugin unloads (Obsidian restores it on the next start)', async () => {
    await plugin.activateView();

    plugin.unload();

    expect(app.workspace.getLeavesOfType(VIEW_TYPE_SIDEBAR)).toHaveLength(1);
    expect(app.commands.commands.size).toBe(0);
    expect(app.viewRegistry.viewByType.size).toBe(0);
  });

  it('does nothing when Obsidian has no right sidebar to offer', async () => {
    app.workspace.getRightLeaf = () => null;

    await plugin.activateView();

    expect(app.workspace.leaves).toHaveLength(0);
    expect(app.workspace.revealed).toHaveLength(0);
  });
});

/** Lets the promise chain that a click or command handler started run to the end. */
async function settle(): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, 50));
}
