// @vitest-environment jsdom
import type { App } from 'obsidian';
import { describe, expect, it } from 'vitest';

import { VIEW_TYPE_SIDEBAR } from '../../src/constants';
import MultiGitPlugin from '../../src/main';
import { readManifest } from '../helpers/pluginManifest';
import { type App as StubApp, createStubApp, installObsidianDomHelpers, type ItemView as StubItemView } from '../stubs/obsidian';

const manifest = readManifest();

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
    const app: StubApp = createStubApp();
    const plugin = new MultiGitPlugin(app as unknown as App, manifest);
    plugin.load();

    await plugin.activateView();

    const view = app.workspace.getLeavesOfType(VIEW_TYPE_SIDEBAR)[0]?.view as unknown as StubItemView;
    const root = view.contentEl.querySelector('.mgit-root');
    expect(root).not.toBeNull();
    expect(root?.querySelector('.mgit-placeholder')?.textContent).toBe('Your repositories will appear here.');
  });
});
