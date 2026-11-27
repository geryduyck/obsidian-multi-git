// @vitest-environment jsdom
import type { App } from 'obsidian';
import { beforeEach, describe, expect, it } from 'vitest';

import { BranchColourModal } from '../../../src/ui/modals/BranchColourModal';
import { CreateBranchModal, type CreateBranchModel } from '../../../src/ui/modals/CreateBranchModal';
import { RenameBranchModal } from '../../../src/ui/modals/RenameBranchModal';
import { SwitchGuardModal } from '../../../src/ui/modals/SwitchGuardModal';
import { createStubApp, installObsidianDomHelpers, type Modal as StubModal } from '../../stubs/obsidian';

const PALETTE = ['#111111', '#222222', '#333333'];

const model = (patch: Partial<CreateBranchModel> = {}): CreateBranchModel => ({
  existing: ['main', 'feature/taken'],
  defaultBranch: 'main',
  currentBranch: 'main',
  detachedAt: null,
  otherBranches: ['dev'],
  remoteBranches: [{ remote: 'origin', name: 'shared' }],
  changeCount: 3,
  palette: PALETTE,
  colour: '#222222',
  ...patch,
});

function type(input: HTMLInputElement, value: string): void {
  input.value = value;
  input.dispatchEvent(new Event('input', { bubbles: true }));
}

const press = (target: Element, key: string): KeyboardEvent => {
  const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true });
  target.dispatchEvent(event);
  return event;
};

