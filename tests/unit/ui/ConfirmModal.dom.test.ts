// @vitest-environment jsdom
import type { App } from 'obsidian';
import { beforeEach, describe, expect, it } from 'vitest';

import { ConfirmModal, type ConfirmOptions } from '../../../src/ui/modals/ConfirmModal';
import { createStubApp, installObsidianDomHelpers, type Modal as StubModal } from '../../stubs/obsidian';

const options = (patch: Partial<ConfirmOptions> = {}): ConfirmOptions => ({
  title: 'Discard changes?',
  message: 'Your changes to "plan.md" will be thrown away.',
  confirmLabel: 'Discard changes',
  ...patch,
});

describe('ConfirmModal (technical plan 4.4)', () => {
  beforeEach(() => {
    installObsidianDomHelpers();
    document.body.empty();
  });

  function open(patch: Partial<ConfirmOptions> = {}): { modal: ConfirmModal; stub: StubModal; result: Promise<{ confirmed: boolean; remember: boolean }> } {
    const modal = new ConfirmModal(createStubApp() as unknown as App, options(patch));
    const stub = modal as unknown as StubModal;
    document.body.appendChild(stub.contentEl);
    const result = modal.prompt();
    return { modal, stub, result };
  }

  const buttons = (stub: StubModal): HTMLButtonElement[] => Array.from(stub.contentEl.querySelectorAll('button'));
  const button = (stub: StubModal, label: string): HTMLButtonElement | undefined => buttons(stub).find((el) => el.textContent === label);

  it('shows the title, the message and the list of what is affected, with two native buttons', () => {
    const { stub } = open({ items: ['notes/plan.md (back to the last commit)', 'new.md (new file, will be deleted)'] });

    expect(stub.titleEl.textContent).toBe('Discard changes?');
    expect(stub.contentEl.querySelector('.mgit-modal__message')?.textContent).toBe('Your changes to "plan.md" will be thrown away.');
    expect(Array.from(stub.contentEl.querySelectorAll('li')).map((li) => li.textContent)).toEqual([
      'notes/plan.md (back to the last commit)',
      'new.md (new file, will be deleted)',
    ]);
    expect(buttons(stub).map((el) => [el.textContent, el.getAttribute('type')])).toEqual([
      ['Cancel', 'button'],
      ['Discard changes', 'button'],
    ]);
  });

  it('resolves with confirmed after the confirm button, and with not confirmed after Cancel', async () => {
    const yes = open();
    button(yes.stub, 'Discard changes')?.click();
    expect(await yes.result).toEqual({ confirmed: true, remember: false });
    expect(yes.stub.isOpen).toBe(false);

    const no = open();
    button(no.stub, 'Cancel')?.click();
    expect(await no.result).toEqual({ confirmed: false, remember: false });
  });

  it('resolves with not confirmed when the dialog is closed any other way, Escape included', async () => {
    const escape = open();
    escape.stub.scope.press('Escape');
    expect(await escape.result).toEqual({ confirmed: false, remember: false });

    const closed = open();
    closed.modal.close();
    expect(await closed.result).toEqual({ confirmed: false, remember: false });
  });

  it('puts the focus on Cancel for a destructive action, and on the confirm button otherwise', () => {
    const destructive = open({ destructive: true });
    expect(document.activeElement).toBe(button(destructive.stub, 'Cancel'));
    expect(button(destructive.stub, 'Discard changes')?.classList.contains('mod-warning')).toBe(true);

    const harmless = open({ confirmLabel: 'Stage all and commit' });
    expect(document.activeElement).toBe(button(harmless.stub, 'Stage all and commit'));
    expect(button(harmless.stub, 'Stage all and commit')?.classList.contains('mod-cta')).toBe(true);
  });

  it('confirms with Enter when the action is not destructive', async () => {
    const { stub, result } = open();
    (stub.contentEl.ownerDocument.activeElement as HTMLElement | null)?.blur();

    const handled = stub.scope.press('Enter', new KeyboardEvent('keydown', { key: 'Enter' }));

    expect(handled).toBe(false);
    expect(await result).toEqual({ confirmed: true, remember: false });
  });

  it('does not confirm a destructive action with Enter: only the button that has the focus acts', () => {
    const { stub } = open({ destructive: true });
    (stub.contentEl.ownerDocument.activeElement as HTMLElement | null)?.blur();

    const handled = stub.scope.press('Enter', new KeyboardEvent('keydown', { key: 'Enter' }));

    expect(handled).toBeUndefined();
    expect(stub.isOpen).toBe(true);
  });

  it('leaves Enter to a button that has the focus, so Cancel stays Cancel', () => {
    const { stub } = open();
    const cancel = button(stub, 'Cancel');
    const event = new KeyboardEvent('keydown', { key: 'Enter', bubbles: true });
    cancel?.dispatchEvent(event);

    expect(stub.scope.press('Enter', event)).toBeUndefined();
    expect(stub.isOpen).toBe(true);
  });

  it('reports the "do not ask again" box only when the user confirms', async () => {
    const accepted = open({ rememberLabel: 'Do not ask me again' });
    accepted.stub.contentEl.querySelector<HTMLInputElement>('input[type="checkbox"]')?.click();
    button(accepted.stub, 'Discard changes')?.click();
    expect(await accepted.result).toEqual({ confirmed: true, remember: true });

    const cancelled = open({ rememberLabel: 'Do not ask me again' });
    cancelled.stub.contentEl.querySelector<HTMLInputElement>('input[type="checkbox"]')?.click();
    button(cancelled.stub, 'Cancel')?.click();
    expect(await cancelled.result).toEqual({ confirmed: false, remember: false });

    const without = open();
    expect(without.stub.contentEl.querySelector('input')).toBeNull();
  });
});
