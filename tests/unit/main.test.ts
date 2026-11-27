// @vitest-environment jsdom
import { mkdirSync, rmSync } from 'node:fs';

import type { App } from 'obsidian';
import { beforeEach, describe, expect, it } from 'vitest';

import { FULL_COMMAND_ID, ICON_SIDEBAR, VIEW_TYPE_DIFF, VIEW_TYPE_RESOLVER, VIEW_TYPE_SIDEBAR } from '../../src/constants';
import type { GitEnvironment } from '../../src/core/git/GitEnvironment';
import MultiGitPlugin from '../../src/main';
import { MultiGitView } from '../../src/ui/sidebar/MultiGitView';
import { createFakeGitEnvironment } from '../helpers/fakeGit';
import { commitFile, createSandbox, type Sandbox, setIdentity } from '../helpers/gitFixtures';
import { readManifest } from '../helpers/pluginManifest';
import { type App as StubApp, createStubApp, type FuzzySuggestModal, type ItemView as StubItemView, Menu,Modal, Notice, type Plugin as StubPlugin, TFolder } from '../stubs/obsidian';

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

  it('registers the sidebar view type, the diff view type and the conflict resolver view type', () => {
    expect([...app.viewRegistry.viewByType.keys()]).toEqual(['multi-git-sidebar', 'multi-git-diff', 'multi-git-resolver']);
    expect(VIEW_TYPE_SIDEBAR).toBe('multi-git-sidebar');
    expect(VIEW_TYPE_DIFF).toBe('multi-git-diff');
    expect(VIEW_TYPE_RESOLVER).toBe('multi-git-resolver');
  });

  it('registers the Open, Rescan, Commit, New branch and Switch branch commands with stable ids', () => {
    expect(FULL_COMMAND_ID.open).toBe('multi-git:open');
    expect(FULL_COMMAND_ID.rescan).toBe('multi-git:rescan');
    expect(FULL_COMMAND_ID.commit).toBe('multi-git:commit');
    expect(FULL_COMMAND_ID.newBranch).toBe('multi-git:new-branch');
    expect(FULL_COMMAND_ID.switchBranch).toBe('multi-git:switch-branch');
    expect(FULL_COMMAND_ID.mergeIntoMain).toBe('multi-git:merge-into-main');
    expect(FULL_COMMAND_ID.requestReview).toBe('multi-git:request-review');
    expect(app.commands.commands.get('multi-git:open')?.name).toBe('Open Multi Git');
    expect(app.commands.commands.get('multi-git:rescan')?.name).toBe('Rescan repositories');
    expect(app.commands.commands.get('multi-git:commit')?.name).toBe('Commit');
    expect(app.commands.commands.get('multi-git:new-branch')?.name).toBe('New branch');
    expect(app.commands.commands.get('multi-git:switch-branch')?.name).toBe('Switch branch');
    expect(app.commands.commands.get('multi-git:fetch')?.name).toBe('Fetch');
    expect(app.commands.commands.get('multi-git:pull')?.name).toBe('Pull');
    expect(app.commands.commands.get('multi-git:push')?.name).toBe('Push');
    expect(app.commands.commands.get('multi-git:merge-into-main')?.name).toBe('Merge current branch into main');
    expect(app.commands.commands.get('multi-git:request-review')?.name).toBe('Request review');
    expect([...app.commands.commands.keys()].sort()).toEqual([
      'multi-git:commit',
      'multi-git:fetch',
      'multi-git:merge-into-main',
      'multi-git:new-branch',
      'multi-git:open',
      'multi-git:pull',
      'multi-git:push',
      'multi-git:request-review',
      'multi-git:rescan',
      'multi-git:switch-branch',
    ]);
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
    await until(() => Notice.shown.length > 0);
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
    await until(() => Notice.shown.length > 0);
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

describe('MultiGitPlugin: branch features', () => {
  let sandbox: Sandbox;
  let vault: string;
  let dir: string;

  beforeEach(() => {
    Notice.reset();
    Modal.reset();
    Menu.reset();
    sandbox = createSandbox();
    vault = sandbox.path('vault');
    dir = sandbox.path('vault', 'clients', 'project');
    mkdirSync(dir, { recursive: true });
    sandbox.git(dir, 'init');
    setIdentity(sandbox, dir, { name: 'Test Person', email: 'test.person@example.test' });
    commitFile(sandbox, dir, 'README.md', '# Project\n', 'Initial commit');
    sandbox.git(dir, 'branch', 'other');
  });

  async function until(condition: () => boolean, what: string): Promise<void> {
    const deadline = Date.now() + 8_000;
    while (!condition()) {
      if (Date.now() > deadline) throw new Error(`Timed out waiting for ${what}`);
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
  }

  it('shows the repository and the branch of the selected repository in the status bar', async () => {
    const { registered } = await createLoadedPlugin(vault);

    await until(() => registered.statusBarItems[0]?.textContent === 'projectmain', 'the status bar item');

    expect(registered.statusBarItems).toHaveLength(1);
    expect(registered.statusBarItems[0]?.getAttribute('aria-label')).toBe('Multi Git: project, branch main');
  });

  it('"Switch branch" opens a search over the branches and switches to the branch that is chosen', async () => {
    const { app } = await createLoadedPlugin(vault);

    app.commands.executeCommandById('multi-git:switch-branch');
    await until(() => Modal.opened.length > 0, 'the branch search');
    const search = Modal.opened.at(-1) as unknown as FuzzySuggestModal<unknown>;

    expect(search.placeholder).toBe('Switch to a branch...');
    expect(search.suggestions()).toEqual(['main (current)', 'other']);
    search.choose('other');
    await until(() => sandbox.git(dir, 'branch', '--show-current') === 'other', 'the switch');
  });

  it('"New branch" opens the dialog for the selected repository', async () => {
    const { app } = await createLoadedPlugin(vault);

    app.commands.executeCommandById('multi-git:new-branch');
    await until(() => Modal.opened.length > 0, 'the dialog');

    expect((Modal.opened.at(-1) as unknown as { titleEl: HTMLElement }).titleEl.textContent).toBe('New branch');
  });

  it('"Fetch", "Pull" and "Push" work on the selected repository and say what happened', async () => {
    const remote = sandbox.path('remote.git');
    mkdirSync(remote);
    sandbox.git(remote, 'init', '--bare', '--initial-branch=main');
    sandbox.git(dir, 'remote', 'add', 'origin', remote);
    sandbox.git(dir, 'push', '-u', 'origin', 'main');
    const { app, registered } = await createLoadedPlugin(vault);
    await until(() => registered.statusBarItems[0]?.textContent === 'projectmain', 'the repository');
    Notice.reset();

    app.commands.executeCommandById('multi-git:fetch');
    await until(() => Notice.shown.length > 0, 'the fetch notice');
    app.commands.executeCommandById('multi-git:pull');
    await until(() => Notice.shown.length > 1, 'the pull notice');
    app.commands.executeCommandById('multi-git:push');
    await until(() => Notice.shown.length > 2, 'the push notice');

    expect(Notice.shown).toEqual(['Fetched from origin.', 'Already up to date.', 'Nothing new to push.']);
  });

  it('"Fetch" on a repository without a remote says so instead of running git', async () => {
    const { app, registered } = await createLoadedPlugin(vault);
    await until(() => registered.statusBarItems[0]?.textContent === 'projectmain', 'the repository');
    Notice.reset();

    app.commands.executeCommandById('multi-git:fetch');
    await until(() => Notice.shown.length > 0, 'the notice');

    expect(Notice.shown).toEqual(['This repository has no remote.']);
  });

  it('"Commit" shows the sidebar', async () => {
    const { app } = await createLoadedPlugin(vault);

    app.commands.executeCommandById('multi-git:commit');
    await until(() => app.workspace.getLeavesOfType(VIEW_TYPE_SIDEBAR).length === 1, 'the sidebar');

    const content = (app.workspace.getLeavesOfType(VIEW_TYPE_SIDEBAR)[0]?.view as unknown as StubItemView).contentEl;
    expect(content.querySelector('[role="tab"][aria-selected="true"]')?.textContent).toContain('Changes');
  });

  it('adds "Multi Git: new branch here" to the menu of a folder in the repository, and selects that repository first', async () => {
    const other = sandbox.path('vault', 'clients', 'second');
    mkdirSync(other, { recursive: true });
    sandbox.git(other, 'init');
    setIdentity(sandbox, other, { name: 'Test Person', email: 'test.person@example.test' });
    commitFile(sandbox, other, 'README.md', '# Second\n', 'Initial commit');
    const { app } = await createLoadedPlugin(vault);

    const menu = new Menu();
    app.workspace.trigger('file-menu', menu, new TFolder('clients/second/notes'), 'file-explorer');
    expect(menu.items.map((item) => item.title)).toEqual(['Multi Git: new branch here', 'Multi Git: show in Multi Git']);
    void menu.items[0]?.callback?.();
    await until(() => Modal.opened.length > 0, 'the dialog');

    const content = (Modal.opened.at(-1) as unknown as { contentEl: HTMLElement }).contentEl;
    // The dialog is about the second repository: it has no branch called "other" to start from.
    expect(Array.from(content.querySelectorAll('select option')).map((option) => option.textContent)).toEqual(['main (default)']);
  });
});

/** Lets the promise chain that a click or command handler started run to the end. */
async function settle(): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, 50));
}

/** Polls until `condition` holds (a rescan runs git and reads folders, which takes longer on a busy machine). */
async function until(condition: () => boolean): Promise<void> {
  const deadline = Date.now() + 10_000;
  while (!condition() && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 20));
}
