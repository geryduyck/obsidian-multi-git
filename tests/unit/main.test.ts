import type { App } from 'obsidian';
import { beforeEach, describe, expect, it } from 'vitest';

import { FULL_COMMAND_ID, ICON_SIDEBAR, VIEW_TYPE_SIDEBAR } from '../../src/constants';
import MultiGitPlugin from '../../src/main';
import { MultiGitView } from '../../src/ui/sidebar/MultiGitView';
import { readManifest } from '../helpers/pluginManifest';
import { type App as StubApp, createStubApp, type ItemView as StubItemView, type Plugin as StubPlugin, StubElement } from '../stubs/obsidian';

const manifest = readManifest();

function createLoadedPlugin(): { app: StubApp; plugin: MultiGitPlugin; registered: StubPlugin['registered'] } {
  const app = createStubApp();
  const plugin = new MultiGitPlugin(app as unknown as App, manifest);
  plugin.load();
  return { app, plugin, registered: (plugin as unknown as StubPlugin).registered };
}

describe('MultiGitPlugin smoke test', () => {
  let app: StubApp;
  let plugin: MultiGitPlugin;
  let registered: StubPlugin['registered'];

  beforeEach(() => {
    ({ app, plugin, registered } = createLoadedPlugin());
  });

  it('registers the sidebar view type', () => {
    expect([...app.viewRegistry.viewByType.keys()]).toEqual(['multi-git-sidebar']);
    expect(VIEW_TYPE_SIDEBAR).toBe('multi-git-sidebar');
  });

  it('registers the "Open Multi Git" command as multi-git:open', () => {
    const command = app.commands.commands.get('multi-git:open');

    expect(FULL_COMMAND_ID.open).toBe('multi-git:open');
    expect(command?.name).toBe('Open Multi Git');
    expect([...app.commands.commands.keys()]).toEqual(['multi-git:open']);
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

  it('adds an (empty) settings tab', () => {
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

  it('renders an empty shell with the display name, icon and type of the view', async () => {
    await plugin.activateView();
    const view = app.workspace.getLeavesOfType(VIEW_TYPE_SIDEBAR)[0]?.view;

    expect(view?.getViewType()).toBe('multi-git-sidebar');
    expect(view?.getDisplayText()).toBe('Multi Git');
    expect(view?.getIcon()).toBe('git-branch');
    const root = (view as unknown as StubItemView).contentEl as unknown as StubElement;
    expect(root.find('mgit-root')).not.toBeNull();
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
  await new Promise((resolve) => setTimeout(resolve, 0));
}
