// @vitest-environment jsdom
/**
 * Acceptance criteria of functional plan 6.3, driven through the real panel on a real repository
 * (real git, real store, real changes service). Only the dialogs and notices of Obsidian are faked.
 */
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { ChangesPanel, type ChangesPanelHost } from '../../../src/ui/sidebar/ChangesPanel';
import { type ChangesFixture, createChangesFixture } from '../../helpers/changesFixture';
import { installObsidianDomHelpers } from '../../stubs/obsidian';

/** Waits until `condition` is true: the panel redraws after git has answered. */
async function waitFor(condition: () => boolean, what: string): Promise<void> {
  const deadline = Date.now() + 8_000;
  while (!condition()) {
    if (Date.now() > deadline) throw new Error(`Timed out waiting for ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

describe('Changes tab acceptance (functional plan 6.3)', () => {
  let container: HTMLElement;
  let panel: ChangesPanel | null = null;
  let notices: string[];
  let confirmations: string[];

  beforeEach(() => {
    installObsidianDomHelpers();
    container = document.createElement('div');
    document.body.appendChild(container);
    notices = [];
    confirmations = [];
  });

  afterEach(() => {
    panel?.destroy();
    panel = null;
    container.remove();
  });

  async function mount(f: ChangesFixture): Promise<void> {
    await f.store.refreshSelected();
    // Each mount records into its own lists: a late message of an earlier test must not land in this one.
    const myNotices: string[] = [];
    const myConfirmations: string[] = [];
    notices = myNotices;
    confirmations = myConfirmations;
    const host: ChangesPanelHost = {
      store: f.store,
      changes: f.changes,
      getChangesSettings: () => ({ confirmDiscard: true, askStageAllOnCommit: true }),
      setAskStageAllOnCommit: () => undefined,
      confirm: (options) => {
        myConfirmations.push(`${options.title}|${(options.items ?? []).join(',')}`);
        return Promise.resolve({ confirmed: true, remember: false });
      },
      notify: (message) => {
        myNotices.push(message);
      },
      openDiff: () => undefined,
      openFile: () => undefined,
      createBranch: null,
      colours: { colourOf: () => null, colourOfRemote: () => null },
      pendingSwitch: { get: () => null, cancel: () => undefined, onChange: () => () => undefined },
    };
    panel = new ChangesPanel(container, host, { layout: 'flat', onLayoutChange: () => undefined, onCount: () => undefined });
  }

  const group = (title: string): HTMLElement | undefined =>
    Array.from(container.querySelectorAll<HTMLElement>('.mgit-collapsible')).find((el) => el.querySelector('.mgit-collapsible__title')?.textContent === title);
  const rowPaths = (title: string): string[] =>
    Array.from(group(title)?.querySelectorAll('.mgit-file__main') ?? []).map((el) => el.getAttribute('title')?.split('\n')[0] ?? '');
  const rowButton = (title: string, path: string, label: string): HTMLButtonElement | undefined => {
    const row = Array.from(group(title)?.querySelectorAll<HTMLElement>('.mgit-file') ?? []).find((el) => el.querySelector('.mgit-file__main')?.getAttribute('title') === path);
    return Array.from(row?.querySelectorAll<HTMLButtonElement>('.mgit-file__actions button') ?? []).find((button) => button.getAttribute('aria-label')?.startsWith(label));
  };
  const typeMessage = (text: string): HTMLTextAreaElement => {
    const field = container.querySelector<HTMLTextAreaElement>('.mgit-commit__message')!;
    field.value = text;
    field.dispatchEvent(new Event('input', { bubbles: true }));
    return field;
  };

  it('given changed files, when the user clicks + on a file, then it moves to Staged and the index of git has it', async () => {
    const f = await createChangesFixture();
    f.write('notes/plan.md', 'a new plan\n');
    f.write('README.md', '# Project\nchanged\n');
    await mount(f);
    expect(rowPaths('Changes')).toEqual(['notes/plan.md', 'README.md']);
    expect(rowPaths('Staged')).toEqual([]);

    rowButton('Changes', 'notes/plan.md', 'Stage')?.click();
    await waitFor(() => rowPaths('Staged').includes('notes/plan.md'), 'the file in the Staged group');

    expect(rowPaths('Staged')).toEqual(['notes/plan.md']);
    expect(rowPaths('Changes')).toEqual(['README.md']);
    expect(f.git('diff', '--cached', '--name-only')).toBe('notes/plan.md');
    expect(group('Staged')?.querySelector('.mgit-badge')?.textContent).toBe('1');
  });

  it('given staged files and a message, when the user presses Ctrl+Enter, then a commit is created on the current branch and both lists refresh', async () => {
    const f = await createChangesFixture();
    f.git('switch', '-c', 'feature/intro');
    f.write('notes/plan.md', 'a new plan\n');
    f.git('add', '--', 'notes/plan.md');
    f.write('other.md', 'not staged\n');
    await mount(f);
    expect(rowPaths('Staged')).toEqual(['notes/plan.md']);
    const button = container.querySelector<HTMLButtonElement>('.mgit-commit__button')!;
    expect(button.textContent).toBe('Commit to feature/intro');
    const field = typeMessage('Add the plan\n\nFirst draft');

    field.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', ctrlKey: true, bubbles: true, cancelable: true }));
    await waitFor(() => rowPaths('Staged').length === 0 && notices.length > 0, 'the commit and the refreshed lists');

    expect(f.git('log', '-1', '--format=%B', 'feature/intro')).toBe('Add the plan\n\nFirst draft');
    expect(f.git('rev-list', '--count', 'feature/intro')).toBe('2');
    expect(f.git('show', '--name-only', '--format=', 'feature/intro')).toBe('notes/plan.md');
    expect(f.git('rev-parse', '--abbrev-ref', 'HEAD')).toBe('feature/intro');
    expect(notices).toEqual([expect.stringMatching(/^Committed to feature\/intro \([0-9a-f]{7}\)\.$/)]);
    expect(rowPaths('Staged')).toEqual([]);
    expect(rowPaths('Changes')).toEqual(['other.md']);
    expect(field.value).toBe('');
    // The History tab reads the same repository: it will list this commit (checked by hand until that tab exists).
    expect(f.store.getState('project')?.status?.branch.oid).toBe(f.git('rev-parse', 'HEAD'));
  });

  it('commits with Cmd+Enter as well, and refuses an empty message', async () => {
    const f = await createChangesFixture();
    f.git('switch', '-c', 'feature/x');
    f.write('a.md', 'a');
    f.git('add', '--', 'a.md');
    await mount(f);
    const head = f.git('rev-parse', 'HEAD');
    const field = typeMessage('   ');

    field.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', metaKey: true, bubbles: true, cancelable: true }));
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(f.git('rev-parse', 'HEAD')).toBe(head);
    expect(notices).toEqual(['Describe what you changed first.']);

    typeMessage('Now with words');
    field.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', metaKey: true, bubbles: true, cancelable: true }));
    await waitFor(() => notices.length > 1, 'the commit');

    expect(f.git('log', '-1', '--format=%s')).toBe('Now with words');
  });

  it('stages everything first when nothing is staged and the user agrees', async () => {
    const f = await createChangesFixture();
    f.git('switch', '-c', 'feature/x');
    f.write('new.md', 'new');
    f.write('README.md', 'changed');
    await mount(f);
    const button = container.querySelector<HTMLButtonElement>('.mgit-commit__button')!;
    expect(button.textContent).toBe('Stage all and commit');
    typeMessage('Both files');

    button.click();
    await waitFor(() => notices.length > 0, 'the commit');

    expect(confirmations).toEqual(['Stage all and commit?|']);
    expect(f.git('show', '--name-status', '--format=', 'HEAD').split('\n').sort()).toEqual(['A\tnew.md', 'M\tREADME.md']);
  });

  it('makes the first commit of a repository without commits', async () => {
    const f = await createChangesFixture({ commits: false });
    f.write('first.md', 'hello\n');
    await mount(f);
    typeMessage('First commit');

    container.querySelector<HTMLButtonElement>('.mgit-commit__button')?.click();
    await waitFor(() => notices.length > 0, 'the first commit');

    expect(f.git('log', '--format=%s')).toBe('First commit');
    expect(container.querySelector('.mgit-changes__lists')?.textContent).toBe('No changes. Everything is saved in the last commit.');
  });

  it('given an unstaged file, when the user chooses Discard and confirms, then the file returns to its last committed state', async () => {
    const f = await createChangesFixture();
    f.write('README.md', '# Project\nscribbles\n');
    await mount(f);

    rowButton('Changes', 'README.md', 'Discard changes')?.click();
    await waitFor(() => rowPaths('Changes').length === 0, 'the file to leave the list');

    expect(confirmations).toEqual(['Discard changes?|README.md (back to the last commit)']);
    expect(readFileSync(join(f.dir, 'README.md'), 'utf8')).toBe('# Project\n');
    expect(f.git('status', '--porcelain')).toBe('');
  });

  it('given an untracked file, when the user discards it, then the file is deleted', async () => {
    const f = await createChangesFixture();
    f.write('draft.md', 'not committed ever\n');
    f.write('keep.md', 'stays\n');
    await mount(f);

    rowButton('Changes', 'draft.md', 'Discard changes')?.click();
    await waitFor(() => !rowPaths('Changes').includes('draft.md'), 'the file to leave the list');

    expect(confirmations[0]).toBe('Discard changes?|draft.md (new file, will be deleted)');
    expect(existsSync(join(f.dir, 'draft.md'))).toBe(false);
    expect(existsSync(join(f.dir, 'keep.md'))).toBe(true);
    expect(rowPaths('Changes')).toEqual(['keep.md']);
  });

  it('saves the open notes of the repository before it discards (so an editor cannot write the old text back)', async () => {
    const saved: string[] = [];
    const f = await createChangesFixture({
      beforeWorkingTreeChange: (repo) => {
        saved.push(repo.id);
        return Promise.resolve();
      },
    });
    f.write('README.md', 'edited\n');
    await mount(f);

    rowButton('Changes', 'README.md', 'Discard changes')?.click();
    await waitFor(() => rowPaths('Changes').length === 0, 'the file to leave the list');

    expect(saved).toEqual(['project']);
  });

  it('given the current branch is main, then the warning and "Create a branch instead" are visible', async () => {
    const f = await createChangesFixture();
    f.write('a.md', 'a');
    await mount(f);

    const warning = container.querySelector<HTMLElement>('.mgit-commit__warning');
    expect(warning?.hidden).toBe(false);
    expect(warning?.textContent).toContain('You are about to commit directly on main.');
    expect(Array.from(warning?.querySelectorAll('button') ?? []).map((button) => button.textContent)).toEqual(['Create a branch instead']);
  });

  it('hides that warning on another branch, and shows it again after a switch back to main in a terminal', async () => {
    const f = await createChangesFixture();
    f.git('switch', '-c', 'feature/x');
    f.write('a.md', 'a');
    await mount(f);
    expect(container.querySelector<HTMLElement>('.mgit-commit__warning')?.hidden).toBe(true);

    f.git('switch', 'main');
    expect(await f.store.refreshIfHeadChanged('project')).toBe(true);

    expect(container.querySelector<HTMLElement>('.mgit-commit__warning')?.hidden).toBe(false);
  });
});
