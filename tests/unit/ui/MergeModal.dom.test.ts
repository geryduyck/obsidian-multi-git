// @vitest-environment jsdom
import type { App } from 'obsidian';
import { beforeEach, describe, expect, it } from 'vitest';

import type { MergeChoiceRequest } from '../../../src/core/services/MergeFlow';
import { MergeModal } from '../../../src/ui/modals/MergeModal';
import { createStubApp, installObsidianDomHelpers, type Modal as StubModal } from '../../stubs/obsidian';

const request = (patch: Partial<MergeChoiceRequest> = {}): MergeChoiceRequest => ({
  repoId: 'project',
  source: { ref: 'feature/intro', label: 'feature/intro', kind: 'local' },
  main: 'main',
  commits: 2,
  files: 3,
  subjects: ['Add the intro', 'Fix a typo'],
  hasRemote: true,
  remoteName: 'origin',
  remoteCopy: null,
  defaults: { push: true, deleteBranch: false, deleteRemoteBranch: false },
  variant: 'merge',
  ...patch,
});

describe('MergeModal (functional plan 9)', () => {
  beforeEach(() => {
    installObsidianDomHelpers();
    document.body.empty();
  });

  function open(patch: Partial<MergeChoiceRequest> = {}): { stub: StubModal; result: ReturnType<MergeModal['prompt']> } {
    const modal = new MergeModal(createStubApp() as unknown as App, request(patch));
    const stub = modal as unknown as StubModal;
    document.body.appendChild(stub.contentEl);
    return { stub, result: modal.prompt() };
  }

  const button = (stub: StubModal, label: string): HTMLButtonElement => {
    const found = Array.from(stub.contentEl.querySelectorAll('button')).find((el) => el.textContent === label);
    if (!found) throw new Error(`No button "${label}"`);
    return found;
  };
  const radios = (stub: StubModal): HTMLInputElement[] => Array.from(stub.contentEl.querySelectorAll<HTMLInputElement>('input[type="radio"]'));
  const boxes = (stub: StubModal): HTMLInputElement[] => Array.from(stub.contentEl.querySelectorAll<HTMLInputElement>('input[type="checkbox"]'));
  const message = (stub: StubModal): HTMLTextAreaElement => stub.contentEl.querySelector('textarea') as HTMLTextAreaElement;
  const labels = (stub: StubModal): string[] => Array.from(stub.contentEl.querySelectorAll('.mgit-merge__option-label')).map((el) => el.textContent ?? '');
  const type = (el: HTMLTextAreaElement, value: string): void => {
    el.value = value;
    el.dispatchEvent(new Event('input', { bubbles: true }));
  };
  const choose = (radio: HTMLInputElement): void => {
    radio.checked = true;
    radio.dispatchEvent(new Event('change', { bubbles: true }));
  };

  it('says what is merged and how much work it is: the commits and the changed files', () => {
    const { stub } = open();

    expect(stub.titleEl.textContent).toBe('Merge feature/intro into main');
    expect(stub.contentEl.querySelector('.mgit-modal__message')?.textContent).toBe('2 commits and 3 changed files will be brought into main.');
    expect(open({ commits: 1, files: 1 }).stub.contentEl.querySelector('.mgit-modal__message')?.textContent).toBe('1 commit and 1 changed file will be brought into main.');
  });

  it('offers a merge commit (the default) and a squash, in plain words, and starts on the first choice', () => {
    const { stub } = open();

    expect(labels(stub)).toEqual(['Merge commit', 'Squash into one commit', 'Push main', 'Delete branch']);
    expect(radios(stub).map((radio) => radio.checked)).toEqual([true, false]);
    expect(stub.contentEl.querySelector('.mgit-merge__hint')?.textContent).toBe('Keeps the branch visible in the history.');
    expect(document.activeElement).toBe(radios(stub)[0]);
    expect(Array.from(stub.contentEl.querySelectorAll('button')).map((el) => el.textContent)).toEqual(['Cancel', 'Merge']);
  });

  it('shows the message field only for a squash, prefilled with the subjects of the commits of the branch', () => {
    const { stub } = open();
    const field = message(stub).closest('.mgit-field') as HTMLElement;
    expect(field.hidden).toBe(true);

    choose(radios(stub)[1] as HTMLInputElement);

    expect(field.hidden).toBe(false);
    expect(message(stub).value).toBe('Merge feature/intro\n\n- Add the intro\n- Fix a typo');

    choose(radios(stub)[0] as HTMLInputElement);
    expect(field.hidden).toBe(true);
  });

  it('a branch with one commit starts from its subject, and a long list is cut after thirty lines', () => {
    expect(message(open({ subjects: ['Only this'] }).stub).value).toBe('Only this');

    const many = Array.from({ length: 33 }, (_, index) => `Commit ${index + 1}`);
    const lines = message(open({ subjects: many }).stub).value.split('\n');
    expect(lines.at(-1)).toBe('- and 3 more');
    expect(lines).toHaveLength(2 + 30 + 1);
  });

  it('keeps the Merge button off while a squash has no message', () => {
    const { stub } = open();
    choose(radios(stub)[1] as HTMLInputElement);
    expect(button(stub, 'Merge').disabled).toBe(false);

    type(message(stub), '   ');
    expect(button(stub, 'Merge').disabled).toBe(true);

    type(message(stub), 'Now it has one');
    expect(button(stub, 'Merge').disabled).toBe(false);

    // A merge commit needs no message: the empty field does not matter there.
    type(message(stub), '');
    choose(radios(stub)[0] as HTMLInputElement);
    expect(button(stub, 'Merge').disabled).toBe(false);
  });

  it('starts with "Push main" ticked and "Delete branch" not ticked when there is a remote', () => {
    const { stub } = open();

    expect(boxes(stub).map((box) => [box.checked, box.disabled])).toEqual([
      [true, false],
      [false, false],
    ]);
  });

  it('without a remote the push is switched off and unticked, with the reason in the text and the tooltip', () => {
    const { stub } = open({ hasRemote: false });
    const [push] = boxes(stub);

    expect(push?.checked).toBe(false);
    expect(push?.disabled).toBe(true);
    const row = push?.closest('label') as HTMLElement;
    expect(row.title).toBe('This repository has no remote, so there is nothing to push to.');
    expect(row.textContent).toContain('This repository has no remote');
  });

  it('takes the defaults of the caller: a review that is approved can start with the branch deleted, or main not pushed', () => {
    const { stub } = open({ defaults: { push: false, deleteBranch: true, deleteRemoteBranch: false } });

    expect(boxes(stub).map((box) => box.checked)).toEqual([false, true]);
  });

  it('for a branch from the remote, "Delete branch" means the branch on the shared copy', () => {
    const { stub } = open({ source: { ref: 'origin/feature-x', label: 'feature-x', kind: 'remote' } });

    expect(stub.titleEl.textContent).toBe('Merge feature-x into main');
    expect(labels(stub)[3]).toBe('Delete branch from the shared copy (origin)');
  });

  it('offers to delete the copy on the shared copy too, only together with the branch', async () => {
    const { stub, result } = open({ remoteCopy: 'origin/feature/intro' });
    const [, deleteBranch, remoteCopy] = boxes(stub);

    expect(labels(stub)[4]).toBe('Also delete it from the shared copy (origin)');
    expect(remoteCopy?.disabled).toBe(true);

    (remoteCopy as HTMLInputElement).checked = true;
    (deleteBranch as HTMLInputElement).checked = true;
    deleteBranch?.dispatchEvent(new Event('change', { bubbles: true }));
    expect(remoteCopy?.disabled).toBe(false);

    button(stub, 'Merge').click();
    expect(await result).toMatchObject({ deleteBranch: true, deleteRemoteBranch: true });
  });

  describe('when a review is approved', () => {
    const approving = (patch: Partial<MergeChoiceRequest> = {}): Partial<MergeChoiceRequest> => ({
      variant: 'approve',
      source: { ref: 'origin/feature-x', label: 'feature-x', kind: 'remote' },
      defaults: { push: true, deleteBranch: false, deleteRemoteBranch: false, deleteBranchWhenSquashing: true },
      ...patch,
    });

    it('has its own title, a sentence that says what approving does, and the button "Approve and merge"', () => {
      const { stub } = open(approving());

      expect(stub.titleEl.textContent).toBe('Approve feature-x');
      expect(Array.from(stub.contentEl.querySelectorAll('.mgit-modal__message')).map((el) => el.textContent)).toEqual([
        'Approving accepts this work and brings it into main. Your colleague sees it as approved.',
        '2 commits and 3 changed files will be brought into main.',
      ]);
      expect(Array.from(stub.contentEl.querySelectorAll('button')).map((el) => el.textContent)).toEqual(['Cancel', 'Approve and merge']);
      expect(button(stub, 'Approve and merge').title).toBe('Approve feature-x and merge it into main');
    });

    it('lets the delete choice follow the merge style: not ticked for a merge commit, ticked for a squash, until the user decides', async () => {
      const { stub } = open(approving());
      const [, deleteBranch] = boxes(stub);
      expect(deleteBranch?.checked).toBe(false);

      choose(radios(stub)[1] as HTMLInputElement);
      expect(deleteBranch?.checked).toBe(true);
      expect(stub.contentEl.textContent).toContain('A squashed branch never looks merged to git');

      choose(radios(stub)[0] as HTMLInputElement);
      expect(deleteBranch?.checked).toBe(false);

      // The user ticks it themselves: the style no longer changes the choice.
      (deleteBranch as HTMLInputElement).checked = true;
      deleteBranch?.dispatchEvent(new Event('change', { bubbles: true }));
      choose(radios(stub)[1] as HTMLInputElement);
      choose(radios(stub)[0] as HTMLInputElement);
      expect(deleteBranch?.checked).toBe(true);
    });

    it('resolves with the squash and the branch removed when the user only picks the squash', async () => {
      const { stub, result } = open(approving());
      choose(radios(stub)[1] as HTMLInputElement);
      type(message(stub), 'Add the intro');

      button(stub, 'Approve and merge').click();

      expect(await result).toEqual({ style: 'squash', message: 'Add the intro', push: true, deleteBranch: true, deleteRemoteBranch: false });
    });
  });

  it('a plain merge never changes the delete choice with the style', () => {
    const { stub } = open();
    const [, deleteBranch] = boxes(stub);

    choose(radios(stub)[1] as HTMLInputElement);

    expect(deleteBranch?.checked).toBe(false);
  });

  it('resolves with the defaults when the user just presses Merge', async () => {
    const { stub, result } = open();

    button(stub, 'Merge').click();

    expect(await result).toEqual({ style: 'commit', message: '', push: true, deleteBranch: false, deleteRemoteBranch: false });
  });

  it('resolves with the squash message the user edited, and with the options they ticked', async () => {
    const { stub, result } = open({ remoteCopy: 'origin/feature/intro' });
    choose(radios(stub)[1] as HTMLInputElement);
    type(message(stub), '  Add the intro to the project  ');
    const [push, deleteBranch, remoteCopy] = boxes(stub);
    (push as HTMLInputElement).checked = false;
    (deleteBranch as HTMLInputElement).checked = true;
    deleteBranch?.dispatchEvent(new Event('change', { bubbles: true }));
    (remoteCopy as HTMLInputElement).checked = true;

    button(stub, 'Merge').click();

    expect(await result).toEqual({ style: 'squash', message: 'Add the intro to the project', push: false, deleteBranch: true, deleteRemoteBranch: true });
  });

  it('never deletes the copy on the remote without the branch', async () => {
    const { stub, result } = open({ remoteCopy: 'origin/feature/intro', defaults: { push: true, deleteBranch: false, deleteRemoteBranch: true } });

    button(stub, 'Merge').click();

    expect(await result).toMatchObject({ deleteBranch: false, deleteRemoteBranch: false });
  });

  it('resolves with null when the dialog is cancelled or closed', async () => {
    const first = open();
    button(first.stub, 'Cancel').click();
    expect(await first.result).toBeNull();

    const second = open();
    second.stub.close();
    expect(await second.result).toBeNull();
  });
});
