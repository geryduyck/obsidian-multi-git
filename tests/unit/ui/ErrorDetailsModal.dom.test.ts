// @vitest-environment jsdom
import type { App } from 'obsidian';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { showNoticeWithActions } from '../../../src/ui/integration/actionNotice';
import { type ErrorDetails, ErrorDetailsModal } from '../../../src/ui/modals/ErrorDetailsModal';
import { installObsidianDomHelpers, Modal, Notice } from '../../stubs/obsidian';

const app = {} as unknown as App;
const DETAILS: ErrorDetails = { summary: 'Git could not log in to the remote.', command: 'git fetch --prune origin', output: "fatal: could not read Username for 'http://x': terminal prompts disabled" };

describe('ErrorDetailsModal (technical plan 4.4)', () => {
  beforeEach(() => {
    installObsidianDomHelpers();
    Modal.reset();
    Notice.reset();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  function open(details = DETAILS): { modal: ErrorDetailsModal; content: HTMLElement } {
    const modal = new ErrorDetailsModal(app, details);
    modal.open();
    return { modal, content: (modal as unknown as { contentEl: HTMLElement }).contentEl };
  }
  const button = (content: HTMLElement, label: string): HTMLButtonElement | undefined =>
    Array.from(content.querySelectorAll('button')).find((el) => el.textContent === label);

  it('shows the sentence, the command and what git said, as text that can be selected', () => {
    const { content } = open();

    expect(content.querySelector('.mgit-modal__message')?.textContent).toBe(DETAILS.summary);
    expect(content.querySelector('.mgit-details__command')?.textContent).toBe(DETAILS.command);
    expect(content.querySelector('pre.mgit-details__output')?.textContent).toBe(DETAILS.output);
  });

  it('says so when git said nothing, and leaves out the command when it is not known', () => {
    const { content } = open({ summary: 'x', command: null, output: '' });

    expect(content.querySelector('.mgit-details__command')).toBeNull();
    expect(content.querySelector('.mgit-details__output')?.textContent).toBe('Git did not report any details.');
  });

  it('copies the sentence, the command and the raw text, and says it did', async () => {
    const written: string[] = [];
    vi.stubGlobal('navigator', { clipboard: { writeText: (text: string) => { written.push(text); return Promise.resolve(); } } });
    const { content } = open();

    button(content, 'Copy')?.click();
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(written).toEqual([`${DETAILS.summary}\n\n${DETAILS.command}\n\n${DETAILS.output}`]);
    expect(button(content, 'Copied')).toBeDefined();
  });

  it('says so when the text could not be copied', async () => {
    vi.stubGlobal('navigator', { clipboard: { writeText: () => Promise.reject(new Error('denied')) } });
    const { content } = open();

    button(content, 'Copy')?.click();
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(button(content, 'Could not copy')).toBeDefined();
  });

  it('closes with the Close button', () => {
    const { modal, content } = open();

    button(content, 'Close')?.click();

    expect((modal as unknown as { isOpen: boolean }).isOpen).toBe(false);
  });
});

describe('showNoticeWithActions', () => {
  beforeEach(() => {
    installObsidianDomHelpers();
    Notice.reset();
  });

  it('puts a button for every action under the message, and a press closes the notice and runs the action', () => {
    const pressed: string[] = [];

    showNoticeWithActions('Someone else pushed first. Pull, then push again.', [
      { label: 'Pull', onClick: () => pressed.push('pull') },
      { label: 'Show details', onClick: () => pressed.push('details') },
    ]);

    const [notice] = Notice.created;
    expect(Notice.shown).toEqual(['Someone else pushed first. Pull, then push again.']);
    const buttons = Array.from(notice?.messageEl.querySelectorAll('button') ?? []);
    expect(buttons.map((el) => el.textContent)).toEqual(['Pull', 'Show details']);
    buttons[0]?.click();
    expect(pressed).toEqual(['pull']);
    expect(notice?.hidden).toBe(true);
  });
});
