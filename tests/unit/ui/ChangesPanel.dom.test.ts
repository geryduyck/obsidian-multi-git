// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { GitError } from '../../../src/core/git/errors';
import { type ChangesLayout, ChangesPanel, type ChangesPanelHost } from '../../../src/ui/sidebar/ChangesPanel';
import { createFakeChangesHost, type FakeChangesHost } from '../../helpers/fakeHost';
import { createFakeStore, fakeRepo, type FakeStore } from '../../helpers/fakeStore';
import { installObsidianDomHelpers } from '../../stubs/obsidian';

const settle = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));

const OID = '1111111111111111111111111111111111111111';
const header = (branch: string): string => `# branch.oid ${OID}\n# branch.head ${branch}\n`;
const MODES = 'N... 100644 100644 100644 aaaa bbbb';
const entry = (xy: string, path: string): string => `1 ${xy} ${MODES} ${path}\n`;

interface Mounted {
  fake: FakeStore;
  host: FakeChangesHost;
  panel: ChangesPanel;
  counts: (number | null)[];
  layouts: ChangesLayout[];
}

describe('ChangesPanel (functional plan 6.1)', () => {
  let container: HTMLElement;
  let panel: ChangesPanel | null = null;

  beforeEach(() => {
    installObsidianDomHelpers();
    container = document.createElement('div');
    document.body.appendChild(container);
  });

  afterEach(() => {
    panel?.destroy();
    panel = null;
    container.remove();
  });

  /** Mounts the panel on a fake store whose repository `project` answers `statusText`. Omit it to leave the status unread. */
  async function mount(statusText: string | null, layout: ChangesLayout = 'flat'): Promise<Mounted> {
    const fake = createFakeStore([fakeRepo('project')]);
    if (statusText !== null) fake.status.set('project', statusText);
    await fake.store.rescan();
    if (statusText !== null) await fake.store.refreshSelected();
    const host = createFakeChangesHost();
    const counts: (number | null)[] = [];
    const layouts: ChangesLayout[] = [];
    const panelHost: ChangesPanelHost = { store: fake.store, ...host.members };
    panel = new ChangesPanel(container, panelHost, {
      layout,
      onLayoutChange: (next) => layouts.push(next),
      onCount: (count) => counts.push(count),
    });
    return { fake, host, panel, counts, layouts };
  }

  const groups = (): HTMLElement[] => Array.from(container.querySelectorAll<HTMLElement>('.mgit-collapsible'));
  const group = (title: string): HTMLElement | undefined => groups().find((el) => el.querySelector('.mgit-collapsible__title')?.textContent === title);
  const rows = (parent: ParentNode = container): HTMLElement[] => Array.from(parent.querySelectorAll<HTMLElement>('.mgit-file'));
  const rowFor = (path: string): HTMLElement | undefined => rows().find((row) => row.querySelector('.mgit-file__main')?.getAttribute('title')?.split('\n')[0] === path);
  const control = (parent: ParentNode, label: string): HTMLButtonElement | undefined =>
    Array.from(parent.querySelectorAll<HTMLButtonElement>('button')).find((button) => button.getAttribute('aria-label')?.startsWith(label));

  const MIXED =
    header('feature/intro') +
    entry('M.', 'notes/staged.md') +
    entry('A.', 'added.md') +
    entry('.M', 'notes/changed.md') +
    entry('.D', 'gone.md') +
    '? new file.md\n';

  describe('what it shows', () => {
    it('says it is reading while the status is not known yet', async () => {
      await mount(null);

      expect(container.querySelector('.mgit-changes__lists')?.textContent).toBe('Reading your changes...');
    });

    it('says everything is saved when nothing changed, with the commit box still there', async () => {
      await mount(header('main'));

      expect(container.querySelector('.mgit-changes__lists')?.textContent).toBe('No changes. Everything is saved in the last commit.');
      expect(groups()).toHaveLength(0);
      expect(container.querySelector('.mgit-commit')).not.toBeNull();
    });

    it('has two groups, Staged and Changes, each with its number of files', async () => {
      await mount(MIXED);

      expect(groups().map((el) => el.querySelector('.mgit-collapsible__title')?.textContent)).toEqual(['Staged', 'Changes']);
      expect(group('Staged')?.querySelector('.mgit-badge')?.textContent).toBe('2');
      expect(group('Changes')?.querySelector('.mgit-badge')?.textContent).toBe('3');
      expect(rows(group('Staged'))).toHaveLength(2);
      expect(rows(group('Changes'))).toHaveLength(3);
    });

    it('reports the number of changed files for the tab badge, counting a file that is in both groups once', async () => {
      const { counts } = await mount(MIXED + entry('MM', 'both.md'));

      expect(counts.at(-1)).toBe(6);
    });

    it('shows a status letter with a colour class and a name for it, the file name and the muted folder', async () => {
      await mount(MIXED);

      const changed = rowFor('notes/changed.md');
      const status = changed?.querySelector('.mgit-file__status');
      expect(status?.textContent).toBe('M');
      expect(status?.classList.contains('mgit-file__status--modified')).toBe(true);
      expect(status?.getAttribute('aria-label')).toBe('Modified');
      expect(changed?.querySelector('.mgit-file__name')?.textContent).toBe('changed.md');
      expect(changed?.querySelector('.mgit-file__dir')?.textContent).toBe('notes');

      const letters: Record<string, string> = {};
      for (const row of rows()) letters[row.querySelector('.mgit-file__main')?.getAttribute('title') ?? ''] = row.querySelector('.mgit-file__status')?.textContent ?? '';
      expect(letters).toMatchObject({ 'added.md': 'A', 'gone.md': 'D', 'new file.md': 'A', 'notes/staged.md': 'M' });
      expect(rowFor('gone.md')?.querySelector('.mgit-file__status--deleted')).not.toBeNull();
      expect(rowFor('new file.md')?.querySelector('.mgit-file__status')?.getAttribute('aria-label')).toBe('New file');
      expect(rowFor('added.md')?.querySelector('.mgit-file__status--added')).not.toBeNull();
    });

    it('shows a rename with the letter R and the old name in the tooltip', async () => {
      await mount(`${header('main')}2 R. ${MODES} R100 new/name.md\nold/name.md\n`);

      const row = rowFor('new/name.md');
      expect(row?.querySelector('.mgit-file__status')?.textContent).toBe('R');
      expect(row?.querySelector('.mgit-file__status--renamed')).not.toBeNull();
      expect(row?.querySelector('.mgit-file__main')?.getAttribute('title')).toBe('new/name.md\nRenamed from old/name.md');
    });

    it('leaves conflicted files to the conflict banner: they are in no group of the Changes tab, and cannot be staged or discarded from it', async () => {
      await mount(`${header('main')}u UU N... 100644 100644 100644 100644 aaaa bbbb cccc notes/clash.md\n`);

      expect(group('Conflicts')).toBeUndefined();
      expect(rowFor('notes/clash.md')).toBeUndefined();
      expect(container.querySelectorAll('.mgit-file')).toHaveLength(0);
    });

    it('tells the user when the status could not be read', async () => {
      const { fake } = await mount(null);
      fake.store.getState('project')!.summaryError = 'notARepo';
      (fake.store as unknown as { emitter: { emit(name: string, id: string): void } }).emitter.emit('statusChanged', 'project');

      expect(container.querySelector('.mgit-changes__lists')?.textContent).toBe('Multi Git could not read the changes of this repository.');
    });

    it('redraws when the status changes', async () => {
      const { fake } = await mount(header('main') + entry('.M', 'a.md'));
      expect(rows()).toHaveLength(1);

      fake.status.set('project', header('main') + entry('.M', 'a.md') + entry('.M', 'b.md'));
      await fake.store.refreshStatus('project');

      expect(rows()).toHaveLength(2);
    });
  });

  describe('groups', () => {
    it('open and close with a native button that tells its state through aria-expanded', async () => {
      await mount(MIXED);
      const staged = group('Staged')!;
      const toggle = staged.querySelector<HTMLButtonElement>('.mgit-collapsible__toggle')!;

      expect(toggle.tagName).toBe('BUTTON');
      expect(toggle.getAttribute('aria-expanded')).toBe('true');
      expect(toggle.getAttribute('aria-controls')).toBe(staged.querySelector('.mgit-collapsible__body')?.id);

      toggle.click();
      expect(toggle.getAttribute('aria-expanded')).toBe('false');
      expect(staged.querySelector<HTMLElement>('.mgit-collapsible__body')?.hidden).toBe(true);

      toggle.click();
      expect(toggle.getAttribute('aria-expanded')).toBe('true');
      expect(staged.querySelector<HTMLElement>('.mgit-collapsible__body')?.hidden).toBe(false);
    });

    it('stay closed when the lists are drawn again', async () => {
      const { fake } = await mount(MIXED);
      group('Staged')?.querySelector<HTMLButtonElement>('.mgit-collapsible__toggle')?.click();

      fake.status.set('project', MIXED + entry('.M', 'more.md'));
      await fake.store.refreshStatus('project');

      expect(group('Staged')?.querySelector('.mgit-collapsible__toggle')?.getAttribute('aria-expanded')).toBe('false');
      expect(group('Changes')?.querySelector('.mgit-collapsible__toggle')?.getAttribute('aria-expanded')).toBe('true');
    });

    it('explain an empty group', async () => {
      await mount(header('main') + entry('.M', 'a.md'));

      expect(group('Staged')?.textContent).toContain('Nothing is staged.');
    });
  });

  describe('flat list and folder tree', () => {
    const NESTED = header('main') + entry('.M', 'docs/guides/a.md') + entry('.M', 'docs/guides/b.md') + entry('.M', 'top.md');

    it('has a list by default, with the folder next to the name', async () => {
      await mount(NESTED);

      expect(container.querySelectorAll('.mgit-folder')).toHaveLength(0);
      expect(rowFor('docs/guides/a.md')?.querySelector('.mgit-file__dir')?.textContent).toBe('docs/guides');
    });

    it('switches to folders with one click on the toggle, and back, and remembers the choice through the host', async () => {
      const { layouts } = await mount(NESTED);
      const toggle = container.querySelector<HTMLButtonElement>('.mgit-changes__toolbar button')!;
      expect(toggle.getAttribute('aria-label')).toBe('Show files in folders');

      toggle.click();

      expect(layouts).toEqual(['tree']);
      expect(toggle.getAttribute('aria-label')).toBe('Show files as a list');
      const folder = container.querySelector('.mgit-folder');
      expect(folder?.querySelector('.mgit-folder__name')?.textContent).toBe('docs/guides');
      expect(rowFor('docs/guides/a.md')?.querySelector('.mgit-file__dir')).toBeNull();
      expect(rowFor('docs/guides/a.md')?.style.getPropertyValue('--mgit-depth')).toBe('1');
      expect(rowFor('top.md')?.style.getPropertyValue('--mgit-depth')).toBe('0');

      toggle.click();
      expect(layouts).toEqual(['tree', 'flat']);
      expect(container.querySelectorAll('.mgit-folder')).toHaveLength(0);
    });

    it('starts in the layout it was given, and a folder can be closed', async () => {
      await mount(NESTED, 'tree');
      const button = container.querySelector<HTMLButtonElement>('.mgit-folder__toggle')!;
      expect(button.getAttribute('aria-expanded')).toBe('true');
      expect(rows()).toHaveLength(3);

      button.click();

      expect(container.querySelector('.mgit-folder__toggle')?.getAttribute('aria-expanded')).toBe('false');
      expect(rows()).toHaveLength(1);
    });
  });

  describe('row actions', () => {
    const labelsOf = (row: HTMLElement | undefined): string[] =>
      Array.from(row?.querySelectorAll('.mgit-file__actions button') ?? []).map((button) => button.getAttribute('aria-label')?.split(':')[0] ?? '');

    it('offer Stage, Discard changes and Open file on an unstaged file, and Unstage and Open file on a staged one', async () => {
      await mount(MIXED);

      expect(labelsOf(rowFor('notes/changed.md'))).toEqual(['Stage', 'Discard changes', 'Open file']);
      expect(labelsOf(rowFor('notes/staged.md'))).toEqual(['Unstage', 'Open file']);
    });

    it('do not offer to open a deleted file', async () => {
      await mount(MIXED);

      expect(labelsOf(rowFor('gone.md'))).toEqual(['Stage', 'Discard changes']);
    });

    it('are native buttons with names that include the file', async () => {
      await mount(MIXED);

      const stage = control(rowFor('notes/changed.md')!, 'Stage')!;

      expect(stage.tagName).toBe('BUTTON');
      expect(stage.getAttribute('type')).toBe('button');
      expect(stage.getAttribute('aria-label')).toBe('Stage: notes/changed.md');
    });

    it('stage the file', async () => {
      const { host } = await mount(MIXED);

      control(rowFor('notes/changed.md')!, 'Stage')?.click();
      await settle();

      expect(host.calls).toEqual(['stage:notes/changed.md']);
    });

    it('unstage the file', async () => {
      const { host } = await mount(MIXED);

      control(rowFor('notes/staged.md')!, 'Unstage')?.click();
      await settle();

      expect(host.calls).toEqual(['unstage:notes/staged.md']);
    });

    it('open the file in Obsidian', async () => {
      const { host } = await mount(MIXED);

      control(rowFor('notes/changed.md')!, 'Open file')?.click();

      expect(host.opened).toEqual(['project:notes/changed.md']);
    });

    it('tell the user when git refuses', async () => {
      const { host } = await mount(MIXED);
      host.members.changes.stage = () => Promise.reject(new Error('fatal: Unable to create index.lock\nFile exists.'));

      control(rowFor('notes/changed.md')!, 'Stage')?.click();
      await settle();

      expect(host.notices).toEqual(['Could not stage the changes. fatal: Unable to create index.lock']);
    });
  });

  describe('clicking a row opens the diff in the main area', () => {
    it('unstaged: the last commit against the working copy', async () => {
      const { host } = await mount(MIXED);

      rowFor('notes/changed.md')?.querySelector<HTMLElement>('.mgit-file__main')?.click();

      expect(host.diffs).toHaveLength(1);
      expect(host.diffs[0]).toMatchObject({ repoId: 'project', path: 'notes/changed.md', left: { kind: 'revision', rev: 'HEAD' }, right: { kind: 'worktree' } });
    });

    it('staged: the last commit against the staged version', async () => {
      const { host } = await mount(MIXED);

      rowFor('notes/staged.md')?.querySelector<HTMLElement>('.mgit-file__main')?.click();

      expect(host.diffs[0]).toMatchObject({ path: 'notes/staged.md', left: { kind: 'revision', rev: 'HEAD' }, right: { kind: 'index' } });
    });

    it('new and deleted files: an empty side', async () => {
      const { host } = await mount(MIXED);

      rowFor('new file.md')?.querySelector<HTMLElement>('.mgit-file__main')?.click();
      rowFor('gone.md')?.querySelector<HTMLElement>('.mgit-file__main')?.click();

      expect(host.diffs[0]).toMatchObject({ left: { kind: 'empty' }, right: { kind: 'worktree' } });
      expect(host.diffs[1]).toMatchObject({ left: { kind: 'revision' }, right: { kind: 'empty' } });
    });
  });

  describe('group actions', () => {
    it('Stage all and Unstage all', async () => {
      const { host } = await mount(MIXED);

      control(group('Changes')!, 'Stage all')?.click();
      await settle();
      control(group('Staged')!, 'Unstage all')?.click();
      await settle();

      expect(host.calls).toEqual(['stageAll', 'unstageAll']);
    });

    it('ignore a second click while the first action still runs', async () => {
      const { host } = await mount(MIXED);

      control(group('Changes')!, 'Stage all')?.click();
      control(group('Changes')!, 'Stage all')?.click();
      await settle();

      expect(host.calls).toEqual(['stageAll']);
    });

    it('are switched off for a group without files', async () => {
      await mount(header('main') + entry('.M', 'a.md'));

      expect(control(group('Staged')!, 'Unstage all')?.getAttribute('aria-disabled')).toBe('true');
      expect(control(group('Changes')!, 'Stage all')?.getAttribute('aria-disabled')).toBeNull();
    });
  });

  describe('discarding (functional plan 6.1, safety rule 2)', () => {
    it('asks first and lists the file, and discards after a yes', async () => {
      const { host } = await mount(MIXED);

      control(rowFor('notes/changed.md')!, 'Discard changes')?.click();
      await settle();

      expect(host.confirmations).toHaveLength(1);
      expect(host.confirmations[0]).toMatchObject({
        title: 'Discard changes?',
        confirmLabel: 'Discard changes',
        destructive: true,
        items: ['notes/changed.md (back to the last commit)'],
      });
      expect(host.confirmations[0]?.message).toContain('notes/changed.md');
      expect(host.calls).toEqual(['discard:notes/changed.md']);
      expect(host.notices).toEqual(['Discarded the changes to 1 file.']);
    });

    it('says that a new file will be deleted', async () => {
      const { host } = await mount(MIXED);

      control(rowFor('new file.md')!, 'Discard changes')?.click();
      await settle();

      expect(host.confirmations[0]?.message).toContain('will be deleted');
      expect(host.confirmations[0]?.items).toEqual(['new file.md (new file, will be deleted)']);
    });

    it('does nothing when the user cancels', async () => {
      const { host } = await mount(MIXED);
      host.answer = { confirmed: false, remember: false };

      control(rowFor('notes/changed.md')!, 'Discard changes')?.click();
      await settle();

      expect(host.confirmations).toHaveLength(1);
      expect(host.calls).toEqual([]);
    });

    it('lists every file for "Discard all changes", and only the unstaged ones', async () => {
      const { host } = await mount(MIXED);

      control(group('Changes')!, 'Discard all changes')?.click();
      await settle();

      expect(host.confirmations[0]?.items).toEqual(['gone.md (back to the last commit)', 'new file.md (new file, will be deleted)', 'notes/changed.md (back to the last commit)']);
      expect(host.confirmations[0]?.message).toContain('these 3 files');
      expect(host.calls).toEqual(['discard:notes/changed.md,gone.md,new file.md']);
    });

    it('does not ask when the setting "Confirm before discarding" is off', async () => {
      const { host } = await mount(MIXED);
      host.settings = { ...host.settings, confirmDiscard: false };

      control(rowFor('notes/changed.md')!, 'Discard changes')?.click();
      await settle();

      expect(host.confirmations).toHaveLength(0);
      expect(host.calls).toEqual(['discard:notes/changed.md']);
    });

    it('tells the user about files that were left alone', async () => {
      const { host } = await mount(MIXED);
      host.members.changes.discard = () => Promise.resolve({ restored: [], deleted: ['new file.md'], skipped: ['a.md', 'b.md'] });

      control(rowFor('new file.md')!, 'Discard changes')?.click();
      await settle();

      expect(host.notices).toEqual(['Discarded the changes to 1 file.', '2 files were left alone because they changed in the meantime or are waiting to be added.']);
    });
  });

  describe('committing from the panel', () => {
    it('commits the staged files with the typed message, tells the user, and clears the field', async () => {
      const { host } = await mount(MIXED);
      const message = container.querySelector<HTMLTextAreaElement>('.mgit-commit__message')!;
      message.value = 'Add the intro';
      message.dispatchEvent(new Event('input', { bubbles: true }));

      container.querySelector<HTMLButtonElement>('.mgit-commit__button')?.click();
      await settle();

      expect(host.calls).toEqual(['commit:Add the intro']);
      expect(host.notices).toEqual(['Committed to feature/intro (abc1234).']);
      expect(message.value).toBe('');
    });

    it('F16: when git does not know who the user is, the notice names user.name and user.email and says to set them outside Obsidian', async () => {
      const { host } = await mount(MIXED);
      host.members.changes.commit = () => Promise.reject(new GitError('identity', 'Author identity unknown\n\n*** Please tell me who you are.'));
      const message = container.querySelector<HTMLTextAreaElement>('.mgit-commit__message')!;
      message.value = 'Add the intro';
      message.dispatchEvent(new Event('input', { bubbles: true }));

      container.querySelector<HTMLButtonElement>('.mgit-commit__button')?.click();
      await settle();

      expect(host.notices).toHaveLength(1);
      expect(host.notices[0]).toMatch(/^Could not commit\. Git does not know who you are yet/);
      expect(host.notices[0]).toContain('user.name');
      expect(host.notices[0]).toContain('user.email');
      expect(host.notices[0]).toContain('outside Obsidian');
      expect(host.notices[0]).toContain('git config --global user.name "Your name"');
      expect(host.notices[0]).not.toContain('Author identity unknown');
    });

    it('asks before it stages everything, and remembers "Do not ask me again"', async () => {
      const { host } = await mount(header('feature/x') + entry('.M', 'a.md') + '? b.md\n');
      host.answer = { confirmed: true, remember: true };
      const message = container.querySelector<HTMLTextAreaElement>('.mgit-commit__message')!;
      const button = container.querySelector<HTMLButtonElement>('.mgit-commit__button')!;
      const typeAndCommit = async (text: string): Promise<void> => {
        message.value = text;
        message.dispatchEvent(new Event('input', { bubbles: true }));
        button.click();
        await settle();
      };
      expect(button.textContent).toBe('Stage all and commit');

      await typeAndCommit('First');

      expect(host.confirmations).toHaveLength(1);
      expect(host.confirmations[0]).toMatchObject({ title: 'Stage all and commit?', rememberLabel: 'Do not ask me again' });
      expect(host.calls).toEqual(['stageAllAndCommit:First']);
      expect(host.settings.askStageAllOnCommit).toBe(false);

      await typeAndCommit('Second');

      expect(host.confirmations).toHaveLength(1);
      expect(host.calls).toEqual(['stageAllAndCommit:First', 'stageAllAndCommit:Second']);
    });

    it('keeps asking when the user does not tick the box, and does nothing when the answer is no', async () => {
      const { host } = await mount(header('feature/x') + entry('.M', 'a.md'));
      host.answer = { confirmed: false, remember: true };
      const message = container.querySelector<HTMLTextAreaElement>('.mgit-commit__message')!;
      message.value = 'Nope';
      message.dispatchEvent(new Event('input', { bubbles: true }));

      container.querySelector<HTMLButtonElement>('.mgit-commit__button')?.click();
      await settle();

      expect(host.calls).toEqual([]);
      expect(host.settings.askStageAllOnCommit).toBe(true);
    });

    it('shows the on-main warning on main and not on a branch', async () => {
      await mount(MIXED.replace('feature/intro', 'main'));
      expect(container.querySelector<HTMLElement>('.mgit-commit__warning')?.hidden).toBe(false);
      panel?.destroy();
      container.empty();

      await mount(MIXED);
      expect(container.querySelector<HTMLElement>('.mgit-commit__warning')?.hidden).toBe(true);
    });

    it('"Create a branch instead" opens the dialog for a new branch', async () => {
      const { host } = await mount(MIXED.replace('feature/intro', 'main'));
      const button = container.querySelector<HTMLButtonElement>('.mgit-commit__branch-button');

      button?.click();

      expect(button?.getAttribute('aria-disabled')).toBeNull();
      expect(host.branchCalls).toEqual(['create-from-commit-box']);
    });

    it('shows the colour of the branch on the commit button, and follows a change of colour', async () => {
      const { host, fake } = await mount(MIXED);
      const dot = (): string => container.querySelector<HTMLElement>('.mgit-commit__button .mgit-dot')?.style.getPropertyValue('--mgit-branch-colour') ?? '';
      expect(dot()).toBe('');

      host.colours['feature/intro'] = '#3b82f6';
      fake.store.notifyBranchesChanged('project');

      expect(dot()).toBe('#3b82f6');
    });

    it('shows the switch that waits for this commit, and lets the user give it up', async () => {
      const { host } = await mount(MIXED);
      const banner = container.querySelector<HTMLElement>('.mgit-pending') as HTMLElement;
      expect(banner.hidden).toBe(true);

      host.pending = { target: 'feature/other' };
      host.pendingChanged();

      expect(banner.hidden).toBe(false);
      expect(banner.textContent).toContain('After you commit, Multi Git switches to feature/other.');
      banner.querySelector<HTMLButtonElement>('button')?.click();
      expect(host.cancelled).toEqual(['project']);

      host.pending = null;
      host.pendingChanged();
      expect(banner.hidden).toBe(true);
    });

    it('shows the merge that waits for this commit, with its own words', async () => {
      const { host } = await mount(MIXED);
      const banner = container.querySelector<HTMLElement>('.mgit-pending') as HTMLElement;

      host.pending = { target: 'feature/intro', kind: 'merge' };
      host.pendingChanged();

      expect(banner.hidden).toBe(false);
      expect(banner.textContent).toContain('After you commit, Multi Git merges feature/intro into the main branch.');
      expect(banner.querySelector('button')?.textContent).toBe('Cancel the merge');
    });

    it('does not warn in a repository without commits: the first commit has to go on main', async () => {
      await mount('# branch.oid (initial)\n# branch.head main\n? first.md\n');

      expect(container.querySelector<HTMLElement>('.mgit-commit__warning')?.hidden).toBe(true);
    });
  });
});
