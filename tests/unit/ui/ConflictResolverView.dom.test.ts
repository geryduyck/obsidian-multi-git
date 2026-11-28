// @vitest-environment jsdom
import type { WorkspaceLeaf } from 'obsidian';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { parseConflicts } from '../../../src/core/conflicts/parseConflicts';
import { type ConflictFileData, type ConflictFileInfo, FileChangedError, NotConflictedError } from '../../../src/core/services/ConflictService';
import { ConflictResolverView, parseResolverRequest,type ResolverHost } from '../../../src/ui/views/ConflictResolverView';
import { createFakeStore, fakeRepo, type FakeStore, statusOutput } from '../../helpers/fakeStore';
import { createStubApp, installObsidianDomHelpers, type ItemView as StubItemView, WorkspaceLeaf as StubLeaf } from '../../stubs/obsidian';

const settle = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));
const MARKERS = /^(<{7}|={7}|>{7}|\|{7})/m;

const lines = (...parts: string[]): string => parts.join('\n');

/** A file with three conflicts, a little text around them and long stretches of text between them. */
const long = (prefix: string): string[] => Array.from({ length: 12 }, (_, i) => `${prefix} ${i + 1}`);
const THREE = lines(
  'Title',
  '<<<<<<< HEAD',
  'The quick brown fox',
  '=======',
  'The quick red fox',
  '>>>>>>> feature/intro',
  ...long('between a'),
  '<<<<<<< HEAD',
  'second mine',
  '=======',
  'second theirs',
  '>>>>>>> feature/intro',
  ...long('between b'),
  '<<<<<<< HEAD',
  'third mine',
  '=======',
  'third theirs',
  '>>>>>>> feature/intro',
  'End',
  '',
);

function info(path: string, kind: ConflictFileInfo['kind'] = 'bothModified', keeper: ConflictFileInfo['keeper'] = null): ConflictFileInfo {
  const code = kind === 'deletedByUs' ? 'DU' : kind === 'deletedByThem' ? 'UD' : kind === 'bothAdded' ? 'AA' : 'UU';
  return { path, code, kind, keeper };
}

function sectionsData(path: string, text: string): ConflictFileData {
  const segments = parseConflicts(text);
  if (!segments) throw new Error('not parseable');
  return { mode: 'sections', info: info(path), text, segments };
}

