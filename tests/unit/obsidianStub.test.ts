import { beforeEach, describe, expect, it, vi } from 'vitest';

import {
  App,
  Component,
  Events,
  FileSystemAdapter,
  Modal,
  normalizePath,
  Notice,
  Plugin,
  StubElement,
} from '../stubs/obsidian';

describe('obsidian stub (node environment)', () => {
  describe('Events', () => {
    it('calls listeners with the arguments and stops after off and offref', () => {
      const events = new Events();
      const first = vi.fn();
      const second = vi.fn();
      events.on('change', first);
      const ref = events.on('change', second);

      events.trigger('change', 'a', 1);
      events.off('change', first);
      events.offref(ref);
      events.trigger('change', 'b');

      expect(first).toHaveBeenCalledTimes(1);
      expect(first).toHaveBeenCalledWith('a', 1);
      expect(second).toHaveBeenCalledTimes(1);
    });
  });

  describe('Component', () => {
    it('runs onload once, then cleanups, children and onunload on unload', () => {
      const order: string[] = [];
      class Child extends Component {
        override onunload(): void {
          order.push('child unloaded');
        }
      }
      class Parent extends Component {
        override onload(): void {
          order.push('onload');
          this.addChild(new Child());
          this.register(() => order.push('cleanup'));
        }
        override onunload(): void {
          order.push('onunload');
        }
      }
      const parent = new Parent();

      parent.load();
      parent.load();
      parent.unload();
      parent.unload();

      expect(order).toEqual(['onload', 'child unloaded', 'cleanup', 'onunload']);
    });

    it('detaches events registered with registerEvent on unload', () => {
      const events = new Events();
      const callback = vi.fn();
      const component = new Component();
      component.load();
      component.registerEvent(events.on('x', callback));

      events.trigger('x');
      component.unload();
      events.trigger('x');

      expect(callback).toHaveBeenCalledTimes(1);
    });
  });

  describe('Plugin', () => {
    class TestPlugin extends Plugin {}
    const manifest = { id: 'demo', name: 'Demo', version: '1.0.0', minAppVersion: '1.0.0', description: '' };
    let app: App;
    let plugin: TestPlugin;

    beforeEach(() => {
      app = new App();
      plugin = new TestPlugin(app, manifest);
    });

    it('prefixes command ids with the plugin id and can run them by id', () => {
      const callback = vi.fn();
      plugin.addCommand({ id: 'go', name: 'Go', callback });

      expect(app.commands.commands.has('demo:go')).toBe(true);
      expect(app.commands.executeCommandById('demo:go')).toBe(true);
      expect(app.commands.executeCommandById('demo:missing')).toBe(false);
      expect(callback).toHaveBeenCalledTimes(1);
    });

    it('honours checkCallback: hidden commands do not run', () => {
      const run = vi.fn();
      plugin.addCommand({
        id: 'maybe',
        name: 'Maybe',
        checkCallback: (checking) => {
          if (!checking) run();
          return false;
        },
      });

      expect(app.commands.executeCommandById('demo:maybe')).toBe(false);
      expect(run).not.toHaveBeenCalled();
    });

    it('removes commands and views when the plugin unloads', () => {
      plugin.addCommand({ id: 'go', name: 'Go' });
      plugin.registerView('demo-view', () => {
        throw new Error('not created in this test');
      });
      plugin.load();

      plugin.unload();

      expect(app.commands.commands.size).toBe(0);
      expect(app.viewRegistry.viewByType.size).toBe(0);
    });

    it('stores data as JSON, so loaded data is a copy', async () => {
      expect(await plugin.loadData()).toBeNull();

      const saved = { version: 1, nested: { a: [1, 2] } };
      await plugin.saveData(saved);
      const loaded = await plugin.loadData();

      expect(loaded).toEqual(saved);
      expect(loaded).not.toBe(saved);
    });
  });

  describe('Workspace', () => {
    it('rejects a view state for a type nobody registered', async () => {
      const app = new App();
      const leaf = app.workspace.getRightLeaf(false);

      await expect(leaf?.setViewState({ type: 'unknown' })).rejects.toThrow('No view registered for type "unknown"');
    });

    it('calls onLayoutReady callbacks straight away', () => {
      const ready = vi.fn();
      new App().workspace.onLayoutReady(ready);
      expect(ready).toHaveBeenCalledTimes(1);
    });
  });

  describe('Vault', () => {
    it('exposes the base path through the file system adapter', () => {
      const app = new App('/some/vault');
      expect(app.vault.adapter).toBeInstanceOf(FileSystemAdapter);
      expect(app.vault.adapter.getBasePath()).toBe('/some/vault');
    });

    it('normalises paths like Obsidian does', () => {
      expect(normalizePath('\\a\\\\b//c/')).toBe('a/b/c');
      expect(normalizePath('/')).toBe('/');
    });
  });

  describe('Notice and Modal', () => {
    beforeEach(() => {
      Notice.reset();
    });

    it('records notices', () => {
      new Notice('Saved');
      expect(Notice.shown).toEqual(['Saved']);
    });

    it('opens and closes a modal once', () => {
      const calls: string[] = [];
      class Demo extends Modal {
        override onOpen(): void {
          calls.push('open');
        }
        override onClose(): void {
          calls.push('close');
        }
      }
      const modal = new Demo(new App());

      modal.open();
      modal.close();
      modal.close();

      expect(calls).toEqual(['open', 'close']);
    });
  });

  describe('StubElement', () => {
    it('builds a tree with the Obsidian helpers', () => {
      const root = new StubElement();
      const row = root.createDiv({ cls: ['row', 'active'], text: 'Hello', attr: { role: 'listitem', hidden: null } });
      row.createSpan({ text: 'World' });
      row.toggleClass('active', false);
      row.addClass('extra');
      row.setAttr('aria-label', 'Row');

      expect(row.hasClass('row')).toBe(true);
      expect(row.hasClass('active')).toBe(false);
      expect(row.hasClass('extra')).toBe(true);
      expect(row.attributes.get('role')).toBe('listitem');
      expect(row.attributes.has('hidden')).toBe(false);
      expect(row.attributes.get('aria-label')).toBe('Row');
      expect(root.getText()).toBe('Hello World');
      expect(root.find('row')).toBe(row);
      expect(root.find('missing')).toBeNull();

      root.empty();
      expect(root.children).toHaveLength(0);
    });
  });
});