describe('branch dialogs', () => {
  beforeEach(() => {
    installObsidianDomHelpers();
    document.body.empty();
  });

  function show<T extends { prompt(): Promise<unknown> }>(modal: T): { stub: StubModal; result: ReturnType<T['prompt']> } {
    const stub = modal as unknown as StubModal;
    document.body.appendChild(stub.contentEl);
    const result = modal.prompt() as ReturnType<T['prompt']>;
    return { stub, result };
  }

  const button = (stub: StubModal, label: string): HTMLButtonElement | undefined =>
    Array.from(stub.contentEl.querySelectorAll('button')).find((el) => el.textContent === label);
  const nameInput = (stub: StubModal): HTMLInputElement => stub.contentEl.querySelector<HTMLInputElement>('input[type="text"]') as HTMLInputElement;
  const message = (stub: StubModal): string => stub.contentEl.querySelector('.mgit-field__message')?.textContent ?? '';

  describe('CreateBranchModal (functional plan 7.2)', () => {
    const open = (patch: Partial<CreateBranchModel> = {}) => show(new CreateBranchModal(createStubApp() as unknown as App, model(patch)));

    it('has a name field with the focus, a start point, a colour and two buttons, and says the changes move along', () => {
      const { stub } = open();

      expect(stub.titleEl.textContent).toBe('New branch');
      expect(nameInput(stub).getAttribute('aria-describedby')).toBeTruthy();
      expect(stub.contentEl.querySelector('.mgit-modal__message')?.textContent).toBe('Your 3 uncommitted changes will move to this branch.');
      expect(Array.from(stub.contentEl.querySelectorAll('button:not(.mgit-swatch)')).map((el) => el.textContent)).toEqual(['Cancel', 'Create branch']);
      expect(document.activeElement).toBe(nameInput(stub));
    });

    it('says "1 uncommitted change" for one, and says nothing when there are none', () => {
      expect(open({ changeCount: 1 }).stub.contentEl.querySelector('.mgit-modal__message')?.textContent).toBe('Your 1 uncommitted change will move to this branch.');
      expect(open({ changeCount: 0 }).stub.contentEl.querySelector('.mgit-modal__message')).toBeNull();
    });

    it('validates while the user types: explains what is wrong, switches the button off, and says nothing for an empty field', () => {
      const { stub } = open();
      const create = button(stub, 'Create branch') as HTMLButtonElement;
      expect(create.disabled).toBe(true);
      expect(message(stub)).toBe('');

      const cases: [string, string][] = [
        ['my branch', 'A branch name cannot contain spaces. Use a dash instead, for example "feature-intro".'],
        ['what?', 'A branch name cannot contain "?".'],
        ['a..b', 'A branch name cannot contain two dots in a row ("..").'],
        ['feature/taken', 'A branch called "feature/taken" already exists.'],
        ['main/sub', 'The branch "main" already exists, so names that start with "main/" cannot be used. Choose another name.'],
        ['-dash', 'A branch name cannot start with a dash.'],
      ];
      for (const [value, explanation] of cases) {
        type(nameInput(stub), value);
        expect(message(stub)).toBe(explanation);
        expect(create.disabled).toBe(true);
        expect(nameInput(stub).getAttribute('aria-invalid')).toBe('true');
      }

      type(nameInput(stub), 'feature/intro');
      expect(message(stub)).toBe('');
      expect(create.disabled).toBe(false);
      expect(nameInput(stub).getAttribute('aria-invalid')).toBeNull();
    });

    it('starts from main by default, and offers the current branch, the other branches and the branches of the remote', () => {
      const { stub } = open({ currentBranch: 'feature/now' });
      const select = stub.contentEl.querySelector('select') as HTMLSelectElement;

      expect(Array.from(select.querySelectorAll('option')).map((option) => option.textContent)).toEqual([
        'main (default)',
        'Current branch (feature/now)',
        'dev',
        'origin/shared',
      ]);
      expect(Array.from(select.querySelectorAll('optgroup')).map((group) => group.label)).toEqual(['Other branches', 'Remote branches']);
      expect(select.selectedIndex).toBe(0);
    });

    it('does not list "current branch" twice when you are on main, and offers the current commit on a detached HEAD', () => {
      const onMain = open().stub.contentEl.querySelector('select') as HTMLSelectElement;
      expect(Array.from(onMain.options).map((option) => option.textContent)).toEqual(['main (default)', 'dev', 'origin/shared']);

      const detached = open({ currentBranch: null, detachedAt: 'abc1234' }).stub.contentEl.querySelector('select') as HTMLSelectElement;
      expect(Array.from(detached.options).map((option) => option.textContent).slice(0, 2)).toEqual(['main (default)', 'Current commit (abc1234)']);
    });

    it('offers the commit it was asked to start from as the first choice, preselected, and resolves with it as the start point', async () => {
      const { stub, result } = open({ commit: { sha: 'abcdef1234567890abcdef1234567890abcdef12', subject: 'Add the intro' } });
      const select = stub.contentEl.querySelector('select') as HTMLSelectElement;

      expect(Array.from(select.options).map((option) => option.textContent)).toEqual(['Commit abcdef1: Add the intro', 'main (default)', 'dev', 'origin/shared']);
      expect(select.selectedIndex).toBe(0);
      type(nameInput(stub), 'from-here');
      button(stub, 'Create branch')?.click();

      expect(await result).toMatchObject({ name: 'from-here', start: { type: 'commit', sha: 'abcdef1234567890abcdef1234567890abcdef12' } });
    });

    it('preselects the next palette colour and lets the user pick another one', async () => {
      const { stub, result } = open();
      const swatches = Array.from(stub.contentEl.querySelectorAll<HTMLButtonElement>('.mgit-swatch'));

      expect(swatches.map((swatch) => swatch.getAttribute('aria-checked'))).toEqual(['false', 'true', 'false']);
      expect(swatches.map((swatch) => swatch.style.getPropertyValue('--mgit-branch-colour'))).toEqual(PALETTE);
      swatches[2]?.click();
      expect(swatches.map((swatch) => swatch.getAttribute('aria-checked'))).toEqual(['false', 'false', 'true']);

      type(nameInput(stub), 'colourful');
      button(stub, 'Create branch')?.click();
      expect(await result).toMatchObject({ name: 'colourful', colour: '#333333' });
    });

    it('resolves with the name, the start point and the colour', async () => {
      const { stub, result } = open();
      type(nameInput(stub), '  feature/intro  ');

      button(stub, 'Create branch')?.click();

      expect(await result).toEqual({ name: 'feature/intro', start: { type: 'local', name: 'main' }, colour: '#222222' });
      expect(stub.isOpen).toBe(false);
    });

    it('can start from another branch or from a branch of the remote', async () => {
      const other = open();
      type(nameInput(other.stub), 'a');
      const otherSelect = other.stub.contentEl.querySelector('select') as HTMLSelectElement;
      otherSelect.selectedIndex = Array.from(otherSelect.options).findIndex((option) => option.textContent === 'dev');
      button(other.stub, 'Create branch')?.click();
      expect(await other.result).toMatchObject({ start: { type: 'local', name: 'dev' } });

      const remote = open();
      type(nameInput(remote.stub), 'b');
      const remoteSelect = remote.stub.contentEl.querySelector('select') as HTMLSelectElement;
      remoteSelect.selectedIndex = Array.from(remoteSelect.options).findIndex((option) => option.textContent === 'origin/shared');
      button(remote.stub, 'Create branch')?.click();
      expect(await remote.result).toMatchObject({ start: { type: 'remote', remote: 'origin', name: 'shared' } });
    });

    it('starts from the current commit when there is no main to start from', async () => {
      const { stub, result } = open({ defaultBranch: null, currentBranch: 'solo' });
      type(nameInput(stub), 'x');

      button(stub, 'Create branch')?.click();

      expect(await result).toMatchObject({ start: { type: 'head' } });
    });

    it('Enter in the field creates the branch when the name is fine, and does nothing when it is not', async () => {
      const { stub, result } = open();
      type(nameInput(stub), 'bad name');
      press(nameInput(stub), 'Enter');
      expect(stub.isOpen).toBe(true);

      type(nameInput(stub), 'good-name');
      press(nameInput(stub), 'Enter');

      expect(await result).toMatchObject({ name: 'good-name' });
    });

    it('resolves with null after Cancel and after Escape', async () => {
      const cancelled = open();
      button(cancelled.stub, 'Cancel')?.click();
      expect(await cancelled.result).toBeNull();

      const escaped = open();
      type(nameInput(escaped.stub), 'x');
      escaped.stub.scope.press('Escape');
      expect(await escaped.result).toBeNull();
    });
  });

  describe('RenameBranchModal (functional plan 7.4)', () => {
    const open = (hasUpstream = false) =>
      show(new RenameBranchModal(createStubApp() as unknown as App, { name: 'feature/old', existing: ['main', 'taken'], hasUpstream }));

    it('starts with the current name, keeps the button off until the name is new and valid, and explains problems', () => {
      const { stub } = open();
      const rename = button(stub, 'Rename') as HTMLButtonElement;

      expect(stub.titleEl.textContent).toBe('Rename feature/old');
      expect(nameInput(stub).value).toBe('feature/old');
      expect(rename.disabled).toBe(true);

      type(nameInput(stub), 'taken');
      expect(message(stub)).toBe('A branch called "taken" already exists.');
      expect(rename.disabled).toBe(true);

      type(nameInput(stub), 'feature/new');
      expect(message(stub)).toBe('');
      expect(rename.disabled).toBe(false);
    });

    it('explains that the branch on the shared copy keeps its name, only when there is one', () => {
      expect(open(true).stub.contentEl.textContent).toContain('keeps its old name');
      expect(open(false).stub.contentEl.textContent).not.toContain('keeps its old name');
    });

    it('resolves with the new name, or with null when closed', async () => {
      const yes = open();
      type(nameInput(yes.stub), 'feature/new');
      button(yes.stub, 'Rename')?.click();
      expect(await yes.result).toBe('feature/new');

      const no = open();
      button(no.stub, 'Cancel')?.click();
      expect(await no.result).toBeNull();
    });
  });

  describe('BranchColourModal (functional plan 7.4)', () => {
    const open = (current: string | null) => show(new BranchColourModal(createStubApp() as unknown as App, { name: 'feature/x', palette: PALETTE, current }));

    it('shows the palette with the current colour selected, and saves another colour', async () => {
      const { stub, result } = open('#111111');
      const swatches = Array.from(stub.contentEl.querySelectorAll<HTMLButtonElement>('.mgit-swatch'));
      const save = button(stub, 'Save colour') as HTMLButtonElement;

      expect(stub.titleEl.textContent).toBe('Colour of feature/x');
      expect(swatches.map((swatch) => swatch.getAttribute('aria-checked'))).toEqual(['true', 'false', 'false']);
      expect(save.disabled).toBe(true);

      swatches[1]?.click();
      expect(save.disabled).toBe(false);
      save.click();
      expect(await result).toBe('#222222');
    });

    it('also shows a colour that is no longer in the palette, so the current choice is never lost', () => {
      const { stub } = open('#abcdef');

      const swatches = Array.from(stub.contentEl.querySelectorAll<HTMLButtonElement>('.mgit-swatch'));
      expect(swatches).toHaveLength(4);
      expect(swatches[0]?.getAttribute('aria-checked')).toBe('true');
    });

    it('moves between the colours with the arrow keys', () => {
      const { stub } = open('#111111');
      const swatches = Array.from(stub.contentEl.querySelectorAll<HTMLButtonElement>('.mgit-swatch'));

      press(swatches[0] as HTMLButtonElement, 'ArrowRight');

      expect(swatches[1]?.getAttribute('aria-checked')).toBe('true');
      expect(document.activeElement).toBe(swatches[1]);
    });
  });

  describe('SwitchGuardModal (functional plan 7.3)', () => {
    const open = () => show(new SwitchGuardModal(createStubApp() as unknown as App, { repoId: 'r', from: 'main', to: 'feature/x', changeCount: 2 }));

    it('names the files and the branches, and offers Commit first, Park changes and switch, and Cancel', () => {
      const { stub } = open();

      expect(stub.titleEl.textContent).toBe('You have unfinished changes');
      expect(stub.contentEl.querySelector('.mgit-modal__message')?.textContent).toBe(
        '2 files have changes that are not committed yet on main. What should happen before you switch to feature/x?',
      );
      expect(Array.from(stub.contentEl.querySelectorAll('button')).map((el) => el.textContent)).toEqual(['Commit first', 'Park changes and switch', 'Cancel']);
      expect(stub.contentEl.textContent).toContain('They come back when you return to main.');
      expect(document.activeElement).toBe(button(stub, 'Commit first'));
    });

    it('resolves with the choice that was made', async () => {
      for (const [label, choice] of [
        ['Commit first', 'commit'],
        ['Park changes and switch', 'park'],
        ['Cancel', 'cancel'],
      ] as const) {
        const { stub, result } = open();
        button(stub, label)?.click();
        expect(await result).toBe(choice);
      }
    });

    it('treats Escape as Cancel, and Enter never makes the choice by itself', async () => {
      const { stub, result } = open();
      stub.scope.press('Enter');
      expect(stub.isOpen).toBe(true);

      stub.scope.press('Escape');

      expect(await result).toBe('cancel');
    });

    it('says "1 file has" for one file and works on a detached HEAD', () => {
      const modal = new SwitchGuardModal(createStubApp() as unknown as App, { repoId: 'r', from: null, to: 'main', changeCount: 1 });
      const { stub } = show(modal);

      expect(stub.contentEl.querySelector('.mgit-modal__message')?.textContent).toBe('1 file has changes that are not committed yet. What should happen before you switch to main?');
    });
  });
});
