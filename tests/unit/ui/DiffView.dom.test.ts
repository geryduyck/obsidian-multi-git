// @vitest-environment jsdom
import type { WorkspaceLeaf } from 'obsidian';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import type { DiffContent, DiffRequest } from '../../../src/core/services/DiffService';
import { UnknownRepoError } from '../../../src/core/services/DiffService';
import { DiffView, sideLabel } from '../../../src/ui/views/DiffView';
import { createFakeStore, fakeRepo, type FakeStore } from '../../helpers/fakeStore';
import { createStubApp, installObsidianDomHelpers, type ItemView as StubItemView, WorkspaceLeaf as StubLeaf } from '../../stubs/obsidian';

const settle = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));

const request = (patch: Partial<DiffRequest> = {}): DiffRequest => ({
  repoId: 'clients/acme',
  path: 'notes/plan.md',
  left: { kind: 'revision', rev: 'HEAD', label: 'Last commit' },
  right: { kind: 'worktree', label: 'Working copy' },
  ...patch,
});

describe('DiffView (technical plan 4.3)', () => {
  let fake: FakeStore;
  let view: DiffView | null = null;
  let content: DiffContent;
  let loads: DiffRequest[];
  let failWith: Error | null;

  beforeEach(async () => {
    installObsidianDomHelpers();
    // CodeMirror measures text with ranges, which jsdom does not implement.
    const emptyRect = { x: 0, y: 0, top: 0, left: 0, right: 0, bottom: 0, width: 0, height: 0, toJSON: () => ({}) };
    Range.prototype.getClientRects = () => ({ length: 0, item: () => null, [Symbol.iterator]: [][Symbol.iterator] });
    Range.prototype.getBoundingClientRect = () => emptyRect;
    fake = createFakeStore([fakeRepo('clients/acme')]);
    await fake.store.rescan();
    content = { left: 'one\ntwo\nthree\n', right: 'one\n2\nthree\nfour\n', binary: false };
    loads = [];
    failWith = null;
  });

  afterEach(async () => {
    await view?.onClose();
    view = null;
  });

  async function open(state: unknown = request(), store: FakeStore = fake): Promise<StubItemView> {
    const leaf = new StubLeaf(createStubApp());
    view = new DiffView(leaf as unknown as WorkspaceLeaf, {
      store: store.store,
      diff: {
        load: (req) => {
          loads.push(req);
          return failWith ? Promise.reject(failWith) : Promise.resolve(content);
        },
      },
    });
    await view.onOpen();
    await view.setState(state, { history: false });
    return view as unknown as StubItemView;
  }

  it('shows the file name and folder, the two revision labels and both texts side by side', async () => {
    const { contentEl } = await open();

    expect(contentEl.querySelector('.mgit-diff__name')?.textContent).toBe('plan.md');
    expect(contentEl.querySelector('.mgit-diff__dir')?.textContent).toBe('notes');
    expect(contentEl.querySelector('.mgit-diff__header')?.getAttribute('title')).toBe('notes/plan.md');
    expect(Array.from(contentEl.querySelectorAll('.mgit-diff__label')).map((el) => el.textContent)).toEqual(['Last commit', 'Working copy']);
    const editors = contentEl.querySelectorAll('.cm-mergeViewEditor');
    expect(editors).toHaveLength(2);
    expect(editors[0]?.textContent).toContain('two');
    expect(editors[1]?.textContent).toContain('four');
  });

  it('makes both sides read-only', async () => {
    const { contentEl } = await open();

    const contents = Array.from(contentEl.querySelectorAll<HTMLElement>('.cm-content'));
    expect(contents).toHaveLength(2);
    for (const el of contents) {
      expect(el.getAttribute('contenteditable')).toBe('false');
      expect(el.getAttribute('aria-readonly')).toBe('true');
    }
    expect(contents.map((el) => el.getAttribute('aria-label'))).toEqual(['Last commit', 'Working copy']);
  });

  it('shows an added file against an empty left side, and a deleted file against an empty right side', async () => {
    content = { left: '', right: 'brand new\n', binary: false };
    const added = await open(request({ left: { kind: 'empty', label: 'Nothing (new file)' } }));
    expect(added.contentEl.querySelectorAll('.cm-mergeViewEditor')[0]?.textContent).not.toContain('brand');
    expect(added.contentEl.querySelectorAll('.cm-mergeViewEditor')[1]?.textContent).toContain('brand new');
    expect(Array.from(added.contentEl.querySelectorAll('.mgit-diff__label')).map((el) => el.textContent)).toEqual(['Nothing (new file)', 'Working copy']);
    await view?.onClose();

    content = { left: 'old text\n', right: '', binary: false };
    const deleted = await open(request({ right: { kind: 'empty', label: 'Nothing (file deleted)' } }));
    expect(deleted.contentEl.querySelectorAll('.cm-mergeViewEditor')[0]?.textContent).toContain('old text');
    expect(Array.from(deleted.contentEl.querySelectorAll('.mgit-diff__label')).map((el) => el.textContent)).toEqual(['Last commit', 'Nothing (file deleted)']);
  });

  it('says "Binary file changed" for a binary file and draws no editors', async () => {
    content = { left: '', right: '', binary: true };

    const { contentEl } = await open();

    expect(contentEl.querySelector('.mgit-diff__message strong')?.textContent).toBe('Binary file changed');
    expect(contentEl.querySelector('.cm-mergeView')).toBeNull();
    expect(contentEl.querySelector('.mgit-diff__name')?.textContent).toBe('plan.md');
  });

  it('says so when the text did not change', async () => {
    content = { left: 'same\n', right: 'same\n', binary: false };

    const { contentEl } = await open();

    expect(contentEl.querySelector('.mgit-diff__message')?.textContent).toBe('The text of this file did not change.');
    expect(contentEl.querySelector('.cm-mergeView')).toBeNull();
  });

  describe('state', () => {
    it('keeps its request in the state, as plain data that Obsidian can store', async () => {
      await open();

      expect(view?.getState()).toEqual(request());
      expect(JSON.parse(JSON.stringify(view?.getState()))).toEqual(request());
      expect(view?.getViewType()).toBe('multi-git-diff');
      expect(view?.getDisplayText()).toBe('plan.md (changes)');
      expect(view?.getIcon()).toBe('git-compare');
    });

    it('can be restored from a stored state', async () => {
      await open();
      const stored = JSON.parse(JSON.stringify(view?.getState())) as unknown;
      await view?.onClose();

      const restored = await open(stored);

      expect(restored.contentEl.querySelector('.mgit-diff__name')?.textContent).toBe('plan.md');
      expect(loads.at(-1)).toEqual(request());
    });

    it('asks for a changed file when it has no valid state', async () => {
      const { contentEl } = await open({ nonsense: true });

      expect(contentEl.querySelector('.mgit-diff__message')?.textContent).toBe('Nothing to show. Click a changed file in the Changes tab.');
      expect(view?.getState()).toEqual({});
      expect(view?.getDisplayText()).toBe('Changes');
      expect(loads).toEqual([]);
    });

    it('says when the repository is not there any more', async () => {
      const { contentEl } = await open(request({ repoId: 'gone' }));

      expect(contentEl.querySelector('.mgit-diff__message')?.textContent).toBe('This repository was not found any more.');
    });

    it('says when the repository is unknown to the service', async () => {
      failWith = new UnknownRepoError('clients/acme');

      const { contentEl } = await open();

      expect(contentEl.querySelector('.mgit-diff__message')?.textContent).toBe('This repository was not found any more.');
    });

    it('says when the file cannot be read', async () => {
      failWith = new Error('fatal: something broke\nmore text');

      const { contentEl } = await open();

      expect(contentEl.querySelector('.mgit-diff__message')?.textContent).toBe('Multi Git could not read this file. fatal: something broke');
    });

    it('waits for the first scan when it is restored before the repositories are known', async () => {
      const early = createFakeStore([fakeRepo('clients/acme')]);

      const { contentEl } = await open(request(), early);
      expect(contentEl.querySelector('.mgit-diff__message')?.textContent).toBe('Loading the changes...');
      expect(loads).toEqual([]);

      await early.store.rescan();
      await settle();

      expect(contentEl.querySelector('.mgit-diff__name')?.textContent).toBe('plan.md');
    });
  });

  describe('staying up to date', () => {
    it('draws again when the text changed after a status change', async () => {
      const { contentEl } = await open();
      expect(contentEl.querySelectorAll('.cm-mergeViewEditor')[1]?.textContent).toContain('four');

      content = { left: 'one\ntwo\nthree\n', right: 'one\ntwo\nthree\nfive\n', binary: false };
      fake.store.getState('clients/acme')!.summaryError = null;
      await fake.store.refreshStatus('clients/acme');
      await settle();

      expect(contentEl.querySelectorAll('.cm-mergeViewEditor')[1]?.textContent).toContain('five');
    });

    it('leaves the editors alone when a status change did not change the text', async () => {
      const { contentEl } = await open();
      const before = contentEl.querySelector('.cm-mergeView');

      fake.status.set('clients/acme', '# branch.oid 1111111111111111111111111111111111111111\n# branch.head feature/other\n');
      await fake.store.refreshStatus('clients/acme');
      await settle();

      expect(contentEl.querySelector('.cm-mergeView')).toBe(before);
    });
  });
});

describe('sideLabel', () => {
  it('uses the label of the request, and a sensible default without one', () => {
    expect(sideLabel({ kind: 'revision', rev: 'HEAD', label: 'Last commit' })).toBe('Last commit');
    expect(sideLabel({ kind: 'revision', rev: 'feature/intro' })).toBe('feature/intro');
    expect(sideLabel({ kind: 'index' })).toBe('Staged version');
    expect(sideLabel({ kind: 'worktree' })).toBe('Working copy');
    expect(sideLabel({ kind: 'empty' })).toBe('Nothing (new file)');
  });
});
