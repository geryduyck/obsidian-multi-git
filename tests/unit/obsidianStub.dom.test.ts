// @vitest-environment jsdom
import type { App } from 'obsidian';
import { describe, expect, it } from 'vitest';

import { VIEW_TYPE_SIDEBAR } from '../../src/constants';
import type { GitEnvironment } from '../../src/core/git/GitEnvironment';
import MultiGitPlugin from '../../src/main';
import { createFakeGitEnvironment } from '../helpers/fakeGit';
import { createSandbox } from '../helpers/gitFixtures';
import { readManifest } from '../helpers/pluginManifest';
import {
  type App as StubApp,
  createStubApp,
  installObsidianDomHelpers,
  type ItemView as StubItemView,
  type Plugin as StubPlugin,
} from '../stubs/obsidian';

const manifest = readManifest();

class TestPlugin extends MultiGitPlugin {
  protected override createEnvironment(): GitEnvironment {
    return createFakeGitEnvironment();
  }
}

describe('obsidian stub (jsdom environment)', () => {
  it('patches real elements with the Obsidian helpers, and can do so repeatedly', () => {
    installObsidianDomHelpers();
    installObsidianDomHelpers();

    const root = document.createElement('div');
    const item = root.createDiv({ cls: 'item selected', text: 'One', attr: { role: 'option' } });
    item.createSpan({ cls: 'badge', text: '2' });
    item.toggleClass('selected', false);
    item.addClass('x');
    item.setAttr('aria-selected', true);

    expect(root.querySelector('.item')).toBe(item);
    expect(item.classList.contains('selected')).toBe(false);
    expect(item.hasClass('x')).toBe(true);
    expect(item.getAttribute('role')).toBe('option');
    expect(item.getAttribute('aria-selected')).toBe('true');
    expect(item.textContent).toBe('One2');

    root.empty();
    expect(root.childElementCount).toBe(0);
  });

  it('renders the Multi Git view into a real DOM', async () => {
    const sandbox = createSandbox();
    const app: StubApp = createStubApp(sandbox.root);
    const plugin = new TestPlugin(app as unknown as App, manifest);
    plugin.load();
    await (plugin as unknown as StubPlugin).loadResult;
    await plugin.initialScan;

    await plugin.activateView();

    const view = app.workspace.getLeavesOfType(VIEW_TYPE_SIDEBAR)[0]?.view as unknown as StubItemView;
    const root = view.contentEl.querySelector('.mgit-root');
    expect(root).not.toBeNull();
    expect(root?.querySelector('.mgit-state')?.textContent).toContain('No repositories found in this vault');
  });

  it('applies CSS custom properties through setCssProps and removes them again with an empty value', () => {
    installObsidianDomHelpers();
    const dot = document.createElement('span');

    dot.setCssProps({ '--mgit-branch-colour': '#3b82f6' });
    expect(dot.style.getPropertyValue('--mgit-branch-colour')).toBe('#3b82f6');

    dot.setCssProps({ '--mgit-branch-colour': '' });
    expect(dot.style.getPropertyValue('--mgit-branch-colour')).toBe('');
  });

  it('creates SVG elements in the SVG namespace, nested, with classes and attributes, and lets them take CSS custom properties', () => {
    installObsidianDomHelpers();
    const holder = document.createElement('div');

    const svg = holder.createSvg('svg', { cls: ['graph', 'wide'], attr: { width: 14, 'aria-hidden': 'true', missing: null } });
    const path = svg.createSvg('path', 'edge');
    path.setCssProps({ '--mgit-branch-colour': '#3b82f6' });

    expect(svg.namespaceURI).toBe('http://www.w3.org/2000/svg');
    expect(svg.parentElement).toBe(holder);
    expect(svg.getAttribute('class')).toBe('graph wide');
    expect(svg.getAttribute('width')).toBe('14');
    expect(svg.hasAttribute('missing')).toBe(false);
    expect(path.parentNode).toBe(svg);
    expect(path.getAttribute('class')).toBe('edge');
    expect(path.style.getPropertyValue('--mgit-branch-colour')).toBe('#3b82f6');
  });
});
