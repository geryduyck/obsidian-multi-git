// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { PopoverGroup } from '../../../src/shared/PopoverGroup';
import { FILTER_THRESHOLD, RepoSelector } from '../../../src/ui/sidebar/RepoSelector';
import { createFakeStore, fakeRepo, type FakeStore, statusOutput } from '../../helpers/fakeStore';
import { installObsidianDomHelpers } from '../../stubs/obsidian';

const settle = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));

function press(target: Element, key: string, options: KeyboardEventInit = {}): KeyboardEvent {
  const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...options });
  target.dispatchEvent(event);
  return event;
}

describe('RepoSelector', () => {
  let container: HTMLElement;
  let selector: RepoSelector | null = null;
  let fake: FakeStore;

  beforeEach(() => {
    installObsidianDomHelpers();
    container = document.createElement('div');
    document.body.appendChild(container);
  });

  afterEach(() => {
    selector?.destroy();
    selector = null;
    container.remove();
  });

  async function open(repoNames: string[]): Promise<{ chip: HTMLButtonElement; options: () => HTMLElement[]; focused: () => string | undefined }> {
    fake = createFakeStore(repoNames.map(fakeRepo));
    await fake.store.rescan();
    selector = new RepoSelector(container, fake.store, new PopoverGroup());
    const chip = container.querySelector<HTMLButtonElement>('.mgit-chip') as HTMLButtonElement;
    return {
      chip,
      options: () => Array.from(container.querySelectorAll<HTMLElement>('[role="option"]')),
      focused: () => (document.activeElement as HTMLElement | null)?.dataset.repoId,
    };
  }

  it('shows the selected repository on the chip: name, muted path, and a popup that is closed', async () => {
    const { chip } = await open(['clients/acme', 'clients/beta']);

    expect(chip.querySelector('.mgit-chip__label')?.textContent).toBe('acme');
    expect(chip.querySelector('.mgit-chip__detail')?.textContent).toBe('clients/acme');
    expect(chip.getAttribute('aria-haspopup')).toBe('listbox');
    expect(chip.getAttribute('aria-expanded')).toBe('false');
    expect(container.querySelector('.mgit-popover')?.hasAttribute('hidden')).toBe(true);
  });

  it('opens a listbox with one option per repository, the selected one focused, branch and dirty dot included', async () => {
    const { chip, options, focused } = await open(['alpha', 'beta', 'gamma']);
    fake.status.set('beta', statusOutput('feature/intro', true));
    fake.store.select('beta');

    chip.click();
    await settle();

    expect(chip.getAttribute('aria-expanded')).toBe('true');
    const list = container.querySelector('[role="listbox"]');
    expect(list).not.toBeNull();
    expect(chip.getAttribute('aria-controls')).toBe(list?.id);
    expect(options().map((option) => option.dataset.repoId)).toEqual(['alpha', 'beta', 'gamma']);
    expect(options().map((option) => option.getAttribute('aria-selected'))).toEqual(['false', 'true', 'false']);
    expect(focused()).toBe('beta');

    const beta = options()[1] as HTMLElement;
    expect(beta.querySelector('.mgit-option__name')?.textContent).toBe('beta');
    expect(beta.querySelector('.mgit-option__path')?.textContent).toBe('beta');
    expect(beta.querySelector('.mgit-option__branch')?.textContent).toBe('feature/intro');
    expect(beta.querySelector('.mgit-dirty')?.getAttribute('aria-label')).toBe('Has uncommitted changes');
    expect(options()[0]?.querySelector('.mgit-dirty')).toBeNull();
    expect(options()[0]?.querySelector('.mgit-option__branch')?.textContent).toBe('main');
  });

  it('draws the dot of each repository in the colour of its current branch, main in the neutral colour', async () => {
    fake = createFakeStore(['alpha', 'beta'].map(fakeRepo));
    fake.status.set('beta', statusOutput('feature/intro'));
    await fake.store.rescan();
    selector = new RepoSelector(container, fake.store, new PopoverGroup(), (_repoId, branch) => (branch === 'feature/intro' ? '#3b82f6' : null));
    const chip = container.querySelector<HTMLButtonElement>('.mgit-chip') as HTMLButtonElement;

    chip.click();
    await settle();

    const dots = Array.from(container.querySelectorAll<HTMLElement>('[role="option"] .mgit-dot')).map((dot) => dot.style.getPropertyValue('--mgit-branch-colour'));
    expect(dots).toEqual(['', '#3b82f6']);
  });

  it('moves with the arrow keys, wraps around at both ends, and jumps with Home and End', async () => {
    const { chip, focused } = await open(['alpha', 'beta', 'gamma']);
    chip.click();
    await settle();
    expect(focused()).toBe('alpha');

    const key = (name: string): void => {
      press(document.activeElement as Element, name);
    };
    key('ArrowDown');
    expect(focused()).toBe('beta');
    key('ArrowDown');
    key('ArrowDown');
    expect(focused()).toBe('alpha');
    key('ArrowUp');
    expect(focused()).toBe('gamma');
    key('Home');
    expect(focused()).toBe('alpha');
    key('End');
    expect(focused()).toBe('gamma');
  });

  it('picks the focused repository with Enter, closes, returns the focus to the chip and updates it', async () => {
    const { chip, focused } = await open(['alpha', 'beta', 'gamma']);
    chip.click();
    await settle();
    press(document.activeElement as Element, 'ArrowDown');
    expect(focused()).toBe('beta');

    press(document.activeElement as Element, 'Enter');

    expect(fake.store.selectedRepoId).toBe('beta');
    expect(chip.getAttribute('aria-expanded')).toBe('false');
    expect(document.activeElement).toBe(chip);
    expect(chip.querySelector('.mgit-chip__label')?.textContent).toBe('beta');
  });

  it('picks with Space and with a click as well', async () => {
    const { chip, options } = await open(['alpha', 'beta', 'gamma']);
    chip.click();
    await settle();
    press(document.activeElement as Element, 'End');
    press(document.activeElement as Element, ' ');
    expect(fake.store.selectedRepoId).toBe('gamma');

    chip.click();
    await settle();
    options()[0]?.click();
    expect(fake.store.selectedRepoId).toBe('alpha');
  });

  it('closes with Escape and gives the focus back to the chip, without changing the selection', async () => {
    const { chip } = await open(['alpha', 'beta']);
    chip.click();
    await settle();

    const event = press(document.activeElement as Element, 'Escape');

    expect(event.defaultPrevented).toBe(true);
    expect(chip.getAttribute('aria-expanded')).toBe('false');
    expect(document.activeElement).toBe(chip);
    expect(fake.store.selectedRepoId).toBe('alpha');
  });

  it('closes when the user clicks somewhere else', async () => {
    const { chip } = await open(['alpha', 'beta']);
    chip.click();
    await settle();

    document.body.dispatchEvent(new Event('pointerdown', { bubbles: true }));

    expect(chip.getAttribute('aria-expanded')).toBe('false');
  });

  it('opens from the keyboard with the arrow keys on the chip: Down on the selected one, Up on the last one', async () => {
    const { chip, focused } = await open(['alpha', 'beta', 'gamma']);

    press(chip, 'ArrowDown');
    await settle();
    expect(chip.getAttribute('aria-expanded')).toBe('true');
    expect(focused()).toBe('alpha');

    press(document.activeElement as Element, 'Escape');
    press(chip, 'ArrowUp');
    await settle();
    expect(focused()).toBe('gamma');
  });

  it('has no filter field up to seven repositories, and a filter field above that', async () => {
    const seven = Array.from({ length: FILTER_THRESHOLD }, (_, i) => `repo-${i}`);
    await open(seven);
    expect(container.querySelector('.mgit-popover__filter')).toBeNull();
    selector?.destroy();

    await open([...seven, 'repo-7']);
    expect(container.querySelector('.mgit-popover__filter')).not.toBeNull();
  });

  describe('with a filter field (more than seven repositories)', () => {
    const names = ['clients/acme', 'clients/beta', 'internal/wiki', 'internal/tools', 'personal', 'sandbox', 'archive/2023', 'archive/2024'];

    function filterField(): HTMLInputElement {
      return container.querySelector<HTMLInputElement>('.mgit-popover__filter') as HTMLInputElement;
    }

    function type(text: string): void {
      const field = filterField();
      field.value = text;
      field.dispatchEvent(new Event('input', { bubbles: true }));
    }

    it('puts the focus in the filter field, filters by name and path as you type, and says when nothing matches', async () => {
      const { chip, options } = await open(names);
      chip.click();
      await settle();
      expect(document.activeElement).toBe(filterField());

      type('arch');
      expect(options().map((option) => option.dataset.repoId)).toEqual(['archive/2023', 'archive/2024']);

      type('WIKI');
      expect(options().map((option) => option.dataset.repoId)).toEqual(['internal/wiki']);

      type('zzz');
      expect(options()).toEqual([]);
      expect(container.querySelector('.mgit-list__empty')?.textContent).toBe('No repositories match.');
    });

    it('moves from the field into the list with Down: to the selected entry when it is shown, otherwise to the first match', async () => {
      const { chip, focused } = await open(names);
      chip.click();
      await settle();

      type('internal');
      press(filterField(), 'ArrowDown');
      expect(focused()).toBe('internal/wiki');

      filterField().focus();
      type('clients');
      press(filterField(), 'ArrowDown');
      expect(focused()).toBe('clients/acme');

      filterField().focus();
      press(filterField(), 'ArrowUp');
      expect(focused()).toBe('clients/beta');
    });

    it('picks the first match when Enter is pressed in the field', async () => {
      const { chip } = await open(names);
      chip.click();
      await settle();
      type('tools');

      press(filterField(), 'Enter');

      expect(fake.store.selectedRepoId).toBe('internal/tools');
      expect(chip.getAttribute('aria-expanded')).toBe('false');
    });

    it('starts again with an empty filter each time it opens', async () => {
      const { chip, options } = await open(names);
      chip.click();
      await settle();
      type('arch');
      press(document.activeElement as Element, 'Escape');

      chip.click();
      await settle();

      expect(filterField().value).toBe('');
      expect(options()).toHaveLength(names.length);
    });

    it('sends typing from the list back to the field', async () => {
      const { chip } = await open(names);
      chip.click();
      await settle();
      press(filterField(), 'ArrowDown');

      press(document.activeElement as Element, 'a');

      expect(document.activeElement).toBe(filterField());
    });
  });

  it('closes an open selector when another popover of the same group opens', async () => {
    fake = createFakeStore(['alpha', 'beta'].map(fakeRepo));
    await fake.store.rescan();
    const group = new PopoverGroup();
    const first = new RepoSelector(container, fake.store, group);
    const second = new RepoSelector(container, fake.store, group);
    const chips = container.querySelectorAll<HTMLButtonElement>('.mgit-chip');

    chips[0]?.click();
    expect(first.isOpen).toBe(true);
    chips[1]?.click();

    expect(first.isOpen).toBe(false);
    expect(second.isOpen).toBe(true);
    first.destroy();
    second.destroy();
  });
});
