// @vitest-environment jsdom
import type { Plugin as ObsidianPlugin, TFile } from 'obsidian';
import { beforeEach, describe, expect, it } from 'vitest';

import { createConflictNotice, registerConflictNotice } from '../../../src/ui/integration/conflictNotice';
import type { NoticeAction } from '../../../src/ui/integration/SyncActions';
import { fakeRepo } from '../../helpers/fakeStore';
import { createStubApp, Plugin, type PluginManifest } from '../../stubs/obsidian';

const file = (path: string): Pick<TFile, 'path' | 'name'> => ({ path, name: path.split('/').pop() ?? path });
const settle = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));

describe('the notice when a conflicted note is opened in the editor (functional plan 10.2)', () => {
  let conflicted: Set<string>;
  let notices: { message: string; actions: NoticeAction[] }[];
  let opened: string[];
  let time: number;
  let handle: (file: Pick<TFile, 'path' | 'name'> | null) => Promise<void>;

  beforeEach(() => {
    conflicted = new Set(['clients/acme\0notes/plan.md']);
    notices = [];
    opened = [];
    time = 1_000;
    handle = createConflictNotice({
      store: { repos: [fakeRepo('clients/acme'), fakeRepo('other')], getMergeState: () => null },
      conflicts: { isConflicted: (repoId, path) => Promise.resolve(conflicted.has(`${repoId}\0${path}`)) },
      notifyWithActions: (message, actions) => {
        notices.push({ message, actions });
      },
      open: (repoId, path) => {
        opened.push(`${repoId}:${path}`);
      },
      now: () => time,
    });
  });

  it('shows a notice with the button "Resolve with Multi Git", which opens the resolver for that file', async () => {
    await handle(file('clients/acme/notes/plan.md'));

    expect(notices).toHaveLength(1);
    expect(notices[0]?.message).toBe('plan.md has a conflict: you and someone else changed the same part.');
    expect(notices[0]?.actions.map((action) => action.label)).toEqual(['Resolve with Multi Git']);
    notices[0]?.actions[0]?.onClick();
    expect(opened).toEqual(['clients/acme:notes/plan.md']);
  });

  it('says nothing for a note without a conflict, a note outside every repository, or no note at all', async () => {
    await handle(file('clients/acme/notes/other.md'));
    await handle(file('somewhere/else.md'));
    await handle(null);

    expect(notices).toEqual([]);
  });

  it('does not stack the same notice when the note is opened again and again, but reminds the user later', async () => {
    await handle(file('clients/acme/notes/plan.md'));
    time += 5_000;
    await handle(file('clients/acme/notes/plan.md'));
    expect(notices).toHaveLength(1);

    time += 60_000;
    await handle(file('clients/acme/notes/plan.md'));
    expect(notices).toHaveLength(2);
  });

  it('stays quiet when git cannot answer', async () => {
    const broken = createConflictNotice({
      store: { repos: [fakeRepo('clients/acme')], getMergeState: () => null },
      conflicts: { isConflicted: () => Promise.reject(new Error('no git')) },
      notifyWithActions: (message, actions) => {
        notices.push({ message, actions });
      },
      open: () => undefined,
    });

    await broken(file('clients/acme/notes/plan.md'));

    expect(notices).toEqual([]);
  });

  it('listens to the file-open event of Obsidian', async () => {
    const app = createStubApp();
    const manifest: PluginManifest = { id: 'multi-git', name: 'Multi Git', version: '0.1.0', minAppVersion: '1.0.0', description: '' };
    class TestPlugin extends Plugin {}
    const plugin = new TestPlugin(app, manifest);
    plugin.load();

    registerConflictNotice(plugin as unknown as ObsidianPlugin, {
      store: { repos: [fakeRepo('clients/acme')], getMergeState: () => null },
      conflicts: { isConflicted: () => Promise.resolve(true) },
      notifyWithActions: (message, actions) => {
        notices.push({ message, actions });
      },
      open: () => undefined,
    });
    app.workspace.trigger('file-open', file('clients/acme/notes/plan.md'));
    await settle();

    expect(notices).toHaveLength(1);

    plugin.unload();
    app.workspace.trigger('file-open', file('clients/acme/notes/other.md'));
    await settle();
    expect(notices).toHaveLength(1);
  });
});
