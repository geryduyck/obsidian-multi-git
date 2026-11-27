// @vitest-environment jsdom
import type { Plugin } from 'obsidian';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { registerFolderMenu } from '../../../src/ui/integration/folderMenu';
import { StatusBarItem } from '../../../src/ui/integration/StatusBarItem';
import { createFakeStore, fakeRepo, type FakeStore, statusOutput } from '../../helpers/fakeStore';
import { createStubApp, installObsidianDomHelpers, Menu, Plugin as StubPlugin, TFile, TFolder } from '../../stubs/obsidian';

const settle = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));

/** A plugin that does nothing: the folder menu only needs its app and its event registration. */
class TestPlugin extends StubPlugin {}

describe('StatusBarItem (functional plan 13)', () => {
  let el: HTMLElement;
  let item: StatusBarItem | null = null;

  beforeEach(() => {
    installObsidianDomHelpers();
    el = document.createElement('div');
    document.body.appendChild(el);
  });

  afterEach(() => {
    item?.destroy();
    item = null;
    el.remove();
  });

  async function mount(options: { activePath?: string | null; colours?: Record<string, string> } = {}): Promise<{ fake: FakeStore; opened: number[]; active: { path: string | null } }> {
    const fake = createFakeStore([fakeRepo('clients/acme'), fakeRepo('clients/beta')]);
    fake.status.set('clients/acme', statusOutput('feature/intro'));
    fake.status.set('clients/beta', statusOutput('develop'));
    await fake.store.rescan();
    await fake.store.refreshSelected();
    const opened: number[] = [];
    const active = { path: options.activePath ?? null };
    item = new StatusBarItem(el, {
      store: fake.store,
      colourOf: (_id, branch) => (branch === null ? null : (options.colours?.[branch] ?? null)),
      getActivePath: () => active.path,
      onOpen: () => opened.push(1),
    });
    return { fake, opened, active };
  }

  const repoText = (): string => el.querySelector('.mgit-status__repo')?.textContent ?? '';
  const branchText = (): string => el.querySelector('.mgit-status__branch')?.textContent ?? '';
  const dotColour = (): string => el.querySelector<HTMLElement>('.mgit-dot')?.style.getPropertyValue('--mgit-branch-colour') ?? '';

  it('shows the selected repository and its coloured branch when no note is open', async () => {
    await mount({ colours: { 'feature/intro': '#3b82f6' } });

    expect(repoText()).toBe('acme');
    expect(branchText()).toBe('feature/intro');
    expect(dotColour()).toBe('#3b82f6');
    expect(el.getAttribute('aria-label')).toBe('Multi Git: acme, branch feature/intro');
    expect(el.hidden || el.classList.contains('mgit-hidden')).toBe(false);
  });

  it('shows the repository that contains the open note, also when it is not the selected one', async () => {
    const { fake } = await mount({ activePath: 'clients/beta/notes/plan.md' });
    await settle();

    expect(repoText()).toBe('beta');
    expect(branchText()).toBe('develop');
    expect(fake.store.selectedRepoId).toBe('clients/acme');
  });

  it('falls back to the selected repository when the note is outside every repository, and follows the open note', async () => {
    const { active } = await mount({ activePath: 'elsewhere/note.md' });
    expect(repoText()).toBe('acme');

    active.path = 'clients/beta/x.md';
    item?.update();
    await settle();
    expect(repoText()).toBe('beta');
  });

  it('follows the branch of the repository when it changes', async () => {
    const { fake } = await mount();

    fake.status.set('clients/acme', statusOutput('main'));
    await fake.store.refreshStatus('clients/acme');

    expect(branchText()).toBe('main');
  });

  it('opens the sidebar when it is clicked or activated with the keyboard', async () => {
    const { opened } = await mount();

    el.click();
    el.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));

    expect(opened).toHaveLength(2);
    expect(el.getAttribute('role')).toBe('button');
    expect(el.getAttribute('tabindex')).toBe('0');
  });

  it('is hidden while there is no repository', async () => {
    const fake = createFakeStore([]);
    await fake.store.rescan();
    item = new StatusBarItem(el, { store: fake.store, colourOf: () => null, getActivePath: () => null, onOpen: () => undefined });

    expect(el.classList.contains('mgit-hidden')).toBe(true);
    expect(el.textContent).toBe('');
  });
});

describe('the file explorer menu (functional plan 13)', () => {
  beforeEach(() => {
    installObsidianDomHelpers();
    Menu.reset();
  });

  async function register(): Promise<{ app: ReturnType<typeof createStubApp>; fake: FakeStore; calls: string[] }> {
    const fake = createFakeStore([fakeRepo('clients/acme'), fakeRepo('clients/beta')]);
    await fake.store.rescan();
    const app = createStubApp();
    const calls: string[] = [];
    const plugin = new TestPlugin(app, { id: 'multi-git', name: 'Multi Git', version: '0', minAppVersion: '1', description: '' }) as unknown as Plugin;
    registerFolderMenu(plugin, fake.store, {
      newBranch: (repoId) => calls.push(`new-branch:${repoId}`),
      show: (repoId) => calls.push(`show:${repoId}`),
    });
    return { app, fake, calls };
  }

  function openMenu(app: ReturnType<typeof createStubApp>, file: TFolder | TFile): Menu {
    const menu = new Menu();
    (app as unknown as { workspace: { trigger(name: string, ...args: unknown[]): void } }).workspace.trigger('file-menu', menu, file, 'file-explorer');
    return menu;
  }

  it('adds "Multi Git: new branch here" and "Multi Git: show in Multi Git" to a folder inside a repository', async () => {
    const { app } = await register();

    const menu = openMenu(app, new TFolder('clients/beta/notes'));

    expect(menu.items.map((item) => item.title)).toEqual(['Multi Git: new branch here', 'Multi Git: show in Multi Git']);
  });

  it('works for the repository folder itself', async () => {
    const { app } = await register();

    expect(openMenu(app, new TFolder('clients/acme')).items).toHaveLength(2);
  });

  it('passes the repository that contains the folder, not the selected one', async () => {
    const { app, calls } = await register();
    const menu = openMenu(app, new TFolder('clients/beta/notes/deep'));

    void menu.items[0]?.callback?.();
    void menu.items[1]?.callback?.();

    expect(calls).toEqual(['new-branch:clients/beta', 'show:clients/beta']);
  });

  it('adds nothing for a folder outside every repository, and nothing for a file', async () => {
    const { app } = await register();

    expect(openMenu(app, new TFolder('somewhere/else')).items).toEqual([]);
    expect(openMenu(app, new TFile('clients/acme/note.md')).items).toEqual([]);
  });
});
