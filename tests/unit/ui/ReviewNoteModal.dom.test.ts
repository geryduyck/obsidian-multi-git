// @vitest-environment jsdom
import type { App } from 'obsidian';
import { beforeEach, describe, expect, it } from 'vitest';

import { ReviewNoteModal, type ReviewNoteModel } from '../../../src/ui/modals/ReviewNoteModal';
import { createStubApp, installObsidianDomHelpers, type Modal as StubModal } from '../../stubs/obsidian';

describe('ReviewNoteModal (functional plan 11.2 and 11.3)', () => {
  beforeEach(() => {
    installObsidianDomHelpers();
    document.body.empty();
  });

  function open(model: Partial<ReviewNoteModel> = {}): { stub: StubModal; result: ReturnType<ReviewNoteModal['prompt']> } {
    const modal = new ReviewNoteModal(createStubApp() as unknown as App, { mode: 'request', branch: 'feature/x', remote: 'origin', ...model });
    const stub = modal as unknown as StubModal;
    document.body.appendChild(stub.contentEl);
    return { stub, result: modal.prompt() };
  }

  const field = (stub: StubModal): HTMLTextAreaElement => stub.contentEl.querySelector('textarea') as HTMLTextAreaElement;
  const button = (stub: StubModal, label: string): HTMLButtonElement => {
    const found = Array.from(stub.contentEl.querySelectorAll('button')).find((el) => el.textContent === label);
    if (!found) throw new Error(`No button "${label}"`);
    return found;
  };
  const type = (el: HTMLTextAreaElement, value: string): void => {
    el.value = value;
    el.dispatchEvent(new Event('input', { bubbles: true }));
  };

  describe('asking for a review', () => {
    it('asks "What should the reviewer look at?" and says the description is optional', () => {
      const { stub } = open();

      expect(stub.titleEl.textContent).toBe('Request review of feature/x');
      expect(stub.contentEl.querySelector('.mgit-modal__message')?.textContent).toBe('feature/x is sent to the shared copy (origin), so a colleague can review it.');
      expect(stub.contentEl.querySelector('label')?.textContent).toBe('What should the reviewer look at?');
      expect(stub.contentEl.querySelector('.mgit-field__hint')?.textContent).toBe('Optional. Your colleague reads this note next to the branch.');
      expect(document.activeElement).toBe(field(stub));
      expect(Array.from(stub.contentEl.querySelectorAll('button')).map((el) => el.textContent)).toEqual(['Cancel', 'Request review']);
    });

    it('can be sent without a description: the answer is an empty text', async () => {
      const { stub, result } = open();
      expect(button(stub, 'Request review').disabled).toBe(false);

      button(stub, 'Request review').click();

      expect(await result).toBe('');
    });

    it('sends the description without the spaces around it', async () => {
      const { stub, result } = open();
      type(field(stub), '  Look at the intro  \n');

      button(stub, 'Request review').click();

      expect(await result).toBe('Look at the intro');
    });
  });

  describe('asking for changes', () => {
    it('needs feedback: the button stays off while the field is empty or only spaces, and says why', async () => {
      const { stub, result } = open({ mode: 'changes' });

      expect(stub.titleEl.textContent).toBe('Request changes on feature/x');
      expect(stub.contentEl.querySelector('label')?.textContent).toBe('What should be changed?');
      expect(button(stub, 'Request changes').disabled).toBe(true);
      expect(button(stub, 'Request changes').title).toBe('Write what should change first.');
      expect(field(stub).getAttribute('aria-required')).toBe('true');

      type(field(stub), '   ');
      expect(button(stub, 'Request changes').disabled).toBe(true);

      type(field(stub), 'Please fix the title');
      expect(button(stub, 'Request changes').disabled).toBe(false);
      button(stub, 'Request changes').click();

      expect(await result).toBe('Please fix the title');
    });

    it('does not close on Ctrl or Cmd and Enter without feedback, and sends with them when there is some', async () => {
      const { stub, result } = open({ mode: 'changes' });

      field(stub).dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', ctrlKey: true, bubbles: true, cancelable: true }));
      type(field(stub), 'Fix the title');
      field(stub).dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', metaKey: true, bubbles: true, cancelable: true }));

      expect(await result).toBe('Fix the title');
    });
  });

  it('resolves with null when the dialog is cancelled or closed, and nothing is sent', async () => {
    const first = open({ mode: 'changes' });
    type(field(first.stub), 'Something');
    button(first.stub, 'Cancel').click();
    expect(await first.result).toBeNull();

    const second = open();
    second.stub.close();
    expect(await second.result).toBeNull();
  });
});