describe('ConflictResolverView (functional plan 10.2, 10.3, technical plan 4.3)', () => {
  let fake: FakeStore;
  let view: ConflictResolverView | null = null;
  let data: ConflictFileData;
  let loadError: Error | null;
  let versions: { mine: Uint8Array | null; theirs: Uint8Array | null };
  let saved: { path: string; text: string }[];
  let whole: { path: string; side: string }[];
  let notices: string[];
  let opened: string[];

  beforeEach(async () => {
    installObsidianDomHelpers();
    fake = createFakeStore([fakeRepo('project')]);
    await fake.store.rescan();
    await fake.store.refreshStatus('project');
    data = sectionsData('notes/plan.md', THREE);
    loadError = null;
    versions = { mine: null, theirs: null };
    saved = [];
    whole = [];
    notices = [];
    opened = [];
  });

  afterEach(async () => {
    await view?.onClose();
    view = null;
  });

  async function open(state: unknown = { repoId: 'project', path: 'notes/plan.md' }): Promise<HTMLElement> {
    const host: ResolverHost = {
      store: fake.store,
      conflicts: {
        load: () => (loadError ? Promise.reject(loadError) : Promise.resolve(data)),
        getVersions: () => Promise.resolve(versions),
        saveResolved: (_id, path, text) => {
          saved.push({ path, text });
          return Promise.resolve();
        },
        resolveWhole: (_id, path, side) => {
          whole.push({ path, side });
          return Promise.resolve();
        },
      },
      notify: (message) => {
        notices.push(message);
      },
      openFile: (_id, path) => {
        opened.push(path);
      },
    };
    view = new ConflictResolverView(new StubLeaf(createStubApp()) as unknown as WorkspaceLeaf, host);
    await view.onOpen();
    await view.setState(state, { history: false });
    return (view as unknown as StubItemView).contentEl;
  }

  const buttonIn = (parent: ParentNode, label: string, index = 0): HTMLButtonElement => {
    const found = Array.from(parent.querySelectorAll('button')).filter((el) => el.textContent === label)[index];
    if (!found) throw new Error(`No button "${label}" (${index})`);
    return found;
  };
  const cards = (root: HTMLElement): HTMLElement[] => Array.from(root.querySelectorAll<HTMLElement>('.mgit-conflict-card'));
  const progress = (root: HTMLElement): string | undefined => root.querySelector('.mgit-resolver__progress')?.textContent ?? undefined;
  const saveButton = (root: HTMLElement): HTMLButtonElement => buttonIn(root, 'Save and mark resolved');
  const available = (button: HTMLElement): boolean => button.getAttribute('aria-disabled') !== 'true';

  describe('the file with sections', () => {
    it('shows the file, what is happening in words, and what mine and theirs are', async () => {
      fake.store.setMergeContext('project', { context: 'merge', theirsLabel: 'feature/intro' });

      const root = await open();

      expect(root.querySelector('.mgit-resolver__name')?.textContent).toBe('plan.md');
      expect(root.querySelector('.mgit-resolver__dir')?.textContent).toBe('notes');
      expect(root.querySelector('.mgit-resolver__context')?.textContent).toBe('Merging feature/intro into main.');
      expect(root.querySelector('.mgit-resolver__legend')?.textContent).toBe('Mine is the version on main (your current branch). Theirs is the version from feature/intro.');
      expect(view?.getDisplayText()).toBe('plan.md (decide)');
    });

    it('draws a card per conflict with Mine and Theirs side by side and the four buttons', async () => {
      const root = await open();

      expect(cards(root)).toHaveLength(3);
      const first = cards(root)[0] as HTMLElement;
      expect(first.querySelector('.mgit-conflict-card__title')?.textContent).toBe('Section 1 of 3');
      expect(first.querySelector('.mgit-conflict-card__side--mine .mgit-conflict-card__text')?.textContent).toBe('The quick brown fox\n');
      expect(first.querySelector('.mgit-conflict-card__side--theirs .mgit-conflict-card__text')?.textContent).toBe('The quick red fox\n');
      expect(Array.from(first.querySelectorAll('.mgit-conflict-card__actions button')).map((el) => el.textContent)).toEqual(['Keep mine', 'Use theirs', 'Keep both', 'Edit']);
      expect(first.querySelector('.mgit-conflict-card__status')?.textContent).toBe('Not decided yet');
    });

    it('marks the words that differ, word by word, on each side', async () => {
      const root = await open();
      const first = cards(root)[0] as HTMLElement;

      expect(Array.from(first.querySelectorAll('.mgit-conflict-card__side--mine .mgit-word--changed')).map((el) => el.textContent?.trim())).toEqual(['brown']);
      expect(Array.from(first.querySelectorAll('.mgit-conflict-card__side--theirs .mgit-word--changed')).map((el) => el.textContent?.trim())).toEqual(['red']);
    });

    it('shows no false differences when only the line endings differ (CRLF against LF)', async () => {
      data = sectionsData('notes/plan.md', '<<<<<<< HEAD\r\nsame words\r\nmore words\r\n=======\nsame words\nmore words\n>>>>>>> other\n');

      const root = await open();

      expect(root.querySelectorAll('.mgit-word--changed')).toHaveLength(0);
    });

    it('shows the unchanged text muted and read-only, and folds long stretches away until they are asked for', async () => {
      const root = await open();

      expect(root.querySelector('.mgit-resolver__text')).not.toBeNull();
      expect(root.querySelector('textarea[hidden]')).not.toBeNull();
      const toggle = buttonIn(root, '6 unchanged lines');
      const hidden = toggle.previousElementSibling as HTMLElement;
      expect(hidden.hidden).toBe(true);
      toggle.click();
      expect(hidden.hidden).toBe(false);
      expect(hidden.textContent).toContain('between a 4');
      expect(root.querySelector('.mgit-resolver__text textarea')).toBeNull();
    });

    it('counts the decisions: "2 of 3 sections decided", and enables "Save and mark resolved" only when all are decided', async () => {
      const root = await open();
      expect(progress(root)).toBe('0 of 3 sections decided');
      expect(available(saveButton(root))).toBe(false);
      expect(saveButton(root).getAttribute('title')).toBe('Decide every section first');

      buttonIn(cards(root)[0] as HTMLElement, 'Keep mine').click();
      buttonIn(cards(root)[1] as HTMLElement, 'Use theirs').click();
      expect(progress(root)).toBe('2 of 3 sections decided');
      expect(available(saveButton(root))).toBe(false);
      expect((cards(root)[0] as HTMLElement).querySelector('.mgit-conflict-card__status')?.textContent).toBe('Keeping mine');
      expect((cards(root)[1] as HTMLElement).querySelector('.mgit-conflict-card__status')?.textContent).toBe('Using theirs');

      buttonIn(cards(root)[2] as HTMLElement, 'Keep both').click();
      expect(progress(root)).toBe('3 of 3 sections decided');
      expect(available(saveButton(root))).toBe(true);
      expect((cards(root)[2] as HTMLElement).querySelector('.mgit-conflict-card__status')?.textContent).toBe('Keeping both, mine first');
    });

    it('shows which side was chosen, and lets the user change their mind', async () => {
      const root = await open();
      const first = cards(root)[0] as HTMLElement;

      buttonIn(first, 'Keep mine').click();
      expect(first.querySelector('.mgit-conflict-card__side--mine')?.classList.contains('mgit-conflict-card__side--chosen')).toBe(true);
      expect(first.querySelector('.mgit-conflict-card__side--theirs')?.classList.contains('mgit-conflict-card__side--chosen')).toBe(false);
      expect(buttonIn(first, 'Keep mine').getAttribute('aria-pressed')).toBe('true');

      buttonIn(first, 'Use theirs').click();
      expect(first.querySelector('.mgit-conflict-card__side--theirs')?.classList.contains('mgit-conflict-card__side--chosen')).toBe(true);
      expect(buttonIn(first, 'Keep mine').getAttribute('aria-pressed')).toBe('false');

      buttonIn(first, 'Keep both').click();
      expect(first.querySelectorAll('.mgit-conflict-card__side--chosen')).toHaveLength(2);
    });

    it('"Keep mine for all" and "Use theirs for all" decide every section at once', async () => {
      const root = await open();

      buttonIn(root, 'Keep mine for all').click();
      expect(progress(root)).toBe('3 of 3 sections decided');
      expect(available(saveButton(root))).toBe(true);

      buttonIn(root, 'Use theirs for all').click();
      expect(cards(root).map((card) => card.querySelector('.mgit-conflict-card__status')?.textContent)).toEqual(['Using theirs', 'Using theirs', 'Using theirs']);
    });

    it('Edit opens a plain text area holding the result, and what is typed becomes the result', async () => {
      const root = await open();
      const first = cards(root)[0] as HTMLElement;
      const area = first.querySelector<HTMLTextAreaElement>('.mgit-conflict-card__edit') as HTMLTextAreaElement;
      expect(area.hidden).toBe(true);

      buttonIn(first, 'Keep both').click();
      buttonIn(first, 'Edit').click();
      expect(area.hidden).toBe(false);
      expect(area.value).toBe('The quick brown fox\nThe quick red fox\n');
      expect(first.querySelector('.mgit-conflict-card__status')?.textContent).toBe('Edited by you');

      area.value = 'my own words';
      area.dispatchEvent(new Event('input', { bubbles: true }));
      expect(progress(root)).toBe('1 of 3 sections decided');
      buttonIn(cards(root)[1] as HTMLElement, 'Use theirs').click();
      buttonIn(cards(root)[2] as HTMLElement, 'Use theirs').click();
      saveButton(root).click();
      await settle();

      expect(saved).toHaveLength(1);
      expect(saved[0]?.text).toContain('Title\nmy own words\n');
      expect(saved[0]?.text).not.toMatch(MARKERS);
    });

    it('goes back from an edit to a plain choice: the text area closes again', async () => {
      const root = await open();
      const first = cards(root)[0] as HTMLElement;
      const area = first.querySelector<HTMLTextAreaElement>('.mgit-conflict-card__edit') as HTMLTextAreaElement;

      buttonIn(first, 'Edit').click();
      expect(area.hidden).toBe(false);
      buttonIn(first, 'Use theirs').click();

      expect(area.hidden).toBe(true);
    });

    it('saving writes the file without markers, keeps the plain text, and tells the user it is resolved', async () => {
      const root = await open();
      buttonIn(cards(root)[0] as HTMLElement, 'Keep mine').click();
      buttonIn(cards(root)[1] as HTMLElement, 'Use theirs').click();
      buttonIn(cards(root)[2] as HTMLElement, 'Keep both').click();

      saveButton(root).click();
      await settle();

      expect(saved).toHaveLength(1);
      const text = saved[0]?.text ?? '';
      expect(saved[0]?.path).toBe('notes/plan.md');
      expect(text).not.toMatch(MARKERS);
      expect(text.startsWith('Title\nThe quick brown fox\n')).toBe(true);
      expect(text).toContain('second theirs\n');
      expect(text).toContain('third mine\nthird theirs\nEnd\n');
      expect(text).toContain('between a 12\n');
      expect(notices).toEqual(['plan.md is resolved.']);
      expect(root.querySelector('.mgit-resolver__done')?.textContent).toContain('This file is resolved.');
    });

    it('does not save while a section is undecided', async () => {
      const root = await open();
      buttonIn(cards(root)[0] as HTMLElement, 'Keep mine').click();

      saveButton(root).click();
      await settle();

      expect(saved).toEqual([]);
    });

    it('keeps the decisions when the user is told the save failed', async () => {
      const root = await open();
      buttonIn(root, 'Keep mine for all').click();
      const failing = view as unknown as { host: ResolverHost };
      failing.host.conflicts.saveResolved = () => Promise.reject(new Error('The disk is full'));

      saveButton(root).click();
      await settle();

      expect(notices).toEqual(['Could not save the file. The disk is full']);
      expect(progress(root)).toBe('3 of 3 sections decided');
      expect(available(saveButton(root))).toBe(true);
    });

    it('F11: when the file changed while the user was deciding, nothing is overwritten: the file is read again, decisions of unchanged sections stay, and the user is told to check', async () => {
      const root = await open();
      buttonIn(cards(root)[0] as HTMLElement, 'Keep mine').click();
      buttonIn(cards(root)[1] as HTMLElement, 'Use theirs').click();
      buttonIn(cards(root)[2] as HTMLElement, 'Keep both').click();
      // The note was edited elsewhere meanwhile: the save is refused, and its third conflict reads differently now.
      let received: { loadedText?: string } | undefined;
      const failing = view as unknown as { host: ResolverHost };
      failing.host.conflicts.saveResolved = (_id, _path, _text, options) => {
        received = options;
        return Promise.reject(new FileChangedError('notes/plan.md'));
      };
      data = sectionsData('notes/plan.md', THREE.replace('third mine', 'third mine, edited elsewhere'));

      saveButton(root).click();
      await settle();

      // The save was told which text the cards were made from, so the service can compare it with the file.
      expect(received?.loadedText).toBe(THREE);
      const message = 'This file changed while you were deciding, so nothing was saved. Multi Git read it again and kept your choices where the conflict is the same. Check your choices, then save again.';
      expect(notices).toEqual([message]);
      expect(root.querySelector('.mgit-resolver__changed')?.textContent).toBe(message);
      expect(saved).toEqual([]);
      expect(progress(root)).toBe('2 of 3 sections decided');
      expect(cards(root).map((card) => card.querySelector('.mgit-conflict-card__status')?.textContent)).toEqual(['Keeping mine', 'Using theirs', 'Not decided yet']);
      expect(available(saveButton(root))).toBe(false);
    });

    it('does not offer choices for something that was started outside Multi Git, also when the resolver was open before that was known', async () => {
      const root = await open();
      expect(cards(root)).toHaveLength(3);

      fake.store.setMergeContext('project', { context: 'otherOperation' });

      expect(cards(root)).toHaveLength(0);
      expect(root.querySelector('.mgit-resolver__message')?.textContent).toContain('started outside Multi Git');
      expect(root.querySelector('button')).toBeNull();
    });

    it('a file without sections can simply be marked resolved', async () => {
      data = sectionsData('notes/plan.md', 'the user fixed this by hand\n');

      const root = await open();

      expect(root.textContent).toContain('This file has no conflict sections left.');
      expect(progress(root)).toBe('');
      expect(available(buttonIn(root, 'Mark resolved'))).toBe(true);
      buttonIn(root, 'Mark resolved').click();
      await settle();
      expect(saved).toEqual([{ path: 'notes/plan.md', text: 'the user fixed this by hand\n' }]);
    });

    it('uses the restore wording for parked changes: mine is the branch as committed, theirs is the parked changes', async () => {
      fake.store.setParkedRestore('project', { branch: 'main', sha: 'abc', files: ['notes/plan.md'] });

      const root = await open();

      expect(root.querySelector('.mgit-resolver__context')?.textContent).toBe('Restoring your parked changes on main.');
      expect(root.querySelector('.mgit-resolver__legend')?.textContent).toBe('Mine is the version on main, as it was last committed. Theirs is your parked changes.');
      expect(buttonIn(root, 'Use theirs for all').getAttribute('title')).toBe('Use their version in every section');
      expect((cards(root)[0] as HTMLElement).querySelector('.mgit-conflict-card__side--theirs .mgit-conflict-card__caption')?.textContent).toBe('your parked changes');
    });
  });

  describe('files that are settled as a whole (functional plan 10.3)', () => {
    it('a file whose sections cannot be read: explains it in plain words and offers the two whole versions', async () => {
      data = { mode: 'whole', info: info('notes/plan.md'), reason: 'unparseable' };
      versions = { mine: new TextEncoder().encode('my whole text\n'), theirs: new TextEncoder().encode('their whole text\n') };

      const root = await open();

      expect(root.textContent).toContain('Multi Git could not find the conflict sections in this file. Choose which whole version to keep.');
      expect(root.querySelector('.mgit-whole__side--mine .mgit-conflict-card__text')?.textContent).toBe('my whole text\n');
      expect(root.querySelector('.mgit-whole__side--theirs .mgit-conflict-card__text')?.textContent).toBe('their whole text\n');
      buttonIn(root, 'Use theirs').click();
      await settle();
      expect(whole).toEqual([{ path: 'notes/plan.md', side: 'theirs' }]);
      expect(notices).toEqual(['plan.md is resolved.']);
    });

    it('a binary file: whole file only, with a picture where Obsidian can show one', async () => {
      const createObjectURL = vi.fn(() => 'blob:preview');
      URL.createObjectURL = createObjectURL;
      URL.revokeObjectURL = vi.fn();
      data = { mode: 'whole', info: info('images/logo.png', 'binary'), reason: 'binary' };
      versions = { mine: Uint8Array.from([0x89, 0x50, 0x00, 0xff]), theirs: Uint8Array.from([0x89, 0x50, 0x00, 0xfe, 0x01]) };

      const root = await open({ repoId: 'project', path: 'images/logo.png' });

      expect(root.textContent).toContain('This file is not text, so it cannot be combined line by line.');
      expect(Array.from(root.querySelectorAll('img')).map((img) => img.getAttribute('src'))).toEqual(['blob:preview', 'blob:preview']);
      expect(createObjectURL).toHaveBeenCalledTimes(2);
      expect(root.textContent).toContain('4 bytes');
      buttonIn(root, 'Keep mine').click();
      await settle();
      expect(whole).toEqual([{ path: 'images/logo.png', side: 'mine' }]);
    });

    it('a binary file that is no picture shows its size and says there is no preview', async () => {
      data = { mode: 'whole', info: info('docs/report.pdf', 'binary'), reason: 'binary' };
      versions = { mine: Uint8Array.from([0x25, 0x50, 0x44, 0x46, 0x00]), theirs: null };

      const root = await open({ repoId: 'project', path: 'docs/report.pdf' });

      expect(root.textContent).toContain('5 bytes');
      expect(root.textContent).toContain('No preview is available for this kind of file.');
      expect(root.textContent).toContain('This version has no such file.');
    });

    it('deleted on my side, changed on theirs: "Keep the file (changed version)" or "Delete the file"', async () => {
      fake.store.setMergeContext('project', { context: 'merge', theirsLabel: 'feature/intro' });
      data = { mode: 'oneSided', info: info('doc.md', 'deletedByUs', 'theirs') };
      versions = { mine: null, theirs: new TextEncoder().encode('the changed text\n') };

      const root = await open({ repoId: 'project', path: 'doc.md' });

      expect(root.textContent).toContain('main deleted this file, but feature/intro changed it. What should happen to it?');
      expect(root.querySelector('.mgit-whole__preview')?.textContent).toBe('the changed text\n');
      buttonIn(root, 'Keep the file (changed version)').click();
      await settle();
      expect(whole).toEqual([{ path: 'doc.md', side: 'theirs' }]);

      await view?.onClose();
      whole = [];
      const second = await open({ repoId: 'project', path: 'doc.md' });
      buttonIn(second, 'Delete the file').click();
      await settle();
      expect(whole).toEqual([{ path: 'doc.md', side: 'mine' }]);
    });

    it('changed on my side, deleted on theirs: keeping the file means my side', async () => {
      data = { mode: 'oneSided', info: info('doc.md', 'deletedByThem', 'mine') };
      versions = { mine: new TextEncoder().encode('my text\n'), theirs: null };

      const root = await open({ repoId: 'project', path: 'doc.md' });
      buttonIn(root, 'Keep the file (changed version)').click();
      await settle();

      expect(whole).toEqual([{ path: 'doc.md', side: 'mine' }]);
    });
  });

  describe('state and when the file is settled elsewhere', () => {
    it('keeps its file in the state Obsidian stores, and says so when there is nothing to show', async () => {
      await open();
      expect(view?.getState()).toEqual({ repoId: 'project', path: 'notes/plan.md' });
      expect(parseResolverRequest({ repoId: 'project', path: 'a.md' })).toEqual({ repoId: 'project', path: 'a.md' });
      expect(parseResolverRequest({ repoId: 'project' })).toBeNull();
      expect(parseResolverRequest(null)).toBeNull();

      await view?.onClose();
      const empty = await open({});
      expect(empty.textContent).toContain('Nothing to show.');
    });

    it('a file that is no longer in conflict shows the way to the next file', async () => {
      fake.status.set('project', `${statusOutput('main')}u UU N... 100644 100644 100644 100644 a b c other/next.md\n`);
      await fake.store.refreshStatus('project');
      loadError = new NotConflictedError('notes/plan.md');

      const root = await open();

      expect(root.querySelector('.mgit-resolver__done')?.textContent).toContain('This file is resolved.');
      expect(root.querySelector('.mgit-resolver__done')?.textContent).toContain('1 file still needs your decision.');
      buttonIn(root, 'Open the next file').click();
      expect(opened).toEqual(['other/next.md']);
    });

    it('when the file gets settled while it is open (in the banner, in a terminal) it says so', async () => {
      fake.status.set('project', `${statusOutput('main')}u UU N... 100644 100644 100644 100644 a b c notes/plan.md\n`);
      await fake.store.refreshStatus('project');
      const root = await open();
      expect(cards(root)).toHaveLength(3);

      fake.status.set('project', statusOutput('main'));
      await fake.store.refreshStatus('project');

      expect(cards(root)).toHaveLength(0);
      expect(root.querySelector('.mgit-resolver__done')?.textContent).toContain('Every file is decided.');
    });

    it('says when the file could not be read', async () => {
      loadError = new Error('The file is gone');

      const root = await open();

      expect(root.textContent).toContain('Multi Git could not read this file. The file is gone');
    });
  });
});
