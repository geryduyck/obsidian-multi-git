// @vitest-environment jsdom
import type { Plugin } from 'obsidian';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import type { GitCommandRunner } from '../../../src/core/git/GitRunner';
import type { Scheduler } from '../../../src/shared/scheduler';
import { registerRefreshTriggers } from '../../../src/ui/integration/refreshTriggers';
import { createFakeStore, fakeRepo, type FakeStore, mainOnlySnapshot } from '../../helpers/fakeStore';
import { createStubApp, installObsidianDomHelpers, Plugin as StubPlugin, TFile, TFolder } from '../../stubs/obsidian';

class Plain extends StubPlugin {}

describe('registerRefreshTriggers (technical plan 3.9)', () => {
  let tasks: { callback: () => void; cancelled: boolean }[];
  let statusReads: number;
  let headReads: number;
  let branchReads: number;
  let scans: number;
  let fake: FakeStore;
  let app: ReturnType<typeof createStubApp>;
  let plugin: StubPlugin;

  const scheduler: Scheduler = {
    schedule(callback) {
      const task = { callback, cancelled: false };
      tasks.push(task);
      return () => {
        task.cancelled = true;
      };
    },
  };

  beforeEach(async () => {
    installObsidianDomHelpers();
    tasks = [];
    statusReads = 0;
    headReads = 0;
    branchReads = 0;
    scans = 0;
    const counting = (id: string): GitCommandRunner => ({
      raw: () => Promise.resolve(''),
      read: (args) => {
        if (args[0] === 'remote') return Promise.resolve('origin\n');
        if (args[0] === 'rev-parse' || args[0] === 'symbolic-ref') {
          headReads += 1;
          return Promise.resolve(args[0] === 'symbolic-ref' ? 'refs/heads/main' : '1111111111111111111111111111111111111111');
        }
        if (args.includes('-z')) {
          statusReads += 1;
          return Promise.resolve(`# branch.oid 1111111111111111111111111111111111111111\0# branch.head main\0`);
        }
        return Promise.resolve(id);
      },
    });
    fake = createFakeStore([fakeRepo('clients/acme'), fakeRepo('clients/beta')], {
      scheduler,
      discover: () => {
        scans += 1;
        return Promise.resolve({ status: 'ok', repos: [fakeRepo('clients/acme'), fakeRepo('clients/beta')] });
      },
      createRunner: (info) => counting(info.id),
      loadBranches: () => {
        branchReads += 1;
        return Promise.resolve(mainOnlySnapshot());
      },
    });
    await fake.store.rescan();
    await fake.store.refreshSelected();
    statusReads = 0;
    branchReads = 0;
    scans = 0;

    app = createStubApp();
    plugin = new Plain(app, { id: 'multi-git', name: 'Multi Git', version: '0', minAppVersion: '0', description: '' });
    // Only a loaded plugin runs its cleanups when it unloads.
    plugin.load();
    registerRefreshTriggers(plugin as unknown as Plugin, fake.store);
  });

  afterEach(() => {
    plugin.unload();
  });

  const scheduled = (): number => tasks.filter((task) => !task.cancelled).length;
  const flush = async (): Promise<void> => {
    for (const task of tasks.splice(0)) if (!task.cancelled) task.callback();
    await new Promise((resolve) => setTimeout(resolve, 0));
  };

  it.each(['modify', 'create', 'delete'])('schedules a status read when a file of the selected repository gets a "%s" event', async (event) => {
    app.vault.trigger(event, new TFile('clients/acme/notes/plan.md'));

    expect(scheduled()).toBe(1);
    expect(statusReads).toBe(0);
    await flush();
    expect(statusReads).toBe(1);
  });

  it('schedules one read for a burst of events', () => {
    for (let i = 0; i < 10; i += 1) app.vault.trigger('modify', new TFile(`clients/acme/note-${i}.md`));

    expect(scheduled()).toBe(1);
  });

  it('ignores files of other repositories and files outside every repository', () => {
    app.vault.trigger('modify', new TFile('clients/beta/notes/plan.md'));
    app.vault.trigger('modify', new TFile('scratch.md'));
    app.vault.trigger('create', new TFile('clients/acme-two/x.md'));

    expect(scheduled()).toBe(0);
  });

  it('looks at both paths of a rename, so moving a note into the repository counts', () => {
    app.vault.trigger('rename', new TFile('clients/acme/moved.md'), 'clients/beta/moved.md');
    expect(scheduled()).toBe(1);
    tasks.length = 0;

    app.vault.trigger('rename', new TFile('elsewhere/moved.md'), 'clients/acme/was-here.md');
    expect(scheduled()).toBe(1);
  });

  it.each([
    ['deleted', (): void => app.vault.trigger('delete', new TFolder('clients/beta'))],
    ['renamed', (): void => app.vault.trigger('rename', new TFolder('clients/beta-moved'), 'clients/beta')],
    ['deleted with the folder that holds it', (): void => app.vault.trigger('delete', new TFolder('clients'))],
  ])('C1: schedules one rescan when the folder of a repository is %s, without anybody pressing "Rescan"', async (_name, act) => {
    act();
    act();

    expect(scheduled()).toBe(1);
    expect(scans).toBe(0);
    await flush();
    expect(scans).toBe(1);
  });

  it('C1: does not rescan for notes and folders that are no repository', async () => {
    app.vault.trigger('delete', new TFile('clients/acme/notes/plan.md'));
    app.vault.trigger('delete', new TFolder('clients/acme/notes'));
    app.vault.trigger('rename', new TFolder('elsewhere/new'), 'elsewhere/old');
    app.vault.trigger('delete', new TFolder('clients/acme-two'));
    await flush();

    expect(scans).toBe(0);
  });

  it('follows the selection', async () => {
    fake.store.select('clients/beta');

    app.vault.trigger('modify', new TFile('clients/acme/a.md'));
    expect(scheduled()).toBe(0);
    app.vault.trigger('modify', new TFile('clients/beta/b.md'));
    expect(scheduled()).toBe(1);
  });

  it('checks HEAD when the window gets the focus, and reads the status only when it moved', async () => {
    window.dispatchEvent(new Event('focus'));
    await new Promise((resolve) => setTimeout(resolve, 10));

    expect(headReads).toBeGreaterThan(0);
    expect(statusReads).toBe(0);
  });

  it('reads the branches again on focus when HEAD did not move: a branch made in a terminal does not move it', async () => {
    window.dispatchEvent(new Event('focus'));
    await new Promise((resolve) => setTimeout(resolve, 10));

    expect(branchReads).toBe(1);
  });

  it('stops listening when the plugin unloads', () => {
    plugin.unload();

    app.vault.trigger('modify', new TFile('clients/acme/a.md'));

    expect(scheduled()).toBe(0);
  });
});
