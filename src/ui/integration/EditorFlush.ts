import { type App, MarkdownView } from 'obsidian';

import { toRepoPath } from '../../core/paths';
import type { RepoInfo } from '../../core/repo/types';

/**
 * Saves the notes that are open in an editor before git touches the files (technical plan 3.9).
 * Obsidian writes a note a couple of seconds after the last key press: without this, a change made a
 * moment ago would be missing from a commit, or would overwrite what git just restored.
 */
export class EditorFlush {
  constructor(private readonly app: App) {}

  /** Saves every open note whose file lives inside the repository. Resolves once all of them are written. */
  async saveOpenFilesIn(repo: Pick<RepoInfo, 'vaultPath'>): Promise<void> {
    const views: MarkdownView[] = [];
    this.app.workspace.iterateAllLeaves((leaf) => {
      const { view } = leaf;
      if (view instanceof MarkdownView && view.file && toRepoPath(repo, view.file.path) !== null) views.push(view);
    });
    await Promise.all(views.map((view) => view.save()));
  }
}
