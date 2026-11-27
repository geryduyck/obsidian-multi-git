import type { App } from 'obsidian';
import { describe, expect, it } from 'vitest';

import { EditorFlush } from '../../../src/ui/integration/EditorFlush';
import { createStubApp, ItemView, MarkdownView, TFile, WorkspaceLeaf } from '../../stubs/obsidian';

/** An open note: a leaf with a MarkdownView on `path` (undefined: an empty tab). */
function openNote(app: ReturnType<typeof createStubApp>, path: string | undefined): MarkdownView {
  const leaf = new WorkspaceLeaf(app, 'root');
  const view = new MarkdownView(leaf);
  view.file = path === undefined ? null : new TFile(path);
  leaf.view = view;
  app.workspace.leaves.push(leaf);
  return view;
}

describe('EditorFlush.saveOpenFilesIn (technical plan 3.9)', () => {
  it('saves every open note that lives inside the repository, and only those', async () => {
    const app = createStubApp();
    const inside = openNote(app, 'clients/acme/notes/plan.md');
    const alsoInside = openNote(app, 'clients/acme/readme.md');
    const sibling = openNote(app, 'clients/acme-two/plan.md');
    const outside = openNote(app, 'scratch.md');
    const empty = openNote(app, undefined);

    await new EditorFlush(app as unknown as App).saveOpenFilesIn({ vaultPath: 'clients/acme' });

    expect([inside.saveCalls, alsoInside.saveCalls]).toEqual([1, 1]);
    expect([sibling.saveCalls, outside.saveCalls, empty.saveCalls]).toEqual([0, 0, 0]);
  });

  it('treats a repository at the vault root as containing every note', async () => {
    const app = createStubApp();
    const note = openNote(app, 'deep/in/the/vault.md');

    await new EditorFlush(app as unknown as App).saveOpenFilesIn({ vaultPath: '' });

    expect(note.saveCalls).toBe(1);
  });

  it('ignores views that are not note editors', async () => {
    const app = createStubApp();
    const leaf = new WorkspaceLeaf(app, 'right');
    leaf.view = new (class extends ItemView {
      getViewType(): string {
        return 'other';
      }

      getDisplayText(): string {
        return 'other';
      }
    })(leaf);
    app.workspace.leaves.push(leaf);

    await expect(new EditorFlush(app as unknown as App).saveOpenFilesIn({ vaultPath: '' })).resolves.toBeUndefined();
  });

  it('waits until every save has finished', async () => {
    const app = createStubApp();
    const slow = openNote(app, 'a/slow.md');
    let finished = false;
    slow.save = async () => {
      await new Promise((resolve) => setTimeout(resolve, 20));
      finished = true;
    };

    await new EditorFlush(app as unknown as App).saveOpenFilesIn({ vaultPath: 'a' });

    expect(finished).toBe(true);
  });
});
